import { addressOf, openEpisode, reminderPrefix } from './sources.mjs';

export const monitorTypes = ['monitor-working'];
const unavailable = new Set(['unknown', 'disconnected', 'unavailable', 'error']);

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

  function observe(row) {
    const binding = coverage(row);
    const gapReason = row.gap && `历史缺口 · ${row.gap.reason}`;
    if (!binding?.attached) {
      if (gapReason) live.set(addressOf(row), { attached: false, reason: gapReason });
      return;
    }
    if (row.openId !== binding.openId || row.cursor <= binding.cursor) return;
    const gap = row.gap && JSON.stringify([row.gap.from, row.gap.to, row.gap.reason]);
    const newGap = gap && gap !== binding.gap;
    binding.gap = gap;
    binding.cursor = row.cursor;
    // State can rebuild a projection at a gap. Wait for a subsequent raw record from this open.
    if (newGap) { binding.reason = gapReason; return; }
    if (unavailable.has(row.status)) { binding.reason = row.status; return; }
    if (binding.reason && history.read({ key: row, from: row.cursor, to: row.cursor }).next().value?.source !== 'oar-record') return;
    binding.reason = undefined;
    binding.current = row;
    project(row, binding);
  }

  function project(row, binding) {
    const previous = store.monitor.all().filter(watch => addressOf(watch.address) === addressOf(row));
    const seen = new Set();
    const address = { runtime: row.runtime, nativeId: row.nativeId };
    function watch(type, id, seq, stage, delay, extra = {}) {
      const object = [id, addressOf(address), row.openId, seq];
      const key = JSON.stringify([type, object]);
      seen.add(key);
      if (previous.some(watch => watch.id === key)) return;
      let startedAt = extra.receipt?.at;
      if (startedAt == null) for (const entry of history.read({ key: address, to: row.cursor })) {
        if (entry.key.openId === row.openId && entry.source === 'oar-record' && entry.body.seq === seq &&
          entry.body.sessionId === (extra.sessionId ?? row.nativeId)) { startedAt = Date.parse(entry.at); break; }
      }
      startedAt = Number.isFinite(startedAt) ? startedAt : Date.now();
      store.monitor.save({ id: key, type, object, address, defaultOwner: address, stage,
        subject: `${address.nativeId} · ${stage}`, stageStartedAt: startedAt, dueAt: startedAt + delay, ...extra });
    }

    const turn = row.currentTurn;
    const record = turn?.inputId && delivery.query({ to: address }).find(record =>
      record.attempts.some(attempt => attempt.inputId === turn.inputId && attempt.baseline.openId === row.openId));
    const notification = record && record.id.startsWith(reminderPrefix);
    if (!notification && row.status !== 'exited' && row.status !== 'released') for (const request of row.pendingRequests) {
      if (request.kind === 'approval' || request.kind === 'question') watch('blocked', request.requestId,
        request.seq, request.kind === 'approval' ? '权限审批' : '问题待答', blockTimes[request.kind],
        { requestId: request.requestId, sessionId: request.sessionId });
    }
    if (turn && !notification && (!record || record.started)) {
      watch('monitor-working', record?.id ?? turn.requestId ?? turn.inputId ?? addressOf(row),
        turn.sinceSeq, '工作超时', workingMs, { receipt: record?.started, deliveryId: record?.id, escalateTo, escalateMs });
    }
    binding.blocked = row.status === 'blocked';
    for (const old of previous) if (!seen.has(old.id)) store.monitor.remove(old.id);
  }

  function reconcile(now, open, finish) {
    let next = Infinity;
    const watches = store.monitor.all();
    const paused = fields => {
      const row = coverage(fields.address);
      return row?.reason ?? (!row?.attached ? fields.pausedReason ?? '会话未挂接' : undefined);
    };
    for (const todo of store.todos('open')) {
      if (todo.type !== 'blocked' && !monitorTypes.includes(todo.type)) continue;
      const watch = watches.find(watch => watch.id === todo.watchId);
      const pausedReason = paused(todo) ?? (watch && workingBlocked(watch) ? '等待审批或答复' : undefined);
      if (!pausedReason && !watch) finish(todo, '原阻塞或工作回合已结束');
      else if (pausedReason !== todo.pausedReason) store.save({ ...todo, pausedReason });
    }
    for (const { id, ...watch } of watches) {
      if (paused(watch) || workingBlocked(watch)) continue;
      if (watch.dueAt > now) next = Math.min(next, watch.dueAt);
      else openEpisode(store, { ...watch, watchId: id }, open);
    }
    return next;
  }

  const workingBlocked = watch => watch.type === 'monitor-working' && coverage(watch.address)?.blocked;

  function deliveryStarted(key) {
    const binding = coverage(key);
    if (binding?.current && !binding.reason) project(binding.current, binding);
  }

  return { observe, bind, coverage, reconcile, deliveryStarted };
}
