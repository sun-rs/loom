import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createAgentState } from '../agent-state/index.mjs';
import { createChannels, wireText } from './channel.mjs';
import { openJournal } from './journal.mjs';

const ready = row => row?.state === 'idle' || row?.state === 'done';
const validTime = value => Number.isFinite(value) && value >= 0;
const lastAttempt = record => record.attempts.at(-1);
export function confirmedAttempt(record) {
  if (record.proof?.kind === 'manual') return;
  const inputId = record.receipt?.inputId ?? record.proof?.inputId;
  return inputId ? record.attempts?.find(attempt => attempt.inputId === inputId) : record.attempts?.at(-1);
}
const manualRetry = record => record.retryRequested || record.disposition && !lastAttempt(record);
const awaitingState = row => row.state == null || row.state === 'unknown' || row.state === 'working';
const sameSession = (left, right) => left.source === right.source &&
  (!left.cli || !right.cli || left.cli === right.cli) &&
  (!left.sessionId || !right.sessionId || left.sessionId === right.sessionId) &&
  (!left.streamId || !right.streamId || left.streamId === right.streamId);

function evidenceRow(row) {
  const { address, source, cli, state, turn, seq, sessionId, streamId, observedAt, since, outcome, closed, project, kind } = row;
  return { address, source, cli, state, turn, seq, sessionId, streamId, observedAt, since, outcome, closed, project, kind };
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
  recoverHcTarget, recoveryCheckMs = 15_000,
}) {
  if (typeof directory !== 'string' || !directory || !(sessions instanceof Map) ||
    ![confirmMs, retryMs, longQueueMs, transcriptCheckMs, replyGraceMs, transportTimeoutMs, readySettleMs, recoveryCheckMs]
      .every(value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) ||
    !Number.isSafeInteger(maxRetries) || maxRetries < 0 ||
    [resolveHcTarget, recoverHcTarget, canSend, onEvent].some(option => option != null && typeof option !== 'function')) {
    throw new TypeError('无效的投递配置');
  }

  const agentState = state ?? createAgentState({ directory: join(directory, 'state'), ...stateOptions });
  const channels = createChannels({ sessions, resolveTranscript, resolveHcTarget, hcBinary, transportTimeoutMs });
  const journal = openJournal(directory);
  const records = new Map(journal.messages.sort((a, b) => a.order - b.order).map(record => [record.id, record]));
  const receipts = new Map();
  const episodes = journal.working;
  const rows = new Map();
  const live = new Set();
  const readyAfter = new Map();
  const recoveryAfter = new Map();
  const probing = new Map();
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

  const receiptKey = (id, target, inputId) => JSON.stringify([target, id, inputId]);

  function nativeReceipt(record, attempt, proof = record.proof, at = record.deliveredAt) {
    const basis = attempt?.completion ?? attempt?.advance ?? attempt?.baseline;
    return { at: proof?.at ?? at, inputId: proof?.inputId ?? attempt?.inputId,
      sessionId: basis?.sessionId, streamId: basis?.streamId,
      turnId: proof?.nativeTurn ?? record.reply?.turnId ?? basis?.turn,
      ...(proof?.kind === 'manual' && { manual: true }) };
  }

  function rememberReceipt(record) {
    function remember(received, members) {
      for (const id of [record.id, ...(members ?? [])]) {
        const proof = id === record.id ? received : { ...received, carrierId: record.id };
        const key = receiptKey(id, record.target);
        if (!receipts.has(key)) receipts.set(key, proof);
        if (received.inputId) receipts.set(receiptKey(id, record.target, received.inputId), proof);
      }
    }
    if (record.status === 'delivered') {
      const attempt = confirmedAttempt(record);
      remember(record.receipt ?? nativeReceipt(record, attempt), record.receipt ? [] : attempt?.batchIds);
    }
    for (const attempt of record.attempts) {
      if (attempt.receipt) remember(attempt.receipt, attempt.batchIds);
    }
  }

  for (const record of records.values()) rememberReceipt(record);

  function receipt(id, target, sessionId, inputId) {
    const received = receipts.get(receiptKey(id, target, inputId));
    if (sessionId && received?.sessionId && sessionId !== received.sessionId) return;
    return received && { ...received };
  }

  function saveRecords(group, type) {
    const at = Date.now();
    journal.saveBatch(group.map(record => ({
      record, ...(type && { event: { type, at, id: record.id, target: record.target, record } }),
    })));
    for (const record of group) rememberReceipt(record);
  }

  const save = (record, type) => saveRecords([record], type);
  const batchFor = (record, attempt = lastAttempt(record)) => {
    if (!attempt?.batchIds) return records.get(record.id) === record ? [record] : [];
    return attempt.batchIds.map(id => records.get(id)).filter(member =>
      member && !member.receipt && !['cancelled', 'abandoned'].includes(member.status) &&
      member.proof?.kind !== 'manual' && lastAttempt(member)?.inputId === attempt.inputId);
  };

  function attemptMembers(record, attempt) {
    return [...new Set([record.id, ...(attempt.batchIds ?? [])])].flatMap(id => {
      const member = records.get(id);
      if (member?.target !== record.target) return [];
      const index = member.attempts.findIndex(prior => prior.inputId === attempt.inputId);
      return index === -1 ? [] : [{ member, index }];
    });
  }

  function saveAttempt(record, attempt, change, type) {
    const group = batchFor(record, attempt);
    if (!group.length) return;
    for (const member of group) change(member);
    saveRecords(group, type);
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
      const attempt = record.status === 'delivered' ? confirmedAttempt(record) : lastAttempt(record);
      if (!attempt || attempt.steering || attempt.recovery || record.reply || !follows(row, attempt)) continue;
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
    const at = Date.now();
    const confirmed = { ...proof, inputId: attempt.inputId };
    const members = attemptMembers(record, attempt);
    const entries = [];
    for (const { member, index } of members) {
      const prior = member.attempts[index];
      if (prior.receipt) continue;
      prior.receipt = nativeReceipt(member, prior, confirmed, at);
      const terminal = ['cancelled', 'delivered'].includes(member.status);
      if (!terminal) {
        member.status = 'delivered';
        member.deliveredAt = at;
        member.proof = confirmed;
        delete member.retryRequested;
        if (attempt.steering) checkAfter.delete(member.id);
      }
      entries.push({ record: member, ...(!terminal && { event: { type: 'delivered', at, id: member.id, target: member.target, record: member } }) });
    }
    if (entries.length) {
      journal.saveBatch(entries);
      for (const { record } of entries) rememberReceipt(record);
    }
  }

  function settleConfirmed(record) {
    if (records.get(record.id) !== record || !['queued', 'pending', 'undelivered'].includes(record.status)) return;
    const received = receipt(record.id, record.target, rows.get(record.target)?.sessionId);
    if (!received) return;
    const updated = { ...record, status: 'delivered', deliveredAt: received.at, receipt: received };
    delete updated.retryRequested;
    save(updated, 'delivered');
    records.set(record.id, updated);
    return true;
  }

  function writableGroup(group, row) {
    return group.every(record => records.get(record.id) === record && record.status === 'queued' &&
      !settleConfirmed(record) && canSend?.(record, row) !== false);
  }

  async function inspectHistory(group, row, strict, inputId) {
    let absent = true;
    let inspected = false;
    for (const record of group) {
      for (const [index, attempt] of [...record.attempts].entries()) {
        if (inputId != null && attempt.inputId !== inputId) continue;
        inspected = true;
        const requireComplete = strict || index < (record.retryFrom ?? 0);
        const evidence = await channels.inspect(record, attempt, row, requireComplete).catch(() => ({ kind: 'unknown' }));
        if (evidence.kind === 'found') return { match: { record, attempt, evidence } };
        // A guard refusal is evidence only about this input ID. Even if one
        // attempt is unresolved, keep looking for receipts on the others.
        const definitelyAbsent = attempt.transport === 'not-sent' || evidence.kind === 'absent' &&
          (requireComplete ? evidence.complete === true : !attempt.recovery &&
            (attempt.transport === 'returned' || attempt.transport === 'started' && evidence.complete === true));
        absent &&= definitelyAbsent;
      }
    }
    return { absent: inspected && absent };
  }

  function settleMatch(match, row) {
    const { record, attempt, evidence } = match;
    const saved = record.attempts.find(prior => prior.inputId === attempt.inputId);
    if (records.get(record.id) !== record || !saved) return;
    settle(record, saved, { kind: 'transcript', at: evidence.at, nativeTurn: evidence.nativeTurn,
      state: evidenceRow(row ?? attempt.baseline) });
  }

  async function review(id, inputId) {
    const record = records.get(id);
    if (!record || closed) return {};
    const row = rows.get(record.target);
    const confirmed = () => receipt(id, record.target, undefined, inputId);
    const known = confirmed();
    if (known) return { receipt: known };
    const prior = lastAttempt(record);
    const { match, absent } = await inspectHistory([record], row, true, inputId);
    if (closed || records.get(id) !== record) return {};
    if (match) { settleMatch(match, row); schedule(); }
    return { receipt: confirmed(), absent: absent && prior === lastAttempt(record) && !transmitting.has(record.target) };
  }

  function start(group, row, recovery) {
    if (!writableGroup(group, row)) { schedule(); return; }
    const [record] = group;
    const prior = lastAttempt(record);
    const checkHistory = group.some(member => lastAttempt(member));
    const prepareHc = row.source === 'hc' && ready(row) && !recovery;
    if (!checkHistory && !prepareHc) return transmit(group, row, recovery);
    const address = row.address;
    if (checkingTargets.has(address)) return;
    const manual = Boolean(record.retryRequested);
    const operation = (async () => {
      // Resolve the destination before checking receipts. A receipt can appear
      // while HC is looking up the terminal.
      const target = prepareHc ? await channels.hcTarget(row).catch(() => undefined) : undefined;
      const { match, absent } = checkHistory ? await inspectHistory(group, row, manual) : { absent: true };
      if (closed || records.get(record.id) !== record || lastAttempt(record) !== prior) return;
      const current = rows.get(address);
      if (match) {
        settleMatch(match, current ?? row);
        return;
      }
      if (!live.has(address) || current?.closed || current?.source === 'hc' && !hcConnected ||
          !['source', 'cli', 'state', 'turn', 'streamId', 'sessionId', 'workingSince', 'created', 'pid']
            .every(key => current?.[key] === row[key]) ||
          !writableGroup(group, current)) return;
      if (prepareHc) {
        if (!target || target.deferred) {
          readyAfter.set(address, Date.now() + retryMs);
          return;
        }
        if (Date.now() < (readyAfter.get(address) ?? 0)) return;
      }
      if (absent) {
        // Keep the last state and receipt check in the same turn as the write.
        transmit(group, current, recovery, target);
        return;
      }
      for (const member of group) member.status = 'undelivered';
      saveRecords(group);
    })().finally(() => {
      checking.delete(record.id);
      checkingTargets.delete(address);
      checkAfter.set(record.id, Date.now() + transcriptCheckMs);
      schedule();
    });
    checking.set(record.id, operation);
    checkingTargets.add(address);
  }

  function transmit(group, row, recovery, preparedHcTarget) {
    if (group[0].retryRequested) {
      const previous = group[0];
      const updated = dispositionRecord(previous, previous.retryRequested, previous.disposition);
      updated.retryFrom = previous.attempts.length;
      records.set(updated.id, updated);
      group = [updated];
    }
    const [record] = group;
    const sentAt = Date.now();
    const inputId = randomUUID();
    const steering = !recovery && row.state === 'working';
    const batchIds = group.length > 1 ? group.map(member => member.id) : undefined;
    const body = batchIds ? group.map(member => `--- 投递 ${member.id} ---\n${member.text}`).join('\n\n') : record.text;
    const attempt = {
      inputId, sentAt, until: sentAt + transportTimeoutMs + confirmMs, deadline: sentAt + transportTimeoutMs + confirmMs,
      prompt: batchIds || row.source === 'hc' || steering ? wireText(body, inputId) : body,
      baseline: evidenceRow(row), steering, transport: 'started', ...(batchIds && { batchIds }),
      ...(recovery && { recovery: true }),
    };
    for (const member of group) {
      member.attempts.push(member === record ? attempt : structuredClone(attempt));
      member.status = 'pending';
      delete member.retryAt;
    }
    // A restart can observe either the entire shared attempt or no attempt.
    saveRecords(group);
    const transmit = recovery ? Promise.resolve().then(() => recovery.submit(attempt)) : channels.transmit(row, attempt, preparedHcTarget);
    const operation = transmit.catch(() => 'unknown').then(result => {
      const returnedAt = Date.now();
      const until = Math.min(attempt.until, returnedAt + confirmMs);
      const deadline = !steering && result === 'not-sent' ? returnedAt : until;
      const current = rows.get(record.target);
      saveAttempt(record, attempt, member => {
        Object.assign(lastAttempt(member), { transport: result, returnedAt, until, deadline,
          ...(current && { afterSend: evidenceRow(current) }) });
        if (steering && result === 'not-sent' && member.status !== 'delivered') {
          member.steerRefused = true;
          member.status = member.retryRequested ? 'undelivered' : 'queued';
        }
      });
    }).finally(() => {
      transmitting.delete(record.target);
      checkAfter.delete(record.id);
      schedule();
    });
    transmitting.set(record.target, operation);
  }

  function probeRecovery(record, row) {
    const address = row.address;
    const op = Promise.resolve().then(() => recoverHcTarget(row)).catch(() => undefined).then(recovery => {
      const current = rows.get(address);
      if (recovery && !closed && hcConnected && current && !current.closed &&
          ['state', 'turn', 'streamId', 'sessionId', 'workingSince'].every(key => current[key] === row[key]) &&
          record.status === 'queued' && records.get(record.id) === record && canSend?.(record, current) !== false) {
        start([record], current, recovery);
      }
    }).finally(() => {
      probing.delete(address);
      recoveryAfter.set(address, Date.now() + recoveryCheckMs);
      schedule();
    });
    probing.set(address, op);
  }

  async function readReply(record, attempt, input) {
    const done = attempt.completion;
    if (['aborted', 'handled', 'failed'].includes(done?.outcome)) return;
    if (attempt.baseline.source === 'hc' && input?.kind !== 'found') return;
    const reply = await agentState.readReply(record.target, {
      inputId: attempt.inputId, deliveryId: record.id, sentAt: attempt.sentAt,
      sessionId: attempt.baseline.sessionId, streamId: attempt.baseline.streamId,
      ...(input?.path && {
        path: input.path, sessionId: input.sessionId, prompt: input.replyPrompt, nativeTurn: input.nativeTurn,
        sentAt: Math.min(attempt.sentAt, input.at),
        doneAt: done ? Math.min(Date.now(), done.observedAt + replyGraceMs) : Date.now(),
      }),
    });
    if (reply?.text) {
      const members = attemptMembers(record, attempt).map(({ member }) => member)
        .filter(member => member.status === 'delivered' && confirmedAttempt(member)?.inputId === attempt.inputId);
      for (const member of members) member.reply = { inputId: attempt.inputId, ...reply };
      if (members.length) saveRecords(members, 'reply');
    }
  }

  function check(record, row) {
    const attempt = record.status === 'delivered' ? confirmedAttempt(record) : lastAttempt(record);
    const batch = batchFor(record);
    const verifyRetry = batch.some(member => member.retryRequested);
    const operation = (async () => {
      const history = record.status === 'delivered' ? inspectHistory([record], row, false, attempt.inputId) :
        inspectHistory(batch, row, verifyRetry);
      const { match, absent } = await history;
      if (closed || records.get(record.id) !== record) return;
      if (match) settleMatch(match, row);
      if (record.status === 'delivered') {
        const confirmed = confirmedAttempt(record);
        if (confirmed && !confirmed.steering && !record.reply) {
          const evidence = match?.attempt.inputId === confirmed.inputId ? match.evidence : undefined;
          try { await readReply(record, confirmed, evidence); } catch { /* 等待转录落盘或来源恢复 */ }
        }
        return;
      }
      if (match) return;
      const retries = batchFor(record, attempt).filter(member => member.retryRequested);
      if (retries.length) {
        // The old attempt remains authoritative until the transport or its
        // bound, complete transcript proves that the input did not arrive.
        if (absent) {
          const released = retries.filter(member => member.status !== 'queued');
          for (const member of released) member.status = 'queued';
          if (released.length) saveRecords(released);
        }
        return;
      }
      if (record.status !== 'undelivered' || attempt.steering && attempt.transport !== 'not-sent' || !absent) return;
      if (record.attempts.length - (record.retryFrom ?? 0) > maxRetries) {
        saveAttempt(record, attempt, member => {
          member.status = 'abandoned';
          member.abandonedAt = Date.now();
        }, 'abandoned');
        return;
      }
      saveAttempt(record, attempt, member => {
        member.status = 'queued';
        member.retryAt = Date.now() + retryMs;
      });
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
    const heads = new Map();
    for (const record of records.values()) {
      if (settleConfirmed(record)) continue;
      const attempt = record.status === 'delivered' ? confirmedAttempt(record) : lastAttempt(record);
      const representative = record.status === 'delivered' || !attempt?.batchIds || batchFor(record, attempt)[0] === record;
      if (representative && (record.status === 'pending' || record.status === 'undelivered')) {
        if (!transmitting.has(record.target) && !attempt.steering && attempt.advance && attempt.transport === 'returned') {
          settle(record, attempt, { kind: 'state', before: attempt.baseline, after: attempt.advance });
        } else if (!transmitting.has(record.target) && !attempt.steering && record.status === 'pending') {
          if (now >= attempt.deadline) {
            saveAttempt(record, attempt, member => {
              member.status = 'undelivered';
              member.undeliveredAt = now;
            }, 'undelivered');
          } else next = Math.min(next, attempt.deadline);
        }
        if (!attempt.steering && record.status !== 'delivered') pending.add(record.target);
      }

      if (record.status === 'queued') {
        const list = queued.get(record.target) ?? [];
        list.push(record);
        queued.set(record.target, list);
      }
      if (['queued', 'pending', 'undelivered'].includes(record.status) && !record.id.startsWith('agent-reminders:') &&
          !heads.has(record.target)) heads.set(record.target, record);
      const nativeProof = record.proof?.kind === 'transcript';
      const shouldCheck = !record.receipt && (record.status === 'undelivered' ||
        record.status === 'pending' ||
        record.status === 'delivered' && attempt && !attempt.steering && !record.reply && (attempt.completion || nativeProof || attempt.baseline.source === 'oar') &&
          !['aborted', 'handled', 'failed'].includes(attempt.completion?.outcome) &&
          (!checkAfter.has(record.id) ||
            now <= Math.max(attempt.completion?.observedAt ?? record.deliveredAt, attempt.returnedAt ?? 0) + replyGraceMs));
      if (!representative || !shouldCheck || checkingTargets.has(record.target) || transmitting.has(record.target)) continue;
      const after = checkAfter.get(record.id) ?? 0;
      if (after > now) next = Math.min(next, after);
      else check(record, rows.get(record.target));
    }

    for (const [address, head] of heads) {
      const row = rows.get(address);
      if (!hcConnected || !live.has(address) || row?.closed || row?.cli !== 'agy' || row.source === 'oar') continue;
      const allowed = record => canSend?.(record, row) !== false;
      const due = head.queuedAt + longQueueMs;
      if ((awaitingState(row) || lastAttempt(head)?.recovery) && (head.status !== 'queued' || allowed(head))) {
        if (now < due) next = Math.min(next, due);
        else if (head.heldQueueTarget !== address) {
          head.heldQueueTarget = address;
          journal.saveBatch([{ record: head, event: { type: 'held-queue', at: now, record: head, state: row.state, project: row.project } }]);
        }
      }
      if (!recoverHcTarget || probing.has(address) || transmitting.has(address) || checkingTargets.has(address) || !awaitingState(row)) continue;
      const manual = queued.get(address)?.find(record => manualRetry(record) && allowed(record));
      const record = manual ?? head;
      if (!manual && (pending.has(address) || head.status !== 'queued' || !allowed(head))) continue;
      const workingAt = row.workingSince ?? row.since ?? record.queuedAt;
      const probeAt = Math.max(manual ? 0 : due, row.state === 'working' ? workingAt + longQueueMs : 0,
        recoveryAfter.get(address) ?? 0, record.retryAt ?? 0);
      if (now < probeAt) next = Math.min(next, probeAt);
      else probeRecovery(record, row);
    }

    for (const [address, list] of queued) {
      const row = rows.get(address);
      if (!live.has(address) || row?.closed || row?.source === 'hc' && !hcConnected) continue;
      const episode = episodes.get(address);
      if ((row.cli !== 'agy' || row.source === 'oar') && row.state === 'working' && episode && !episode.reported) {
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
      if (probing.has(address) || transmitting.has(address) || !ready(row) && row.state !== 'working') continue;
      const steering = row.state === 'working';
      if (!channels.available(row, steering)) continue;
      const allowed = record => canSend?.(record, row) !== false;
      const index = list.findIndex(entry => (steering ? entry.steer && entry.urgent && !entry.steerRefused :
        !pending.has(address) || manualRetry(entry)) && allowed(entry));
      if (index < 0) continue;
      const record = list[index];
      const previous = lastAttempt(record);
      const group = previous?.batchIds && !record.retryRequested ? batchFor(record, previous) : [record];
      const combinable = entry => !lastAttempt(entry) && !entry.disposition && !entry.urgent && entry.combine !== false;
      if (!steering && combinable(record)) {
        for (const entry of list.slice(index + 1)) {
          if (!combinable(entry) || !allowed(entry)) break;
          group.push(entry);
        }
      }
      if (group.some(member => member.status !== 'queued' || !allowed(member))) continue;
      const due = Math.max(...group.map(member => member.retryAt ?? 0), steering ? 0 : readyAfter.get(address) ?? 0);
      if (now < due) next = Math.min(next, due);
      else start(group, row);
    }

    notify(now);
    if (onEvent && !notifying && notifyAfter > now) next = Math.min(next, notifyAfter);
    if (Number.isFinite(next)) timer = setTimeout(schedule, Math.min(2_147_483_647, Math.max(1, next - Date.now())));
  }

  function send({ id = randomUUID(), sender, target, text, steer = false, urgent = false, combine = true, disposition }) {
    if (closed) throw new Error('投递实例已关闭');
    if (![id, sender, target, text].every(value => typeof value === 'string' && value.trim()) ||
      ![steer, urgent, combine].every(flag => typeof flag === 'boolean') || !/^(?:oar:[^\s]+|(?:[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9_-]+)$/.test(target) ||
      text.includes('\0')) throw new TypeError('无效的投递消息');
    const previous = records.get(id);
    if (previous) {
      if (previous.sender !== sender || previous.target !== target || previous.text !== text || previous.steer !== steer || Boolean(previous.urgent) !== urgent ||
          (previous.combine !== false) !== combine) {
        throw new Error(`投递 ID 已用于其他消息：${id}`);
      }
      return structuredClone(previous);
    }
    const record = { id, sender, target, text, steer, urgent, combine, status: 'queued', queuedAt: Date.now(), order: ++order,
      attempts: [], ...(disposition != null && { disposition }) };
    save(record);
    records.set(id, record);
    schedule();
    return structuredClone(record);
  }

  function retarget(id, target) {
    if (closed) throw new Error('投递实例已关闭');
    if (typeof target !== 'string' || !/^(?:oar:[^\s]+|(?:[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9_-]+)$/.test(target)) {
      throw new TypeError('无效的投递目标');
    }
    const record = records.get(id);
    if (record?.status !== 'queued' || record.attempts.length) return false;
    const updated = { ...record, target };
    save(updated);
    records.set(id, updated);
    schedule();
    return true;
  }

  function dispositionRecord(previous, { action, at, retryText }, disposition) {
    const next = { ...previous, text: retryText ?? previous.text, disposition,
      status: action === 'release' ? 'queued' : action === 'cancel' ? 'cancelled' : 'delivered',
      queuedAt: action === 'release' ? at : previous.queuedAt,
    };
    for (const key of ['retryRequested', 'retryAt', 'steerRefused', 'undeliveredAt', 'abandonedAt', 'heldQueueTarget',
      'deliveredAt', 'proof', 'receipt', 'reply']) delete next[key];
    if (action === 'mark-delivered') Object.assign(next, { deliveredAt: at, proof: { kind: 'manual' } });
    return next;
  }

  function applyDisposition(id, { action, at }, disposition, retryText) {
    const previous = records.get(id);
    if (!previous || (previous.disposition ?? 0) >= disposition) return;
    if (action === 'release' && settleConfirmed(previous)) { schedule(); return; }
    if (action === 'release' && ['delivered', 'cancelled', 'abandoned'].includes(previous.status)) return;
    const request = { action, at, retryText };
    if (action === 'release' && lastAttempt(previous)) {
      const updated = { ...previous, disposition, retryRequested: request,
        status: previous.status === 'pending' ? 'pending' : 'undelivered' };
      save(updated);
      // An in-flight transport or receipt check still owns this attempt.
      Object.assign(previous, updated);
    } else {
      const updated = dispositionRecord(previous, request, disposition);
      save(updated);
      records.set(id, updated);
    }
    checkAfter.delete(id);
    schedule();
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
    closePromise = Promise.allSettled([...transmitting.values(), ...checking.values(), ...probing.values()]).then(() => journal.close());
    return closePromise;
  }

  schedule();
  return { send, retarget, applyDisposition, query, receipt, review, close, wake: schedule };
}
