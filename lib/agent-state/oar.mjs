import { closeSync, fstatSync, openSync, readSync, watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const quotaFailures = new Set(['quota', 'rate_limited', 'billing']);

function requestKind(observe, record, type) {
  const native = record.body.native;
  // Kimi's ACP bridge encodes a structured choice as request_permission.
  if (type === 'session/request_permission' && /^q\d+_opt_\d+$/.test(native?.options?.[0]?.optionId ?? '') &&
      /\bAskUserQuestion\b/.test(native?.toolCall?.title ?? '')) return 'question';
  return observe.appRequestKind(type);
}

function terminalOutcome(outcome) {
  if (outcome?.kind === 'completed') return { state: 'done', outcome: 'completed' };
  if (outcome?.kind === 'aborted') return { state: 'idle', outcome: 'aborted' };
  if (outcome?.failure === 'auth') return { state: 'blocked', kind: 'auth', outcome: 'failed' };
  if (quotaFailures.has(outcome?.failure)) return { state: 'error', kind: 'quota', outcome: 'failed', failure: outcome.failure };
  return { state: 'error', outcome: 'failed', failure: outcome?.failure };
}

function isRoot(record, session) {
  return record.sessionId === session.id && record.agentPath.length === 0;
}

// The host already owns the OAR Session. Observing it neither opens a runtime
// nor asks the application to authenticate to a different host.
export function createOarObserver({
  session, observe, cli, id = session.id, emit, onError, initialTurn = 0, streamId = randomUUID(),
}) {
  let status = observe.initialStatus;
  let settled = { state: 'idle' };
  let closed = false;
  let seq = -1;
  let turn = initialTurn;
  let row;
  let unsubscribe;
  const pending = new Map();

  function apply(record) {
    if (record.seq <= seq) return;
    if (record.seq !== seq + 1) throw new Error('Missing OAR record in snapshot');
    seq = record.seq;
    if (closed) return;

    const before = status;
    status = observe.reduceStatus(before, record, session.id);
    if (status.kind === 'running' && (before.kind !== 'running' || before.sinceSeq !== status.sinceSeq)) {
      if (!status.compaction) turn++;
      settled = { state: 'idle' };
    }

    if (isRoot(record, session)) {
      for (const event of observe.eventsOf(record)) {
        switch (event.kind) {
          case 'app_request': {
            const kind = requestKind(observe, record, event.type);
            if (kind === 'approval') pending.set(event.requestId, 'permission');
            if (kind === 'question') pending.set(event.requestId, 'question');
            break;
          }
          case 'app_answered':
          case 'app_request_cancelled':
            pending.delete(event.requestId);
            break;
          case 'turn_ended':
            if (before.kind === 'running' && status.kind === 'idle') {
              pending.clear();
              settled = terminalOutcome(event.outcome);
            }
            break;
          case 'input_handled':
            // Pi RPC commands can finish without starting a model turn.
            if (status.kind === 'idle') {
              pending.clear();
              settled = { state: 'idle', outcome: 'handled' };
            }
            break;
          case 'exited':
          case 'released':
            pending.clear();
            closed = true;
            if (status.lastTurnOutcome) settled = terminalOutcome(status.lastTurnOutcome);
            else if (event.kind === 'exited' && event.code !== 0) settled = { state: 'error', outcome: 'exited' };
            break;
        }
      }
      const body = record.body;
      if (record.kind === 'response' && body.kind === 'rejected' && (body.failure || body.code === 'runtime_refused') &&
          before.kind === 'running' && before.requestId === record.requestId && status.kind === 'idle') {
        settled = terminalOutcome({ failure: body.failure });
      }
    }
    const blocking = pending.entries().next().value;
    const next = blocking ? { state: 'blocked', kind: blocking[1], requestId: blocking[0] } :
      status.kind === 'running' && !closed ? { state: 'working' } : settled;
    const eventAt = Math.max(row?.eventAt ?? 0, record.receivedAt);
    const sameState = row?.state === next.state && row.kind === next.kind && row.turn === turn && row.outcome === next.outcome;
    row = { source: 'oar', id, cli, sessionId: session.id, streamId, turnBase: initialTurn, ...next,
      since: sameState ? row.since : eventAt, eventAt, turn, seq, closed };
  }

  function reconcile() {
    const before = row;
    for (const record of session.records()) if (record.seq > seq) apply(record);
    if (!row) {
      const now = Date.now();
      row = { source: 'oar', id, cli, sessionId: session.id, streamId, turnBase: initialTurn,
        state: 'idle', since: now, eventAt: now, turn, seq, closed };
    }
    if (row !== before) emit(row);
  }

  return {
    connect() {
      if (unsubscribe) return;
      reconcile();
      unsubscribe = session.rawEvents(record => {
        try {
          if (record.seq <= seq) return;
          if (record.seq > seq + 1) reconcile();
          if (record.seq <= seq) return;
          const before = row;
          apply(record);
          if (row !== before) emit(row);
        } catch (error) {
          if (!onError) throw error;
          onError(error);
        }
      }, { sessionId: session.id, afterSeq: seq });
    },
    disconnect() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}

// Use the current table's existing registration, update and archival paths.
export function bindOar(table, { session, id = session.id, task, change = () => {}, ...options }) {
  const address = `oar:${id}`;
  const first = session.records()[0];
  const streamId = options.streamId ?? first?.id ?? randomUUID();
  const prior = table.terminals.get(address)?.event;
  const initialTurn = (prior?.streamId === streamId ? prior?.turnBase : prior?.turn) ?? 0;
  return createOarObserver({ ...options, session, id, initialTurn, streamId, emit(row) {
    if (!table.terminals.has(address) && !row.closed) {
      table.register({ address, provider: row.cli, source: row.source, task });
    }
    const previous = table.terminals.get(address)?.event;
    const next = table.apply({ ...row, address, provider: row.cli, at: row.eventAt },
      { reconcile: previous?.streamId !== row.streamId });
    if (next) change(next);
  } });
}

// The loom relay journal carries turn outcomes and exits. Interactive requests
// are available on the native Session subscription above.
export function applyOarRelay(table, record, provider) {
  const { addr, eventId, streamId, seq, sessionId, at, type } = record;
  if (typeof addr !== 'string' || !/^oar-[a-z0-9-]+$/i.test(addr) || typeof eventId !== 'string' ||
      typeof streamId !== 'string' || !Number.isSafeInteger(seq) || !Number.isSafeInteger(at)) return null;
  const address = `oar:${addr}`;
  const prior = table.terminals.get(address)?.event;
  if (prior && (prior.at > at || prior.eventId === eventId || (prior.streamId === streamId && prior.seq > seq))) return null;
  let result;
  if (type === 'stream-opened') {
    if (prior?.streamId === streamId) return null;
    result = { state: 'idle' };
  } else if (type === 'turn-start') result = { state: 'working' };
  else if (type === 'turn-end') result = terminalOutcome(record.outcome);
  else if (type === 'exited' && record.exitCode != null && record.exitCode !== 0) {
    result = { state: 'error', outcome: 'exited' };
  } else return null;
  table.register({ address, source: 'oar', ...(provider && { provider }) });
  return table.apply({ ...result, address, source: 'oar', sessionId, at, seq, streamId, eventId,
    turn: record.turn ?? prior?.turn ?? 0 }, { reconcile: true });
}

export async function followOarRelay(table, path, { signal, change = () => {} } = {}) {
  let offset = 0;
  let identity;
  const buffer = Buffer.alloc(64 * 1024);
  function catchUp() {
    const fd = openSync(path, 'r');
    try {
      const { dev, ino, size } = fstatSync(fd);
      const key = `${dev}:${ino}`;
      if (identity !== key || size < offset) offset = 0;
      identity = key;
      let pending = Buffer.alloc(0);
      for (let pos = offset; pos < size;) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - pos), pos);
        if (!count) break;
        pos += count;
        pending = Buffer.concat([pending, buffer.subarray(0, count)]);
        const end = pending.lastIndexOf(10);
        if (end < 0) continue;
        for (const line of pending.subarray(0, end).toString('utf8').split('\n')) {
          if (!line) continue;
          const row = applyOarRelay(table, JSON.parse(line));
          if (row) change(row);
        }
        offset += end + 1;
        pending = pending.subarray(end + 1);
      }
    } finally { closeSync(fd); }
  }
  while (!signal?.aborted) {
    try {
      await new Promise((resolve, reject) => {
        const failed = error => { reject(error); watcher.close(); };
        const refresh = () => {
          try { catchUp(); } catch (error) { failed(error); }
        };
        const watcher = watch(dirname(path), { signal }, (_event, name) => {
          if (name == null || name === basename(path)) refresh();
        });
        const audit = setInterval(refresh, 2000);
        watcher.on('error', failed);
        watcher.on('close', () => { clearInterval(audit); resolve(); });
        refresh();
      });
    } catch (error) {
      if (!['ENOENT', 'EIO', 'ENOSPC', 'EMFILE'].includes(error.code)) throw error;
    }
    if (signal?.aborted) break;
    await delay(250, undefined, { signal }).catch(error => { if (error.name !== 'AbortError') throw error; });
  }
}

function matchingControl(session, control, inputId, records) {
  if (control?.kind !== 'accepted' || typeof inputId !== 'string' || !inputId) return false;
  const request = records[control.seq];
  const response = records[control.response?.seq];
  return request?.kind === 'request' && response?.kind === 'response' &&
    isRoot(request, session) && isRoot(response, session) &&
    request.direction === 'toRuntime' && request.body.kind === 'prompt' && request.body.inputId === inputId &&
    request.id === control.requestId && response.requestId === control.requestId && response.body.kind === 'accepted';
}

export function readOarReply(session, observe, control, inputId) {
  const records = session.records();
  if (!matchingControl(session, control, inputId, records)) return null;
  if (observe.turnEndAfter(records, control.seq, session.id, inputId)?.kind !== 'completed') return null;
  let view = observe.initialSessionView(session.id);
  let lastSeq;
  for (const record of records) {
    view = observe.reduceSessionView(view, record, session.id);
    if (view.messages.some(message => message.kind === 'turn' && message.openedBy === control.requestId &&
        message.outcome?.kind === 'completed')) {
      lastSeq = record.seq;
      break;
    }
  }
  const completed = view.messages.findLast(message => message.kind === 'turn' &&
    message.openedBy === control.requestId && message.outcome?.kind === 'completed');
  const text = completed?.sections.filter(section => isRoot(section, session))
    .flatMap(section => section.parts).findLast(part => part.kind === 'text')?.text;
  if (!text?.trim()) return null;
  const before = observe.usageOf(records.filter(record => record.seq < control.seq), session.id).value.total;
  const after = observe.usageOf(records.filter(record => record.seq <= lastSeq), session.id).value.total;
  const usage = after && Object.fromEntries(Object.entries(after).flatMap(([key, value]) => {
    const baseline = before ? before[key] : 0;
    return Number.isSafeInteger(value) && Number.isSafeInteger(baseline) && value >= baseline ?
      [[key, value - baseline]] : [];
  }));
  return { inputId, text, usage: usage && Object.keys(usage).length ? usage : null,
    startedAt: records[control.seq].receivedAt, endedAt: records.find(record => record.seq === lastSeq)?.receivedAt };
}
