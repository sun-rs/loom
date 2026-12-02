import { randomBytes, randomUUID } from 'node:crypto';
import { createSources, reminderPrefix } from './sources.mjs';
import { openStore, readTodos } from './store.mjs';
import { createDeliveryMonitor, monitorTypes } from './monitor.mjs';

const minute = 60_000;
const quotaTypes = new Set(['long-queue', 'reply-waiting']);
const addressPattern = /^(?:oar:[^\s]+|(?:[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9_-]+)$/;
const automaticTypes = new Set(['abandoned', 'long-queue', 'blocked', 'reply-waiting', ...monitorTypes]);
const validText = value => typeof value === 'string' && value.trim() && !value.includes('\0');
const validAddress = value => validText(value) && addressPattern.test(value);
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const positiveTime = value => validTime(value) && value > 0;
const isQuota = todo => todo.quota || todo.type === 'account-low-water';
const defaultError = error => process.emitWarning(error instanceof Error ? error : String(error));

function excerpt(text, limit) {
  const chars = Array.from(text.trim().replace(/\s+/g, ' '));
  return chars.length <= limit ? chars.join('') : `${chars.slice(0, limit - 1).join('')}…`;
}

function reminderText(items) {
  const visible = items.filter(({ todo }, index) => index < 3 || todo.quota);
  const lines = visible.map(({ todo, escalate }) =>
    `${todo.id} ${escalate ? `升级 ${excerpt(todo.owner, 20)} ` : ''}` +
    (todo.quota ? quotaSubject(todo) : excerpt(todo.subject, 36)));
  if (visible.length < items.length) lines.push(`另有 ${items.length - visible.length} 条，详见待办表。`);
  return [`待办到期（${items.length} 条）`, ...lines].join('\n');
}

function quotaSubject({ type, subject, quota }) {
  if (!quota) return subject;
  const pause = type === 'account-low-water' ? '' : ' · 目标账号额度耗尽或已暂停派活';
  const reset = quota.resetsAt == null ? '' : ` · 重置时间 ${new Date(quota.resetsAt).toISOString()}`;
  return subject + pause + reset;
}

function detail(todo) {
  if (!todo) return null;
  const { key, ...fields } = todo;
  return { ...fields, subject: quotaSubject(todo), ...(todo.quota && { resetsAt: todo.quota.resetsAt }) };
}

export const readAgentReminders = directory => readTodos(directory)?.map(detail);

function pagination({ limit = 8, offset = 0 } = {}) {
  if (!validTime(limit) || limit > 100 || !validTime(offset)) throw new TypeError('无效的分页参数');
  return { limit, offset };
}

export function createAgentReminders({
  directory, state, delivery, sender = 'loom', onEvent, onError = defaultError,
  blockedMs = {}, resultMs = 15 * minute, queueCheckMs = 1_000, sendRetryMs = 1_000,
  repeatMs = [10 * minute, 30 * minute, 90 * minute], escalateAfterMs = repeatMs?.at?.(-1) ?? 60 * minute,
  maxReminders, quotaMaxReminders = 2, quotaFor, quotaQueue, quotaQueueMs = 10 * minute,
  escalation = {}, ownerFor, monitor,
  isResultDelivery = record => record.id.startsWith('result:'),
} = {}) {
  const monitorSettings = monitor && { shortMs: 8_000, replyWaitMs: 2_000, queueCheckMs,
    workingMs: 20 * minute, escalateMs: 10 * minute, queuedErrorMs: 2 * minute, errorMs: 10 * minute, ...monitor };
  const blockTimes = { permission: 5 * minute, question: 5 * minute, auth: 5 * minute, ...blockedMs };
  const limits = typeof maxReminders === 'number' ? { default: maxReminders } : maxReminders ?? {};
  if (!validText(directory) || typeof state?.subscribe !== 'function' || typeof delivery?.send !== 'function' ||
    typeof delivery?.query !== 'function' || !validText(sender) || !Array.isArray(repeatMs) ||
    ![...Object.values(blockTimes), resultMs, queueCheckMs, sendRetryMs, ...repeatMs].every(positiveTime) ||
    ![quotaMaxReminders, quotaQueueMs].every(positiveTime) || typeof limits !== 'object' || Array.isArray(limits) ||
    !Object.values(limits).every(positiveTime) ||
    !validTime(escalateAfterMs) || !escalation || typeof escalation !== 'object' ||
    !Object.entries(escalation).every(([from, to]) => validAddress(from) && validAddress(to) && from !== to) ||
    monitorSettings && (typeof monitorSettings.roles !== 'function' ||
      !['shortMs', 'replyWaitMs', 'workingMs', 'escalateMs', 'queuedErrorMs', 'errorMs', 'queueCheckMs']
        .every(key => positiveTime(monitorSettings[key]))) ||
    [onError, isResultDelivery].some(value => typeof value !== 'function') ||
    [onEvent, ownerFor, quotaFor, quotaQueue].some(value => value != null && typeof value !== 'function')) {
    throw new TypeError('无效的提醒配置');
  }
  const delays = [...repeatMs];
  const typeLimits = new Map(Object.entries(limits));
  const supervisors = new Map(Object.entries(escalation));
  const store = openStore(directory);
  const sources = createSources({ store, delivery, blockedMs: blockTimes, resultMs, queueCheckMs,
    isResultDelivery, quotaFor, quotaQueue, quotaQueueMs, reportsStalls: Boolean(monitorSettings?.stalls) });
  const workMonitor = monitorSettings && createDeliveryMonitor(store, delivery, monitorSettings);
  let unsubscribe;
  let closed = false;
  let scheduled = false;
  let timer;

  function assertOpen() {
    if (closed) throw new Error('提醒实例已关闭');
  }

  function report(error) {
    try { onError(error); } catch (callbackError) { defaultError(callbackError); }
  }

  function mutate(action) {
    const events = [];
    const result = store.transaction(() => action(events));
    if (onEvent) for (const event of events) {
      void Promise.resolve().then(() => onEvent(event)).catch(report);
    }
    return result;
  }

  function schedule() {
    if (closed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!closed) pump();
    });
  }

  function open(fields) {
    const now = Date.now();
    const { count = 1, ...record } = fields;
    const existing = store.find(record.key);
    const todo = existing ?? {
      ...record, id: randomBytes(8).toString('hex'), status: 'open', createdAt: now,
      count: 0, reminders: 0, nextReminderAt: record.dueAt,
    };
    todo.count += count;
    store.save(todo);
    return detail(todo);
  }

  function openAutomatic({ defaultOwner, ...fields }) {
    const owner = monitorTypes.includes(fields.type) ? defaultOwner : ownerFor?.({ ...fields, defaultOwner }) ?? defaultOwner;
    if (!validAddress(owner)) throw new TypeError('自动待办负责人须为角色地址');
    return open({ ...fields, owner, key: JSON.stringify([fields.type, fields.object]) });
  }

  function limit(todo) {
    const planned = todo.oneShot ? 1 : todo.escalateMs != null ? 1 + Number(Boolean(todo.escalateTo)) :
      1 + delays.length + Number(!isQuota(todo) && supervisors.has(todo.owner));
    return Math.min(planned, typeLimits.get(todo.type) ?? typeLimits.get('default') ?? Infinity,
      isQuota(todo) ? quotaMaxReminders : Infinity);
  }

  function silence(todo, at, events) {
    if (todo.silencedAt != null ||
        todo.reminders + Number(todo.escalatedAt != null) < limit(todo)) return;
    todo.silencedAt = at;
    todo.silenceReason = 'max-reminders';
    todo.nextReminderAt = null;
    store.save(todo);
    events.push({ type: 'silenced', id: todo.id, owner: todo.owner, at, reason: todo.silenceReason });
  }

  function nextAfterReminder(todo) {
    const delay = todo.oneShot ? undefined : todo.escalateMs != null ?
      (todo.escalateTo ? todo.escalateMs : undefined) : delays[todo.reminders - 1] ??
        (!isQuota(todo) && supervisors.has(todo.owner) ? escalateAfterMs : undefined);
    return delay == null ? null : Math.max(todo.lastRemindedAt + delay, todo.quota?.resetsAt ?? 0);
  }

  function setQuota(todo, quota) {
    if (todo.quota && todo.quota.resetsAt === quota.resetsAt && todo.quota.owner === quota.owner) return false;
    todo.quota = quota;
    if (todo.lastRemindedAt != null && todo.silencedAt == null) todo.nextReminderAt = nextAfterReminder(todo);
    return true;
  }

  function finish(todo, reason, events) {
    if (!todo || todo.status === 'done') return detail(todo);
    todo.status = 'done';
    todo.closedAt = Date.now();
    todo.reason = reason;
    todo.nextReminderAt = null;
    store.save(todo);
    events.push({ type: 'closed', at: todo.closedAt, id: todo.id, owner: todo.owner, reason });
    return detail(todo);
  }

  function reconcile(events) {
    return sources.reconcile(Date.now(), openAutomatic, (todo, reason) => finish(todo, reason, events));
  }

  function onDeliveryEvent(event) {
    assertOpen();
    mutate(events => {
      sources.ingest(event, openAutomatic);
      if (event.type === 'held-queue') workMonitor?.heldQueue(event, openAutomatic);
      if (event.type === 'delivered' && event.record && !event.record.id.startsWith(reminderPrefix)) {
        workMonitor?.delivered(event.record, event.at);
      }
      reconcile(events);
    });
    schedule();
  }

  function add({ owner, subject, type = 'scheduled', stage = '等待期限',
    dueAt, delayMs, stageStartedAt = Date.now(), dedupeKey } = {}) {
    assertOpen();
    if (!validAddress(owner) || ![subject, type, stage].every(validText) || automaticTypes.has(type) ||
      !validTime(stageStartedAt) || (dueAt == null) === (delayMs == null) ||
      delayMs != null && !validTime(delayMs) || dedupeKey != null && !validText(dedupeKey)) {
      throw new TypeError('无效的待办');
    }
    const deadline = dueAt ?? Date.now() + delayMs;
    if (!validTime(deadline) || deadline < stageStartedAt && delayMs != null) throw new TypeError('无效的待办期限');
    const todo = open({
      owner, subject: subject.trim(), type, stage, stageStartedAt, dueAt: deadline,
      key: JSON.stringify(['explicit', owner, type, dedupeKey ?? subject.trim()]),
    });
    schedule();
    return todo;
  }

  function done(id, reason) {
    assertOpen();
    if (!validText(id) || !validText(reason)) throw new TypeError('结案需提供 ID 和理由');
    const todo = mutate(events => finish(store.get(id), reason.trim(), events));
    schedule();
    return todo;
  }

  function updateQuota(id, { subject, resetsAt = null }) {
    assertOpen();
    if (!validText(subject) || resetsAt != null && !validTime(resetsAt)) throw new TypeError('无效的额度提醒');
    const todo = store.get(id);
    if (todo?.status !== 'open' || todo.type !== 'account-low-water') return;
    const quotaChanged = setQuota(todo, { resetsAt });
    if (quotaChanged || todo.subject !== subject) {
      todo.subject = subject;
      store.save(todo);
      schedule();
      return detail(todo);
    }
  }

  function list(options) {
    assertOpen();
    const { limit, offset } = pagination(options);
    const todos = store.todos('open');
    todos.sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
    const now = Date.now();
    const overdue = todos.filter(todo => todo.dueAt <= now).length;
    return {
      count: todos.length, overdue,
      items: todos.slice(offset, offset + limit).map(todo => {
        const { id, owner, type, dueAt, count, silencedAt, silenceReason, quota } = todo;
        return { id, owner, subject: excerpt(quotaSubject(todo), 48), type, dueAt, count,
          ...(quota && { resetsAt: quota.resetsAt }), ...(silencedAt != null && { silencedAt, silenceReason }) };
      }),
    };
  }

  function show(id) {
    assertOpen();
    if (!validText(id)) throw new TypeError('查询需提供待办 ID');
    return detail(store.get(id));
  }

  function history(options) {
    assertOpen();
    const { limit, offset } = pagination(options);
    const todos = store.todos('done').reverse();
    todos.sort((a, b) => b.closedAt - a.closedAt);
    return { count: todos.length, items: todos.slice(offset, offset + limit).map(detail) };
  }

  function targetFor(todo, escalate) {
    return escalate ? todo.escalateTo ?? supervisors.get(todo.owner) : todo.quota?.owner ?? todo.owner;
  }

  function submit(batch, now) {
    const openItems = batch.items.map(item => ({ ...item, todo: store.get(item.id) }))
      .filter(item => item.todo?.status === 'open');
    let items;
    try {
      // 先对账，覆盖入队成功、提醒数据库尚未提交时的重启。
      if (delivery.query({ id: batch.id }).length) items = openItems;
      else {
        items = openItems.filter(({ todo, escalate }) => todo.nextReminderAt != null &&
          todo.nextReminderAt <= now && targetFor(todo, escalate) === batch.target);
        if (items.length) {
          if (items.length !== batch.items.length) {
            batch.items = items.map(({ id, escalate }) => ({ id, escalate }));
            store.outbox.save(batch);
          }
          delivery.send({ id: batch.id, sender: batch.sender, target: batch.target, text: reminderText(items) });
        }
      }
    } catch (error) {
      batch.retryAt = now + sendRetryMs;
      store.outbox.save(batch);
      report(error);
      return batch.retryAt;
    }
    mutate(events => {
      for (const { todo, escalate } of items) {
        const at = Date.now();
        if (escalate) {
          todo.escalatedAt = at;
          todo.escalatedTo = batch.target;
          todo.nextReminderAt = null;
        } else {
          todo.lastRemindedAt = at;
          todo.reminders += 1;
          todo.nextReminderAt = todo.silencedAt == null ? nextAfterReminder(todo) : null;
        }
        store.save(todo);
        events.push({ type: escalate ? 'escalated' : 'reminded', id: todo.id, owner: todo.owner,
          at, target: batch.target, deliveryId: batch.id });
        silence(todo, at, events);
      }
      store.outbox.remove(batch.id);
    });
    return openItems.reduce((next, { todo }) => Math.min(next, todo.nextReminderAt ?? Infinity), Infinity);
  }

  function dispatch(now) {
    let next = Infinity;
    mutate(events => {
      for (const todo of store.todos('open')) {
        if (quotaFor && quotaTypes.has(todo.type)) {
          const quota = quotaFor(todo.target, todo.owner);
          if (quota === null && todo.quota) {
            finish(todo, '目标账号额度已恢复', events);
            continue;
          }
          if (quota && setQuota(todo, { resetsAt: quota.resetsAt ?? null, owner: quota.owner })) store.save(todo);
        }
        silence(todo, now, events);
      }
    });
    const reserved = new Set();
    for (const batch of store.outbox.all()) {
      for (const { id } of batch.items) reserved.add(id);
      next = Math.min(next, batch.retryAt > now ? batch.retryAt : submit(batch, now));
    }
    const groups = mutate(events => {
      const byTarget = new Map();
      for (const todo of store.todos('open')) {
        if (reserved.has(todo.id) || todo.nextReminderAt == null) continue;
        if (todo.nextReminderAt > now) {
          next = Math.min(next, todo.nextReminderAt);
          continue;
        }
        if (todo.reachedDueAt == null) {
          todo.reachedDueAt = now;
          store.save(todo);
          events.push({ type: 'due', id: todo.id, owner: todo.owner, at: now });
        }
        const escalate = todo.escalateMs == null ? todo.reminders > delays.length : todo.reminders > 0;
        const target = targetFor(todo, escalate);
        if (!target) {
          todo.nextReminderAt = null;
          store.save(todo);
          continue;
        }
        if (!byTarget.has(target)) byTarget.set(target, {
          id: reminderPrefix + randomUUID(), target, sender, items: [], retryAt: now,
        });
        byTarget.get(target).items.push({ id: todo.id, escalate });
      }
      for (const batch of byTarget.values()) store.outbox.save(batch);
      return byTarget;
    });
    for (const batch of groups.values()) next = Math.min(next, submit(batch, now));
    return next;
  }

  function pump() {
    clearTimeout(timer);
    let next;
    try {
      const at = Date.now();
      const monitored = workMonitor ? mutate(events => workMonitor.reconcile(at, openAutomatic,
        (todo, reason) => finish(todo, reason, events))) : Infinity;
      next = Math.min(mutate(reconcile), monitored, dispatch(at));
    } catch (error) {
      report(error);
      next = Date.now() + sendRetryMs;
    }
    if (!closed && Number.isFinite(next)) {
      timer = setTimeout(schedule, Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    }
  }

  try {
    unsubscribe = state.subscribe(event => {
      if (closed || event.type === 'snapshot') return;
      sources.observe(event);
      workMonitor?.observe(event);
      // 在下一条状态覆盖本条之前，记下结果接收方的活动。
      try { mutate(reconcile); } catch (error) { report(error); }
      schedule();
    });
  } catch (error) {
    store.close();
    throw error;
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    try { unsubscribe(); } finally { store.close(); }
  }

  schedule();
  return { add, done, list, show, history, onDeliveryEvent, updateQuota, refreshQuota: schedule, close };
}
