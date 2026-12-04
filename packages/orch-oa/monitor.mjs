import { addressOf, coveragePause, openEpisode, reminderPrefix } from './sources.mjs';

export const monitorTypes = ['monitor-working'];
const unavailable = new Set(['unknown', 'disconnected', 'unavailable', 'error']);
const startsRequest = ({ body }, request) => body.sessionId === request.sessionId && body.id === request.requestId;
const sameInstance = (watch, start) => start && startsRequest(start, watch) &&
  watch.stageStartedAt === Date.parse(start.at) && (watch.requestSeq == null || watch.requestSeq === start.body.seq);
const requestObject = (address, { requestId, sessionId }, startedAt) => [requestId, addressOf(address), sessionId, startedAt];
const gapReason = ({ gap }) => gap && `历史缺口 · ${gap.reason}`;
const resolves = (watch, { body: record }) => record.sessionId === watch.sessionId && (
  record.kind === 'response' && record.body.kind === 'answered' && record.requestId === watch.requestId ||
  record.kind === 'frame' && record.body.events.some(event =>
    event.kind === 'app_request_cancelled' && event.requestId === watch.requestId));

export function createDeliveryMonitor(store, delivery, { history, blockTimes, workingMs, escalateTo, escalateMs }) {
  const live = new Map();
  const coverage = key => live.get(addressOf(key));

  function bind(key, cursor) {
    const address = addressOf(key);
    const row = { openId: key.openId, cursor, attached: true, reason: '等待当前会话证据' };
    live.set(address, row);
    return () => {
      if (live.get(address) === row) live.set(address, { attached: false, reason: '会话未挂接' });
    };
  }

  function observe(row, finish) {
    const binding = coverage(row);
    const gap = gapReason(row);
    if (!binding?.attached) {
      if (gap) live.set(addressOf(row), { attached: false, reason: gap });
      return;
    }
    if (row.gap?.to > binding.cursor && (!row.gap.key?.openId || row.gap.key.openId === binding.openId)) binding.reason = gap;
    if (row.openId !== binding.openId || row.cursor <= binding.cursor) return;
    const records = [...history.read({ key: row, from: binding.cursor + 1, to: row.cursor })]
      .filter(entry => entry.key.openId === row.openId && entry.source === 'oar-record');
    if (unavailable.has(row.status)) binding.reason = row.status === 'unknown' && gap ? gap : row.status;
    else if (records.some(entry => entry.cursor > (row.gap?.to ?? 0))) {
      binding.reason = undefined;
      binding.current = row;
    }
    if (records.length) project(row, binding, records, finish);
    binding.cursor = row.cursor;
  }

  function project(row, binding, records = [], finish) {
    const previous = store.monitor.all().filter(watch => addressOf(watch.address) === addressOf(row));
    const ended = row.status === 'exited' || row.status === 'released';
    const starts = row.pendingRequests.length || previous.some(watch => watch.type === 'blocked') ?
      [...history.read({ key: row, to: row.cursor })].filter(entry => entry.key.openId === row.openId &&
        entry.source === 'oar-record' && entry.body.kind === 'request' && entry.body.direction === 'toApp') : [];
    for (const old of previous) {
      if (old.type !== 'blocked' || !records.some(entry => ended || resolves(old, entry) &&
        sameInstance(old, starts.findLast(start => start.cursor < entry.cursor && startsRequest(start, old))))) continue;
      const todo = store.find(old.id);
      if (todo) finish({ ...todo, pausedReason: undefined }, '原请求已解除或会话已结束');
      store.mark(old.requestSeq == null ? JSON.stringify(['blocked', requestObject(old.address, old, old.stageStartedAt)]) : old.id);
      store.monitor.remove(old.id);
    }
    if (binding.reason) return;
    binding.requests = row.pendingRequests.map(request =>
      starts.findLast(start => start.body.seq === request.seq && startsRequest(start, request))).filter(Boolean);
    const seen = new Set();
    const address = { runtime: row.runtime, nativeId: row.nativeId };
    function watch(type, id, seq, stage, delay, extra = {}) {
      const workingObject = [id, addressOf(address), row.openId, seq];
      const start = binding.requests.find(entry => entry.body.seq === seq && startsRequest(entry, extra));
      if (type === 'blocked') {
        if (!start || previous.some(watch => watch.type === type && sameInstance(watch, start))) return;
        extra.requestSeq = seq;
      } else {
        const workingKey = JSON.stringify([type, workingObject]);
        seen.add(workingKey);
        if (previous.some(watch => watch.id === workingKey)) return;
      }
      let startedAt = start ? Date.parse(start.at) : extra.receipt?.at;
      if (startedAt == null) for (const entry of history.read({ key: address, to: row.cursor })) {
        if (entry.key.openId === row.openId && entry.source === 'oar-record' && entry.body.seq === seq &&
          entry.body.sessionId === (extra.sessionId ?? row.nativeId)) { startedAt = Date.parse(entry.at); break; }
      }
      startedAt = Number.isFinite(startedAt) ? startedAt : Date.now();
      const object = type === 'blocked' ? requestObject(address, extra, startedAt) : workingObject;
      if (start && starts.some(entry => entry.cursor < start.cursor && entry.at === start.at && startsRequest(entry, extra))) object.push(seq);
      const key = JSON.stringify([type, object]);
      store.monitor.save({ id: key, type, object, address, defaultOwner: address, stage,
        subject: `${address.nativeId} · ${stage}`, stageStartedAt: startedAt, dueAt: startedAt + delay, ...extra });
    }

    const turn = row.currentTurn;
    const record = turn?.inputId && delivery.query({ to: address }).find(record =>
      record.attempts.some(attempt => attempt.inputId === turn.inputId && attempt.baseline.openId === row.openId));
    const notification = record && record.id.startsWith(reminderPrefix);
    if (!notification && !ended) for (const request of row.pendingRequests) {
      if (request.kind === 'approval' || request.kind === 'question') watch('blocked', request.requestId,
        request.seq, request.kind === 'approval' ? '权限审批' : '问题待答', blockTimes[request.kind],
        { requestId: request.requestId, sessionId: request.sessionId });
    }
    if (turn && !notification && (!record || record.started)) {
      watch('monitor-working', record?.id ?? turn.requestId ?? turn.inputId ?? addressOf(row),
        turn.sinceSeq, '工作超时', workingMs, { receipt: record?.started, deliveryId: record?.id, escalateTo, escalateMs });
    }
    for (const old of previous) if (old.type !== 'blocked' && !seen.has(old.id)) store.monitor.remove(old.id);
  }

  function reconcile(now, open, finish) {
    let next = Infinity;
    const watches = store.monitor.all();
    const paused = (fields, watch) => {
      const binding = coverage(fields.address);
      const reason = coveragePause(binding, fields.pausedReason ?? '会话未挂接');
      if (reason || !binding.current) return reason;
      if (fields.type === 'blocked' && (!watch || !binding.requests?.some(start => sameInstance(watch, start)))) {
        return gapReason(binding.current) ?? '等待当前请求证据';
      }
      if (watch?.type === 'monitor-working' && binding.current.status === 'blocked') return '等待审批或答复';
    };
    for (const todo of store.todos('open')) {
      if (todo.type !== 'blocked' && !monitorTypes.includes(todo.type)) continue;
      const watch = watches.find(watch => watch.id === todo.watchId);
      const pausedReason = paused(todo, watch);
      if (!watch && !pausedReason) finish(todo, '原阻塞或工作回合已结束');
      else if (pausedReason !== todo.pausedReason) store.save({ ...todo, pausedReason });
    }
    for (const { id, ...watch } of watches) {
      if (paused(watch, watch)) continue;
      if (watch.dueAt > now) next = Math.min(next, watch.dueAt);
      else openEpisode(store, { ...watch, watchId: id }, open);
    }
    return next;
  }

  function deliveryStarted(key) {
    const binding = coverage(key);
    if (binding?.current && !binding.reason) project(binding.current, binding);
  }

  return { observe, bind, coverage, reconcile, deliveryStarted };
}
