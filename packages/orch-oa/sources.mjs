export const reminderPrefix = 'agent-reminders:';
const reminder = id => id.startsWith(reminderPrefix);
export const addressOf = ({ runtime, nativeId }) => JSON.stringify([runtime, nativeId]);
export const coveragePause = (binding, fallback) => binding?.reason ?? (!binding?.attached ? fallback : undefined);
const keyOf = ({ type, object }) => JSON.stringify([type, object]);
const deliveryTypes = new Set(['delivery-failed', 'long-queue', 'reply-waiting']);
const failed = record => record.status === 'failed' || record.status === 'stalled';
const settled = record => record.status === 'cancelled' || record.status === 'closed';
const delivered = record => record.observed || record.started || record.completion;

export function openEpisode(store, fields, open) {
  if (store.mark(keyOf(fields))) open(fields);
}

function episode(record, type, stage, stageStartedAt, delay, instance, cause) {
  return { type, object: [record.id, instance], deliveryId: record.id, address: record.to,
    defaultOwner: record.from, stage, subject: `${stage} · ${record.to.nativeId} · ${record.id}`,
    stageStartedAt, dueAt: stageStartedAt + delay, cause };
}

function failure(record, at) {
  const attempt = record.attempts.at(-1);
  return { ...episode(record, 'delivery-failed', '投递失败或滞留', record.stalledAt ?? at ?? attempt?.returnedAt ?? Date.now(),
    0, attempt?.inputId ?? record.queuedAt, record.reason), evidence: record.started ?? record.observed ??
    record.accepted ?? attempt?.baseline };
}

export function createSources({ store, delivery, resultMs, queueMs }) {
  function ingest({ record, at }, open) {
    if (failed(record)) openEpisode(store, failure(record, at), open);
  }

  function watchResult(record) {
    if (store.mark(JSON.stringify(['result', record.id]))) {
      const watch = { id: record.id, completion: record.completion };
      store.watches.save(watch);
      return watch;
    }
  }

  function reconcile(now, open, finish, coverage) {
    let next = Infinity;
    const records = delivery.query().filter(record => !reminder(record.id));
    const byId = new Map(records.map(record => [record.id, record]));
    const replies = Map.groupBy(records.filter(record => record.replyTo), record => record.replyTo);
    const current = new Map();
    const replyWatches = new Map(store.watches.all().map(watch => [watch.id, watch]));

    function pause(record, fields) {
      if (['history_gap', 'incarnation_replaced'].includes(record.reason)) return record.reason;
      const binding = coverage(record.to);
      const saved = fields.type === 'reply-waiting' ? replyWatches.get(record.id)?.pausedReason : undefined;
      if (saved && binding?.reason === '等待当前会话证据') return saved;
      return coveragePause(binding, saved ?? store.find(keyOf(fields))?.pausedReason);
    }

    for (const record of records) {
      if (settled(record)) continue;
      let fields;
      if (failed(record)) fields = failure(record);
      else if (!record.started && !record.completion) {
        fields = episode(record, 'long-queue', '等待回合开始', record.queuedAt, queueMs,
          record.queuedAt, coverage(record.to)?.attached ? undefined : '投递目标未挂接');
      }
      if (fields) current.set(keyOf(fields), fields);
      if (record.expectsReply && record.completion && record.completion.outcome?.kind !== 'handled' && !replyWatches.has(record.id)) {
        const watch = watchResult(record);
        if (watch) replyWatches.set(record.id, watch);
      }
    }

    for (const watch of replyWatches.values()) {
      const record = byId.get(watch.id);
      const { at, inputId, openId } = watch.completion;
      const fields = record && episode(record, 'reply-waiting', '等待显式回复', at, resultMs, [openId, inputId]);
      const pausedReason = fields && pause(record, fields);
      if (!record || settled(record) || (!pausedReason && replies.get(watch.id)?.some(reply =>
        delivered(reply) && addressOf(reply.from) === addressOf(record.to) &&
        addressOf(reply.to) === addressOf(record.from)))) {
        store.watches.remove(watch.id);
        continue;
      }
      if (watch.pausedReason !== pausedReason) store.watches.save({ ...watch, pausedReason });
      current.set(keyOf(fields), fields);
      // An input observation can be saved without emitting an event.
      if (replies.get(watch.id)?.some(reply => !delivered(reply) &&
        ['input_accepted', 'verifying', 'stalled'].includes(reply.status))) next = Math.min(next, now + 1_000);
    }

    const paused = fields => {
      const record = byId.get(fields.deliveryId);
      if (!record || settled(record) || fields.type === 'delivery-failed' && failed(record)) return;
      const reason = pause(record, fields);
      if (fields.type !== 'long-queue' || record.attempts.length || reason !== '会话未挂接') return reason;
    };

    for (const todo of store.todos('open')) {
      if (!deliveryTypes.has(todo.type)) continue;
      const pausedReason = paused(todo);
      const active = current.get(todo.key);
      if (!pausedReason && !active) finish(todo, '原投递已进入下一阶段或已处置');
      else if (pausedReason !== todo.pausedReason || active && active.cause !== todo.cause) {
        store.save({ ...todo, pausedReason, cause: active ? active.cause : todo.cause });
      }
    }
    for (const fields of current.values()) {
      if (paused(fields)) continue;
      if (fields.dueAt > now) next = Math.min(next, fields.dueAt);
      else openEpisode(store, fields, open);
    }
    return next;
  }

  return { ingest, reconcile };
}
