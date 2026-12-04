import { randomBytes, randomUUID } from 'node:crypto';
import { addressOf, createSources, reminderPrefix, sessionAddress, sourceTypes } from './sources.mjs';
import { openStore, readTodos } from './store.mjs';
import { createDeliveryMonitor, monitorTypes } from './monitor.mjs';
import { createIncidents } from './incidents.mjs';
import { createCards, reconcileCardSla } from './cards.mjs';

const minute = 60_000;
const automaticTypes = new Set(['blocked', 'card-review', 'card-forgotten', ...sourceTypes, ...monitorTypes]);
const validText = value => typeof value === 'string' && value.trim() && !value.includes('\0');
const validAddress = value => validText(value?.runtime) && validText(value?.nativeId);
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const positiveTime = value => validTime(value) && value > 0;
const defaultError = error => process.emitWarning(error instanceof Error ? error : String(error));

function excerpt(text, limit) {
  const chars = Array.from(text.trim().replace(/\s+/g, ' '));
  return chars.length <= limit ? chars.join('') : `${chars.slice(0, limit - 1).join('')}…`;
}

function reminderText(items) {
  const visible = items.slice(0, 3);
  const lines = visible.map(({ todo, escalate }) =>
    `${todo.id} ${escalate ? `升级 ${excerpt(todo.owner.nativeId, 20)} ` : ''}` +
    excerpt(todo.subject, 36));
  if (visible.length < items.length) lines.push(`另有 ${items.length - visible.length} 条，详见待办表。`);
  return [`待办到期（${items.length} 条）`, ...lines].join('\n');
}

function detail(todo) {
  if (!todo) return null;
  const { key, ...fields } = todo;
  return fields;
}

export const readCubeReminders = directory => readTodos(directory)?.map(detail);

function pagination({ limit = 8, offset = 0 } = {}) {
  if (!validTime(limit) || limit > 100 || !validTime(offset)) throw new TypeError('无效的分页参数');
  return { limit, offset };
}

export function createCubeReminders({
  directory, state, history: hist, core, sender, onEvent, onError = defaultError,
  blockedMs = {}, resultMs = 15 * minute, queueMs = 10 * minute, sendRetryMs = 1_000,
  repeatMs = [10 * minute, 30 * minute, 90 * minute], maxReminders,
  ownerFor, workingMs = 20 * minute, escalateMs = 10 * minute, escalateTo, incidents: incidentOptions, cards: cardOptions,
} = {}) {
  const { reviewMs = 60 * minute, forgottenMs = 24 * 60 * minute } = cardOptions || {};
  const blockTimes = { approval: 5 * minute, question: 5 * minute, ...blockedMs };
  const limits = typeof maxReminders === 'number' ? { default: maxReminders } : maxReminders ?? {};
  if (!validText(directory) || typeof state?.subscribe !== 'function' || typeof state?.snapshot !== 'function' ||
    typeof state?.get !== 'function' || typeof state?.ready?.then !== 'function' ||
    typeof core?.events?.subscribe !== 'function' || typeof hist?.read !== 'function' ||
    !validAddress(sender) || !Array.isArray(repeatMs) ||
    ![...Object.values(blockTimes), resultMs, queueMs, workingMs, escalateMs, sendRetryMs, reviewMs, forgottenMs, ...repeatMs].every(positiveTime) ||
    typeof limits !== 'object' || Array.isArray(limits) || !Object.values(limits).every(positiveTime) ||
    (escalateTo != null && !validAddress(escalateTo)) || typeof onError !== 'function' ||
    [onEvent, ownerFor].some(value => value != null && typeof value !== 'function')) {
    throw new TypeError('无效的提醒配置');
  }
  sender = structuredClone(sender);
  escalateTo = structuredClone(escalateTo);
  if (incidentOptions) {
    const { escalation, finalNotifier, finalRecipient, ownerFor, healthAfter, notifyDeliveryAfter, confirmAfter } = incidentOptions;
    if (typeof escalation !== 'function' || (finalRecipient !== undefined && !validText(finalRecipient)) ||
        [finalNotifier, ownerFor].some(value => value != null && typeof value !== 'function') ||
        [healthAfter, notifyDeliveryAfter, confirmAfter].some(value => value !== undefined && !positiveTime(value))) {
      throw new TypeError('无效的事故配置');
    }
  }
  const delays = [...repeatMs];
  const typeLimits = new Map(Object.entries(limits));
  const cards = cardOptions ? createCards({ core, reviewMs, forgottenMs, assertOpen, schedule, validText, validAddress }) : undefined;
  const store = openStore(directory);
  const sources = createSources({ store, core, sender, cards, coverage: address => workMonitor.coverage(address),
    resultMs, queueMs, workingMs, escalateMs, escalateTo });
  const workMonitor = createDeliveryMonitor(store, sources.managesTurn, { history: hist, blockTimes, workingMs, escalateTo, escalateMs });
  const incidents = incidentOptions && createIncidents({ store, sources, history: hist, sendNotice, sender,
    options: incidentOptions, validAddress, report, schedule, sendRetryMs });
  let unsubscribe, unsubscribeEvents;
  let closed = false;
  let scheduled = false;
  let stateReady = false;
  let timer;

  function personalRun(handle) {
    const runId = `oa:${handle}`;
    if (!core.getRun(runId)) core.insertRunRow(runId, { objective: 'OA 通知', coordinatorHandle: handle });
    return runId;
  }

  function sendNotice({ id, from, to, text, type }) {
    if (core.getMessageById(id)) return;
    const runId = core.transaction(() => personalRun(addressOf(to)));
    core.insertMessage({ id, runId, from: addressOf(from), to: `run:${runId}`, subject: 'OA', body: text, type });
  }

  function recoverDispatchNotices() {
    core.transaction(() => {
      for (const mailbox of core.getUndeliveredUnreadMailboxHandles()) {
        if (!mailbox.startsWith('dispatch:')) continue;
        const dispatch = core.getDispatchContextById(mailbox.slice(9));
        if (!validAddress(sessionAddress(dispatch?.assignee_handle))) continue;
        const excludeIds = core.getOutstandingMailboxDelivery(dispatch.run_id, mailbox)?.messageIds;
        for (const mail of core.getUndeliveredUnreadMessages(mailbox, ['status'], { excludeIds })) {
          if (mail.subject !== 'OA' || !mail.id.startsWith(reminderPrefix)) continue;
          const runId = personalRun(dispatch.assignee_handle);
          core.db.prepare('UPDATE messages SET run_id = ?, to_handle = ? WHERE id = ?').run(runId, `run:${runId}`, mail.id);
        }
      }
    });
  }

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
    const owner = fields.type === 'blocked' || fields.type.endsWith('-working') ?
      ownerFor?.({ ...fields, defaultOwner }) ?? defaultOwner : defaultOwner;
    if (!validAddress(owner)) throw new TypeError('自动待办负责人须为 Cube 会话地址');
    return open({ ...fields, owner, key: JSON.stringify([fields.type, fields.object]) });
  }

  function limit(todo) {
    const planned = todo.escalateMs != null ? 1 + Number(Boolean(todo.escalateTo)) : 1 + delays.length;
    return Math.min(planned, typeLimits.get(todo.type) ?? typeLimits.get('default') ?? Infinity);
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
    const delay = todo.escalateMs != null ?
      (todo.escalateTo ? todo.escalateMs : undefined) : delays[todo.reminders - 1];
    return delay == null ? null : todo.lastRemindedAt + delay;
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
    const finishTodo = (todo, reason) => finish(todo, reason, events);
    const now = Date.now();
    return Math.min(sources.reconcile(now, openAutomatic, finishTodo),
      reconcileCardSla(store, cards, now, openAutomatic, finishTodo),
      workMonitor.reconcile(now, openAutomatic, finishTodo));
  }

  function consume() {
    const watermark = store.watermark();
    let sequence = watermark;
    for (let page; (page = core.events.read(sequence)).length; ) {
      for (const event of page) {
        if (store.mark(JSON.stringify(['orch-event', event.eventId]))) sources.ingest(event);
        sequence = event.sequence;
      }
    }
    if (sequence !== watermark) store.advance(sequence);
  }

  function add({ owner, subject, type = 'scheduled', stage = '等待期限',
    dueAt, delayMs, stageStartedAt = Date.now(), dedupeKey } = {}) {
    assertOpen();
    if (!(validAddress(owner) || validText(owner)) || ![subject, type, stage].every(validText) || automaticTypes.has(type) ||
      !validTime(stageStartedAt) || (dueAt == null) === (delayMs == null) ||
      delayMs != null && !validTime(delayMs) || dedupeKey != null && !validText(dedupeKey)) {
      throw new TypeError('无效的待办');
    }
    const deadline = dueAt ?? Date.now() + delayMs;
    if (!validTime(deadline) || deadline < stageStartedAt && delayMs != null) throw new TypeError('无效的待办期限');
    const todo = open({
      owner: structuredClone(owner), subject: subject.trim(), type, stage, stageStartedAt, dueAt: deadline,
      key: JSON.stringify([typeof owner === 'string' ? 'external' : 'explicit',
        typeof owner === 'string' ? owner : addressOf(owner), type, dedupeKey ?? subject.trim()]),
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

  function list(options = {}) {
    assertOpen();
    const { limit, offset } = pagination(options);
    const { owner, all, overdue: dueOnly, filter } = options;
    const owners = owner === undefined ? undefined : new Set(Array.isArray(owner) ? owner : [owner]);
    const now = Date.now();
    const todos = [...store.todos('open'), ...(all ? store.todos('done') : [])].filter(todo =>
      (!owners || owners.has(typeof todo.owner === 'string' ? todo.owner : addressOf(todo.owner))) &&
      (!dueOnly || todo.status === 'open' && todo.dueAt <= now) && (!filter || filter(detail(todo))));
    todos.sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
    const overdue = todos.filter(todo => todo.status === 'open' && todo.dueAt <= now).length;
    return {
      count: todos.length, overdue,
      items: todos.slice(offset, offset + limit).map(todo => {
        const { id, owner, type, dueAt, count, silencedAt, silenceReason, pausedReason, cause } = todo;
        return { id, owner, subject: excerpt(todo.subject, 48), type, dueAt, count,
          ...(pausedReason && { pausedReason }), ...(cause && { cause }), ...(silencedAt != null && { silencedAt, silenceReason }) };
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
    return escalate ? todo.escalateTo : typeof todo.owner === 'string' ? undefined : todo.owner;
  }

  function submit(batch, now) {
    const knownItems = batch.items.map(item => ({ ...item, todo: store.get(item.id) })).filter(item => item.todo);
    const openItems = knownItems.filter(item => item.todo.status === 'open');
    let items = [];
    try {
      // 先对账，覆盖入队成功、提醒数据库尚未提交时的重启。
      if (core.getMessageById(batch.id)) items = knownItems;
      else if (!incidents) {
        items = openItems.filter(({ todo, escalate }) => todo.nextReminderAt != null &&
          todo.nextReminderAt <= now && !todo.pausedReason &&
          addressOf(targetFor(todo, escalate) ?? {}) === addressOf(batch.target));
        if (items.length) {
          if (items.length !== batch.items.length) {
            batch.items = items.map(({ id, escalate }) => ({ id, escalate }));
            store.outbox.save(batch);
          }
          sendNotice({ id: batch.id, from: batch.sender, to: batch.target, text: reminderText(items) });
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
          todo.nextReminderAt = todo.status === 'open' && todo.silencedAt == null ? nextAfterReminder(todo) : null;
        }
        (todo.notificationIds ??= []).push(batch.id);
        store.save(todo);
        events.push({ type: escalate ? 'escalated' : 'reminded', id: todo.id, owner: todo.owner,
          at, target: batch.target, deliveryId: batch.id });
        if (todo.status === 'open') silence(todo, at, events);
      }
      store.outbox.remove(batch.id);
    });
    return openItems.reduce((next, { todo }) => Math.min(next, todo.pausedReason ? Infinity : todo.nextReminderAt ?? Infinity), Infinity);
  }

  function dispatch(now) {
    let next = Infinity;
    mutate(events => {
      for (const todo of store.todos('open')) silence(todo, now, events);
    });
    const reserved = new Set();
    for (const batch of store.outbox.all()) {
      if (batch.incidentId) {
        if (incidents) next = Math.min(next, batch.retryAt > now ? batch.retryAt : incidents.submit(batch, now));
        continue;
      }
      for (const { id } of batch.items) reserved.add(id);
      next = Math.min(next, batch.retryAt > now ? batch.retryAt : submit(batch, now));
    }
    const groups = mutate(events => {
      const byTarget = new Map();
      for (const todo of store.todos('open')) {
        if (reserved.has(todo.id) || todo.pausedReason || todo.nextReminderAt == null) continue;
        if (todo.nextReminderAt > now) {
          next = Math.min(next, todo.nextReminderAt);
          continue;
        }
        if (todo.reachedDueAt == null) {
          todo.reachedDueAt = now;
          store.save(todo);
          events.push({ type: 'due', id: todo.id, owner: todo.owner, at: now });
        }
        if (incidents) continue;
        const escalate = todo.escalateMs != null && todo.reminders > 0;
        const target = targetFor(todo, escalate);
        if (!target) {
          todo.nextReminderAt = null;
          store.save(todo);
          continue;
        }
        const address = addressOf(target);
        if (!byTarget.has(address)) byTarget.set(address, {
          id: reminderPrefix + randomUUID(), target, sender, items: [], retryAt: now,
        });
        byTarget.get(address).items.push({ id: todo.id, escalate });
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
      next = Math.min(mutate(events => {
        consume();
        return Math.min(reconcile(events), incidents ? incidents.reconcile(Date.now(), stateReady ? state.snapshot() : []) : Infinity);
      }), dispatch(Date.now()));
    } catch (error) {
      report(error);
      next = Date.now() + sendRetryMs;
    }
    if (!closed && Number.isFinite(next)) {
      timer = setTimeout(schedule, Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    }
  }

  function observe(current) {
    if (closed) return;
    try { mutate(events => workMonitor.observe(current, (todo, reason) => finish(todo, reason, events))); }
    catch (error) { report(error); }
    schedule();
  }

  try {
    recoverDispatchNotices();
    unsubscribeEvents = core.events.subscribe(schedule);
    unsubscribe = state.subscribe(({ current }) => observe(current));
    const ready = state.ready.then(() => { stateReady = true; for (const current of state.snapshot()) observe(current); });
    void ready.catch(error => { if (!closed) report(error); });
  } catch (error) {
    unsubscribeEvents?.();
    unsubscribe?.();
    store.close();
    throw error;
  }

  function bind(key, afterCursor = 0) {
    assertOpen();
    const unbind = workMonitor.bind(key, afterCursor);
    const current = state.get(key);
    if (current) observe(current);
    schedule();
    return () => {
      unbind();
      if (closed) return;
      try { mutate(reconcile); } catch (error) { report(error); }
      schedule();
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    unsubscribeEvents();
    try { unsubscribe(); } finally { store.close(); }
  }

  schedule();
  return { add, done, list, show, history, bind, close,
    ...(incidents && { incidents: incidents.api }), ...(cards && { cards: cards.api }) };
}
