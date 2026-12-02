import { confirmedAttempt } from '../agent-delivery/index.mjs';

const blockedKinds = new Set(['permission', 'question', 'auth']);
const ready = row => row?.state === 'idle' || row?.state === 'done';
const sameSession = (a, b) => ['source', 'cli', 'sessionId', 'streamId']
  .every(field => a[field] == null || b[field] == null || a[field] === b[field]);
const time = (value, fallback) => Number.isSafeInteger(value) && value >= 0 ? value : fallback;
export const reminderPrefix = 'agent-reminders:';
const reminder = id => String(id).startsWith(reminderPrefix);

export function createSources({ store, delivery, blockedMs, resultMs, queueCheckMs, isResultDelivery,
  quotaFor, quotaQueue, quotaQueueMs, reportsStalls }) {
  const live = new Map();
  const removed = new Set();
  const queue = address => delivery.query({ target: address, status: 'queued' })
    .filter(record => !reminder(record.id));

  function observe({ type, row, source, address }) {
    if (type === 'status') {
      const previous = live.get(row.address);
      const sameBlock = previous?.state === 'blocked' && row.state === 'blocked' &&
        sameSession(previous, row) && previous.kind === row.kind && previous.requestId === row.requestId;
      live.set(row.address, {
        ...row, blockedSince: sameBlock ? previous.blockedSince : time(row.since, Date.now()),
      });
      removed.delete(row.address);
    }
    if (type === 'removed') {
      live.delete(address);
      removed.add(address);
    }
    if (type === 'disconnected' || type === 'source-error') {
      for (const [key, item] of live) if (item.source === source) live.delete(key);
    }
  }

  function ingest(event, open) {
    const { type, record, target, eventId } = event;
    if (!['abandoned', 'long-queue', 'delivered', 'reply'].includes(type) ||
      reportsStalls && type === 'long-queue' || reminder(record?.id)) return;
    const address = target ?? record?.target;
    const at = time(event.at, Date.now());
    const key = eventId ?? [type, record?.id, address, event.workingSince];
    if (!store.mark(JSON.stringify(['delivery', key]))) return;

    if (type === 'abandoned' && record) {
      open({
        type: 'abandoned', object: record.id, address, sender: record.sender, target: address,
        defaultOwner: record.sender, stage: '投递放弃', subject: `投递给 ${address} 已放弃`,
        stageStartedAt: time(record.abandonedAt, at), dueAt: time(record.abandonedAt, at),
      });
    }
    if (type === 'long-queue') {
      const pending = queue(address);
      if (!pending.length) return;
      open({
        type: 'long-queue', object: address, address, target: address, sender: pending[0].sender,
        defaultOwner: pending[0].sender, stage: '等待队列处理', subject: `${address} 消息长时间排队`,
        stageStartedAt: time(event.workingSince, at), dueAt: at, count: event.count ?? pending.length,
      });
    }
    if (type === 'delivered' && record) {
      if (isResultDelivery(record) || delivery.query({ target: record.sender, status: 'delivered' })
        .some(candidate => matchesResult(candidate, record))) watchResult(record, at);
    }
    if (type === 'reply' && record?.reply?.text) {
      // reply 只证明结果产出，反向消息须有自己的送达记录。
      for (const candidate of delivery.query({ target: record.sender, status: 'delivered' })) {
        if (!reminder(candidate.id) && matchesResult(record, candidate)) watchResult(candidate, at);
      }
    }
  }

  function matchesResult(original, candidate) {
    const completedAt = confirmedAttempt(original)?.completion?.observedAt ?? original.deliveredAt ?? original.queuedAt;
    return !reminder(original.id) && original.id !== candidate.id && original.sender === candidate.target &&
      original.target === candidate.sender && original.reply?.text === candidate.text &&
      candidate.queuedAt >= completedAt;
  }

  function watchResult(record, at) {
    const attempt = confirmedAttempt(record);
    const before = attempt?.baseline ?? record.proof?.before;
    if (!before || attempt?.steering || record.steer || !Number.isSafeInteger(before.turn)) return;
    if (!store.mark(JSON.stringify(['result', record.id]))) return;
    const advance = attempt?.advance ?? record.proof?.after ?? record.proof?.state;
    const expectedTurn = Math.max(before.turn + 1, advance?.turn ?? 0, attempt?.completion?.turn ?? 0);
    store.watches.save({
      id: record.id, sender: record.sender, target: record.target, session: advance ?? before, expectedTurn,
      sentAt: time(attempt?.sentAt, time(record.deliveredAt, at)), deliveredAt: time(record.deliveredAt, at),
      idleSince: ready(attempt?.completion) ?
        Math.max(time(record.deliveredAt, at), time(attempt.completion.since, at)) : null,
    });
  }

  function reconcile(now, open, finish) {
    let next = Infinity;
    const quotaQueues = Map.groupBy(quotaQueue?.() ?? [], message => message.target);
    for (const todo of store.todos('open')) {
      const row = live.get(todo.address);
      if (todo.type === 'blocked' && (
        removed.has(todo.address) || row?.closed || row?.state != null &&
        (row.state !== 'blocked' || row.kind !== todo.kind || row.blockedSince !== todo.stageStartedAt ||
          row.requestId !== todo.requestId)
      )) finish(todo, '原阻塞已解除');
      if (todo.type === 'long-queue') {
        if (removed.has(todo.address) || row?.closed) finish(todo, '排队目标已关闭');
        else if (!quotaQueues.has(todo.address) && (reportsStalls || !queue(todo.address).length)) {
          finish(todo, reportsStalls ? '普通队列按投递滞留规则提醒' : '原消息队列已清');
        }
        else next = Math.min(next, now + queueCheckMs);
      }
      if (todo.type === 'abandoned' && delivery.query({ id: todo.object })[0]?.status === 'delivered') {
        finish(todo, '原投递已送达');
      }
    }

    for (const [address, pending] of quotaQueues) {
      const first = pending.reduce((oldest, message) => message.queuedAt < oldest.queuedAt ? message : oldest);
      const dueAt = first.queuedAt + quotaQueueMs;
      const key = JSON.stringify(['long-queue', address]);
      if (store.find(key)) continue;
      if (dueAt > now) next = Math.min(next, dueAt);
      else if (store.mark(JSON.stringify(['quota-queue', first.pauseId, first.id]))) {
        open({ type: 'long-queue', object: address, address, target: address, sender: first.sender,
          defaultOwner: first.sender, subject: `${address} 消息长时间排队`, stage: '等待队列处理',
          stageStartedAt: first.queuedAt, dueAt, count: pending.length });
      }
    }

    for (const row of live.values()) {
      if (row.closed || row.state !== 'blocked' || !blockedKinds.has(row.kind)) continue;
      const dueAt = row.blockedSince + blockedMs[row.kind];
      if (dueAt > now) {
        next = Math.min(next, dueAt);
        continue;
      }
      if (!store.mark(JSON.stringify(['blocked', row.address, row.kind, row.blockedSince, row.requestId]))) continue;
      const reason = { permission: '权限审批', question: '问题待答', auth: '鉴权' }[row.kind];
      open({
        type: 'blocked', object: [row.address, row.kind], kind: row.kind, requestId: row.requestId, address: row.address,
        defaultOwner: row.address, stage: reason, subject: `${row.address} 阻塞：${reason}`,
        stageStartedAt: row.blockedSince, dueAt,
      });
    }

    for (const watch of store.watches.all()) {
      const row = live.get(watch.target);
      const quotaBlocked = row?.kind === 'quota' && ['error', 'blocked'].includes(row.state) && quotaFor?.(watch.target);
      const ended = removed.has(watch.target) || row?.closed || row && (
        !sameSession(watch.session, row) || row.turn > watch.expectedTurn ||
        watch.idleSince != null && row.state != null && !ready(row) && !quotaBlocked && row.observedAt >= watch.idleSince
      );
      const key = JSON.stringify(['reply-waiting', watch.id]);
      if (ended) {
        const todo = store.find(key);
        if (todo) finish(todo, '接收方已恢复活动或会话已结束');
        store.watches.remove(watch.id);
        continue;
      }
      if ((!ready(row) && !quotaBlocked) || row.turn !== watch.expectedTurn || row.observedAt < watch.sentAt) continue;
      if (watch.idleSince == null) {
        watch.idleSince = Math.max(watch.deliveredAt, time(row.since, now));
        store.watches.save(watch);
      }
      const dueAt = watch.idleSince + resultMs;
      if (dueAt > now) next = Math.min(next, dueAt);
      else if (store.mark(JSON.stringify(['result-overdue', watch.id]))) {
        open({
          type: 'reply-waiting', object: watch.id, address: watch.target, target: watch.target,
          sender: watch.sender, defaultOwner: watch.target, stage: '等待处理结果',
          subject: `${watch.target} 尚未处理收到的结果`, stageStartedAt: watch.idleSince, dueAt,
        });
      }
    }
    return next;
  }

  return { observe, ingest, reconcile };
}
