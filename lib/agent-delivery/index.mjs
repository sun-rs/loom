import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createAgentState } from '../agent-state/index.mjs';
import { createChannels, wireText } from './channel.mjs';
import { openJournal } from './journal.mjs';

const ready = row => row?.state === 'idle' || row?.state === 'done';
const validTime = value => Number.isFinite(value) && value >= 0;
const lastAttempt = record => record.attempts.at(-1);
const sameSession = (left, right) => left.source === right.source &&
  (!left.cli || !right.cli || left.cli === right.cli) &&
  (!left.sessionId || !right.sessionId || left.sessionId === right.sessionId) &&
  (!left.streamId || !right.streamId || left.streamId === right.streamId);

function evidenceRow(row) {
  const { address, source, cli, state, turn, seq, sessionId, streamId, observedAt, since, outcome, closed } = row;
  return { address, source, cli, state, turn, seq, sessionId, streamId, observedAt, since, outcome, closed };
}

function follows(row, attempt) {
  return sameSession(attempt.baseline, row) && (!attempt.sessionId || !row.sessionId || attempt.sessionId === row.sessionId) &&
    validTime(row.observedAt) && row.observedAt >= attempt.sentAt &&
    (!Number.isSafeInteger(attempt.baseline.seq) || !Number.isSafeInteger(row.seq) || row.seq > attempt.baseline.seq);
}

export function createAgentDelivery({
  directory, state, stateOptions = {}, sessions = new Map(), resolveTranscript, resolveHcTarget, canSend, onEvent, hcBinary = 'hc',
  confirmMs = 15_000, retryMs = 1_000, maxRetries = 2, longQueueMs = 600_000,
  transcriptCheckMs = 1_000, replyGraceMs = 10_000, transportTimeoutMs = 75_000, readySettleMs = 100,
}) {
  if (typeof directory !== 'string' || !directory || !(sessions instanceof Map) ||
    ![confirmMs, retryMs, longQueueMs, transcriptCheckMs, replyGraceMs, transportTimeoutMs, readySettleMs]
      .every(value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) ||
    !Number.isSafeInteger(maxRetries) || maxRetries < 0 ||
    [resolveHcTarget, canSend, onEvent].some(option => option != null && typeof option !== 'function')) {
    throw new TypeError('无效的投递配置');
  }

  const agentState = state ?? createAgentState({ directory: join(directory, 'state'), ...stateOptions });
  const channels = createChannels({ sessions, resolveTranscript, resolveHcTarget, hcBinary, transportTimeoutMs });
  const journal = openJournal(directory);
  const records = new Map(journal.messages.sort((a, b) => a.order - b.order).map(record => [record.id, record]));
  const episodes = journal.working;
  const rows = new Map();
  const live = new Set();
  const readyAfter = new Map();
  const transmitting = new Map();
  const checking = new Map();
  const checkingTargets = new Set();
  const checkAfter = new Map();
  let order = journal.messages.at(-1)?.order ?? 0;
  let hcConnected = false;
  let closed = false;
  let closePromise;
  let scheduled = false;
  let timer;
  let notifying = false;
  let notifyAfter = 0;

  function save(record, type) {
    journal.save(record, type && { type, at: Date.now(), id: record.id, target: record.target, record });
  }

  function schedule() {
    if (closed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!closed) pump();
    });
  }

  function observe(row) {
    if (!row?.address) return;
    const previous = live.has(row.address) ? rows.get(row.address) : undefined;
    rows.set(row.address, row);
    live.add(row.address);
    if (row.source === 'hc' && ready(row) && previous && !ready(previous)) {
      readyAfter.set(row.address, Date.now() + readySettleMs);
    }
    const priorEpisode = episodes.get(row.address);
    if (row.state === 'working' && !row.closed) {
      const since = validTime(row.since) ? row.since : Date.now();
      const same = priorEpisode && sameSession(priorEpisode, row) &&
        (priorEpisode.since === since || previous?.state === 'working' && sameSession(previous, row));
      if (!same) {
        const episode = { ...evidenceRow(row), since, reported: false };
        journal.episode(row.address, episode);
        episodes.set(row.address, episode);
      }
    } else if (priorEpisode && (row.state != null || row.closed)) {
      journal.episode(row.address, null);
      episodes.delete(row.address);
    }

    for (const record of records.values()) {
      if (record.target !== row.address || !['pending', 'undelivered', 'delivered'].includes(record.status)) continue;
      const attempt = lastAttempt(record);
      if (!attempt || attempt.steering || record.reply || !follows(row, attempt)) continue;
      let changed = false;
      const advanced = Number.isSafeInteger(row.turn) && Number.isSafeInteger(attempt.baseline.turn) &&
        row.turn > attempt.baseline.turn;
      if (!attempt.advance && row.observedAt <= attempt.until && (row.state === 'working' || advanced)) {
        attempt.advance = evidenceRow(row);
        attempt.sessionId = row.sessionId;
        changed = true;
      }
      if (!attempt.completion && attempt.advance && ready(row) && row.observedAt >= attempt.advance.observedAt &&
        (!Number.isSafeInteger(row.turn) || !Number.isSafeInteger(attempt.advance.turn) || row.turn >= attempt.advance.turn)) {
        attempt.completion = evidenceRow(row);
        changed = true;
      }
      if (changed) {
        save(record);
        checkAfter.delete(record.id);
      }
    }
  }

  let unsubscribe;
  try {
    for (const row of agentState.snapshot()) rows.set(row.address, row);
    unsubscribe = agentState.subscribe(event => {
      if (closed) return;
      if (event.type === 'status') observe(event.row);
      if (event.type === 'connected' && event.source === 'hc') hcConnected = true;
      if (event.type === 'disconnected' && event.source === 'hc') {
        hcConnected = false;
        for (const [address, row] of rows) if (row.source === 'hc') {
          rows.delete(address);
          live.delete(address);
        }
      }
      if (event.type === 'removed') {
        rows.delete(event.address);
        live.delete(event.address);
        if (episodes.delete(event.address)) journal.episode(event.address, null);
      }
      schedule();
    });
  } catch (error) {
    journal.close();
    throw error;
  }

  function settle(record, attempt, proof) {
    record.status = 'delivered';
    record.deliveredAt = Date.now();
    record.proof = proof;
    save(record, 'delivered');
    if (attempt.steering) checkAfter.delete(record.id);
  }

  function start(record, row) {
    const sentAt = Date.now();
    const inputId = randomUUID();
    const attempt = {
      inputId, sentAt, until: sentAt + transportTimeoutMs + confirmMs, deadline: sentAt + transportTimeoutMs + confirmMs,
      prompt: row.source === 'hc' || row.state === 'working' ? wireText(record.text, inputId) : record.text,
      baseline: evidenceRow(row), steering: row.state === 'working', transport: 'started',
    };
    record.attempts.push(attempt);
    record.status = 'pending';
    delete record.retryAt;
    save(record);
    const operation = Promise.resolve(channels.transmit(row, attempt)).catch(() => 'unknown').then(result => {
      attempt.transport = result;
      attempt.returnedAt = Date.now();
      if (rows.has(record.target)) attempt.afterSend = evidenceRow(rows.get(record.target));
      attempt.deadline = Math.min(attempt.until, attempt.returnedAt + confirmMs);
      if (!attempt.steering && result === 'not-sent') attempt.deadline = attempt.returnedAt;
      attempt.until = Math.min(attempt.until, attempt.returnedAt + confirmMs);
      if (attempt.steering && result === 'not-sent') {
        record.steerRefused = true;
        record.status = 'queued';
      }
      save(record);
    }).finally(() => {
      transmitting.delete(record.target);
      checkAfter.delete(record.id);
      schedule();
    });
    transmitting.set(record.target, operation);
  }

  async function readReply(record, attempt, input) {
    const done = attempt.completion;
    if (['aborted', 'handled', 'failed'].includes(done?.outcome)) return;
    if (attempt.baseline.source === 'hc' ? input?.kind !== 'found' : !done && input?.kind !== 'found') return;
    const reply = await agentState.readReply(record.target, {
      inputId: attempt.inputId, deliveryId: record.id, sentAt: attempt.sentAt,
      ...(input?.path && {
        path: input.path, sessionId: input.sessionId, prompt: input.replyPrompt, nativeTurn: input.nativeTurn,
        sentAt: Math.min(attempt.sentAt, input.at),
        doneAt: done ? Math.min(Date.now(), done.observedAt + replyGraceMs) : Date.now(),
      }),
    });
    if (reply?.text) {
      record.reply = { inputId: attempt.inputId, ...reply };
      save(record, 'reply');
    }
  }

  function check(record, row) {
    const attempt = lastAttempt(record);
    const operation = (async () => {
      const evidence = await channels.inspect(record, attempt, row).catch(() => ({ kind: 'unknown' }));
      if (closed) return;
      if (evidence.kind === 'found' && record.status !== 'delivered') {
        settle(record, attempt, { kind: 'transcript', inputId: attempt.inputId, at: evidence.at,
          nativeTurn: evidence.nativeTurn, state: evidenceRow(row ?? attempt.baseline) });
      }
      if (record.status === 'delivered') {
        if (!attempt.steering && !record.reply) {
          try { await readReply(record, attempt, evidence); } catch { /* 等待转录落盘或来源恢复 */ }
        }
        return;
      }
      if (record.status !== 'undelivered' || attempt.steering) return;
      if (evidence.kind !== 'absent' && attempt.transport !== 'not-sent') return;
      const interruptedBeforeReceipt = attempt.transport === 'started' && evidence.complete === true;
      if (!interruptedBeforeReceipt && !['returned', 'not-sent'].includes(attempt.transport)) return;
      if (record.attempts.length > maxRetries) {
        record.status = 'abandoned';
        record.abandonedAt = Date.now();
        save(record, 'abandoned');
        return;
      }
      record.status = 'queued';
      record.retryAt = Date.now() + retryMs;
      save(record);
    })().finally(() => {
      checking.delete(record.id);
      checkingTargets.delete(record.target);
      checkAfter.set(record.id, Date.now() + transcriptCheckMs);
      schedule();
    });
    checking.set(record.id, operation);
    checkingTargets.add(record.target);
  }

  function notify(now) {
    if (!onEvent || notifying || now < notifyAfter) return;
    const event = journal.next();
    if (!event) return;
    notifying = true;
    void Promise.resolve().then(() => onEvent(event)).then(() => {
      if (!closed) journal.ack(event.eventId);
      notifyAfter = 0;
    }, () => { notifyAfter = Date.now() + retryMs; }).finally(() => {
      notifying = false;
      schedule();
    });
  }

  function pump() {
    clearTimeout(timer);
    let next = Infinity;
    const now = Date.now();
    const queued = new Map();
    const pending = new Set();
    for (const record of records.values()) {
      const attempt = lastAttempt(record);
      if (record.status === 'pending' || record.status === 'undelivered') {
        if (!transmitting.has(record.target) && !attempt.steering && attempt.advance && attempt.transport === 'returned') {
          settle(record, attempt, { kind: 'state', before: attempt.baseline, after: attempt.advance });
        } else if (!transmitting.has(record.target) && !attempt.steering && record.status === 'pending') {
          if (now >= attempt.deadline) {
            record.status = 'undelivered';
            record.undeliveredAt = now;
            save(record, 'undelivered');
          } else next = Math.min(next, attempt.deadline);
        }
        if (!attempt.steering && record.status !== 'delivered') pending.add(record.target);
      }

      if (record.status === 'queued') {
        const list = queued.get(record.target) ?? [];
        list.push(record);
        queued.set(record.target, list);
      }
      const nativeProof = record.proof?.kind === 'transcript';
      const shouldCheck = record.status === 'undelivered' ||
        record.status === 'pending' ||
        record.status === 'delivered' && !attempt.steering && !record.reply && (attempt.completion || nativeProof) &&
          !['aborted', 'handled', 'failed'].includes(attempt.completion?.outcome) &&
          (!checkAfter.has(record.id) ||
            now <= Math.max(attempt.completion?.observedAt ?? record.deliveredAt, attempt.returnedAt ?? 0) + replyGraceMs);
      if (!shouldCheck || checkingTargets.has(record.target) || transmitting.has(record.target)) continue;
      const after = checkAfter.get(record.id) ?? 0;
      if (after > now) next = Math.min(next, after);
      else check(record, rows.get(record.target));
    }

    for (const [address, list] of queued) {
      const row = rows.get(address);
      if (!live.has(address) || row?.closed || row?.source === 'hc' && !hcConnected) continue;
      const episode = episodes.get(address);
      if (row.state === 'working' && episode && !episode.reported) {
        const due = episode.since + longQueueMs;
        if (now >= due) {
          const reported = { ...episode, reported: true };
          const workingMs = now - episode.since;
          journal.episode(address, reported, { type: 'long-queue', at: now, target: address,
            count: list.length, workingSince: episode.since, workingMs,
            message: `${list.length} 条排队，目标 working 已 ${Number((workingMs / 60_000).toFixed(1))} 分钟` });
          episodes.set(address, reported);
        } else next = Math.min(next, due);
      }
      if (transmitting.has(address) || !ready(row) && row.state !== 'working') continue;
      const steering = row.state === 'working';
      if (!channels.available(row, steering) || !steering && pending.has(address)) continue;
      const allowed = record => canSend?.(record, row) !== false;
      const record = list.find(entry => (!steering || entry.steer && !entry.steerRefused) && allowed(entry));
      if (!record) continue;
      const due = Math.max(record.retryAt ?? 0, steering ? 0 : readyAfter.get(address) ?? 0);
      if (now < due) next = Math.min(next, due);
      else start(record, row);
    }

    notify(now);
    if (onEvent && !notifying && notifyAfter > now) next = Math.min(next, notifyAfter);
    if (Number.isFinite(next)) timer = setTimeout(schedule, Math.min(2_147_483_647, Math.max(1, next - Date.now())));
  }

  function send({ id = randomUUID(), sender, target, text, steer = false }) {
    if (closed) throw new Error('投递实例已关闭');
    if (![id, sender, target, text].every(value => typeof value === 'string' && value.trim()) ||
      typeof steer !== 'boolean' || !/^(?:oar:[^\s]+|(?:[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9_-]+)$/.test(target) ||
      text.includes('\0')) throw new TypeError('无效的投递消息');
    const previous = records.get(id);
    if (previous) {
      if (previous.sender !== sender || previous.target !== target || previous.text !== text || previous.steer !== steer) {
        throw new Error(`投递 ID 已用于其他消息：${id}`);
      }
      return structuredClone(previous);
    }
    const record = { id, sender, target, text, steer, status: 'queued', queuedAt: Date.now(), order: ++order, attempts: [] };
    save(record);
    records.set(id, record);
    schedule();
    return structuredClone(record);
  }

  function query({ id, target, status } = {}) {
    return [...records.values()].filter(record => (id == null || record.id === id) &&
      (target == null || record.target === target) && (status == null || record.status === status)).map(record => structuredClone(record));
  }

  function close() {
    if (closed) return closePromise;
    closed = true;
    unsubscribe();
    clearTimeout(timer);
    closePromise = Promise.allSettled([...transmitting.values(), ...checking.values()]).then(() => journal.close());
    return closePromise;
  }

  schedule();
  return { send, query, close, wake: schedule };
}
