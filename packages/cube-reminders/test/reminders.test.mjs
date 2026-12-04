import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCubeReminders } from '../index.mjs';

const start = 1_800_000_000_000;
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

const address = nativeId => ({ runtime: 'fixture', nativeId });
const minute = 60_000;
const from = address('sender');
const to = address('recipient');
const key = { ...to, openId: 'open' };

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const directory = mkdtempSync(join(tmpdir(), 'cube-reminders-test-'));
  const listeners = new Set();
  const records = new Map();
  const sent = [];
  const events = [];
  const errors = [];
  const entries = [];
  const state = {
    ready: Promise.resolve(),
    snapshot: () => current ? [current] : [],
    get: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const history = {
    *read({ from = 1, to = Infinity }) {
      yield* entries.filter(entry => entry.cursor >= from && entry.cursor <= to);
    },
  };
  const delivery = {
    send(message) {
      if (!records.has(message.id)) {
        sent.push(message);
        records.set(message.id, { ...message, status: 'queued', queuedAt: Date.now(), attempts: [] });
      }
      return records.get(message.id);
    },
    query(filter = {}) {
      return [...records.values()].filter(record => Object.entries(filter).every(([name, value]) =>
        name === 'to' ? record.to.nativeId === value.nativeId && record.to.runtime === value.runtime : record[name] === value));
    },
  };
  let service, current;
  let eventId = 0;
  function open() {
    service = createCubeReminders({ directory, state, history, delivery, sender: address('OA'), onEvent: event => events.push(event),
      onError: error => errors.push(error), ...options });
    return service;
  }
  t.after(() => {
    service?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { open, delivery, records, sent, events, errors,
    record(id, type, fields = {}) {
      const record = { id, from, to, queuedAt: Date.now(), attempts: [], ...records.get(id), status: type, ...fields };
      records.set(id, record);
      const event = { eventId: ++eventId, id, type, at: Date.now(), record };
      service.onDeliveryEvent(event);
      return event;
    },
    row(status, fields = {}, raw = true, record = {}) {
      const previous = current;
      const cursor = (previous?.cursor ?? 0) + 1;
      current = { ...key, status, cursor, pendingRequests: [], ...fields };
      entries.push({ cursor, key: current, at: new Date(record.receivedAt ?? Date.now()).toISOString(), source: raw ? 'oar-record' : 'oar-event',
        body: { sessionId: current.nativeId, seq: cursor, ...record } });
      for (const listener of listeners) listener({ previous, current });
    },
    async advance(ms) { t.mock.timers.tick(ms); await flush(); },
  };
}

test('预定到期后只发一条独立消息，相同期限的事项按负责人合并', async t => {
  const f = fixture(t);
  const reminders = f.open();
  const first = reminders.add({ owner: address('t1'), subject: '检查构建', delayMs: 120_000 });
  const same = reminders.add({ owner: address('t1'), subject: '检查构建', delayMs: 140_000 });
  const second = reminders.add({ owner: address('t1'), subject: '等待裁决', delayMs: 120_000 });
  reminders.add({ owner: address('t2'), subject: '提交测试报告', dueAt: start + 120_000 });
  assert.equal(first.id, same.id);
  assert.equal(same.count, 2);
  assert.equal(same.dueAt, first.dueAt);
  await flush();
  await f.advance(119_999);
  assert.equal(f.sent.length, 0);
  await f.advance(1);
  assert.equal(f.sent.length, 2);
  const [merged] = f.sent.filter(message => message.to.nativeId === 't1');
  assert.match(merged.text, /待办到期（2 条）\n.*检查构建\n.*等待裁决/);
  assert.equal(f.events.filter(e => e.type === 'due').length, 3);
  const ids = f.events.filter(e => e.type === 'reminded' && e.deliveryId === merged.id).map(e => e.id);
  assert.deepEqual(ids, [first.id, second.id]);
});

test('invariant [persistence] 递增退避和硬上限跨重启，静默事项仍可见', async t => {
  const f = fixture(t, { repeatMs: [10, 30, 90], maxReminders: { scheduled: 3 } });
  let reminders = f.open();
  const { id } = reminders.add({ owner: address('t1'), subject: '退避验证', delayMs: 0 });
  await flush();
  await f.advance(10);
  assert.equal(f.sent.length, 2);
  reminders.close();
  reminders = f.open();
  await flush();
  assert.equal(reminders.show(id).nextReminderAt, start + 40);
  await f.advance(29);
  assert.equal(f.sent.length, 2);
  await f.advance(1);
  assert.equal(f.sent.length, 3);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(1_000);
  assert.deepEqual(f.sent.map(message => message.to.nativeId), ['t1', 't1', 't1']);
  assert.equal(reminders.show(id).reminders, 3);
  assert.equal(reminders.show(id).nextReminderAt, null);
  assert.equal(reminders.list().items[0].silenceReason, 'max-reminders');
  assert.equal(reminders.show(id).silencedAt, start + 40);
});

test('重启保留待办、结案历史和退避位置', async t => {
  const f = fixture(t, { repeatMs: [20], sendRetryMs: 10 });
  let reminders = f.open();
  const pending = reminders.add({ owner: address('t1'), subject: '未来', delayMs: 10 });
  const finished = reminders.add({ owner: address('t1'), subject: '已处理', delayMs: 0 });
  reminders.done(finished.id, '已处理完成');
  reminders.close();
  reminders = f.open();
  await flush();
  assert.equal(reminders.history().items[0].reason, '已处理完成');
  assert.equal(reminders.list().count, 1);
  await f.advance(10);
  assert.equal(f.sent.length, 1);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(19);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.equal(f.sent.length, 2);
  assert.equal(reminders.show(pending.id).reminders, 2);
});

test('投递已入队但确认前失败，重启对账不会重复发', async t => {
  const f = fixture(t, { repeatMs: [], sendRetryMs: 10 });
  const send = f.delivery.send;
  f.delivery.send = message => { send(message); throw new Error('模拟入队后中断'); };
  let reminders = f.open();
  const todo = reminders.add({ owner: address('t1'), subject: '一次即可', delayMs: 0 });
  await flush();
  assert.equal(f.errors.length, 1);
  assert.equal(reminders.show(todo.id).reminders, 0);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(10);
  assert.equal(f.sent.length, 1);
  assert.equal(reminders.show(todo.id).reminders, 1);
  assert.deepEqual(f.events.map(event => event.type), ['due', 'reminded', 'silenced']);
});

test('默认 list 仅给计数和小摘要，详情及历史按需查询', async t => {
  const f = fixture(t);
  const reminders = f.open();
  const long = '长事项'.repeat(1_000);
  for (let i = 0; i < 20; i++) {
    const todo = reminders.add({ owner: address('t1'), subject: `${i} ${long}`, delayMs: 500 });
    if (i < 10) reminders.done(todo.id, '完成');
  }
  const view = reminders.list();
  assert.deepEqual(Object.keys(view), ['count', 'overdue', 'items']);
  assert.equal(view.count, 10);
  assert.equal(view.items.length, 8);
  assert(Buffer.byteLength(JSON.stringify(view)) < 2_600);
  assert.equal(reminders.list({ limit: 0 }).items.length, 0);
  assert.equal(reminders.list({ offset: 8 }).items.length, 2);
  assert(reminders.show(view.items[0].id).subject.length > 3_000);
  assert.equal(reminders.history().count, 10);
});

test('排队十分钟按每条投递开单，受理保留，进入对应回合或失败后结案', async t => {
  const f = fixture(t);
  const reminders = f.open();
  f.record('one', 'queued');
  f.record('two', 'queued');
  await flush();
  await f.advance(10 * minute - 1);
  assert.equal(reminders.list().count, 0);
  f.record('one', 'input_accepted');
  await f.advance(1);
  const todos = reminders.list().items.map(({ id }) => reminders.show(id));
  assert.deepEqual(todos.map(todo => [todo.deliveryId, todo.owner, todo.cause]), [
    ['one', from, '投递目标未挂接'], ['two', from, '投递目标未挂接'],
  ]);
  f.record('one', 'turn_started', { started: { inputId: 'one', openId: key.openId, at: Date.now() } });
  f.record('two', 'failed', { reason: 'rejected' });
  assert.equal(reminders.history().count, 2);
  assert.deepEqual(reminders.list().items.map(todo => todo.type), ['delivery-failed']);
  assert.deepEqual(f.errors, []);
});

test('五分钟后分别提醒审批和提问，断线与缺口保留待办，恢复后按请求结案', async t => {
  const handler = address('handler');
  const f = fixture(t, { ownerFor: ({ type }) => type === 'blocked' ? handler : undefined });
  let reminders = f.open();
  const approval = { kind: 'approval', requestId: 'approve', seq: 1, sessionId: to.nativeId };
  const question = { kind: 'question', requestId: 'question', seq: 2, sessionId: to.nativeId };
  f.row('blocked', { pendingRequests: [approval] }, true, { kind: 'request', direction: 'toApp', id: approval.requestId });
  await flush();
  await f.advance(2 * minute);
  assert.equal(reminders.list().count, 0, '历史回放不能证明会话在线');
  reminders.bind(key);
  f.row('blocked', { pendingRequests: [approval, question] }, true, { kind: 'request', direction: 'toApp', id: question.requestId });
  await flush();
  await f.advance(3 * minute - 1);
  assert.equal(reminders.list().count, 0);
  await f.advance(1);
  const [first] = reminders.list().items;
  assert.deepEqual(first.owner, handler);
  assert.equal(reminders.show(first.id).requestId, 'approve');
  assert.equal(reminders.show(first.id).stageStartedAt, start);
  assert.equal(reminders.list().count, 1, '两个请求的开始时间不同');

  f.row('disconnected');
  await flush();
  assert.equal(reminders.show(first.id).pausedReason, 'disconnected');
  const gap = { from: 4, to: 4, reason: 'corrupt' };
  f.row('idle', { gap }, false);
  await flush();
  assert.match(reminders.show(first.id).pausedReason, /corrupt/);
  f.row('idle', { gap }, false);
  await flush();
  assert.equal(reminders.history().count, 0);

  reminders.close();
  reminders = f.open();
  await flush();
  assert.equal(reminders.show(first.id).status, 'open');
  reminders.bind(key, 5);
  f.row('blocked', { gap, pendingRequests: [question] });
  f.row('blocked', { gap, pendingRequests: [question] });
  await flush();
  await f.advance(2 * minute);
  assert.equal(reminders.list().count, 2);
  assert.match(reminders.show(first.id).pausedReason, /corrupt/);
  f.row('blocked', { gap, pendingRequests: [question], openId: 'stale' }, true,
    { kind: 'response', requestId: approval.requestId, body: { kind: 'answered' } });
  f.row('blocked', { gap, pendingRequests: [question] }, true,
    { kind: 'response', requestId: approval.requestId, body: { kind: 'rejected' } });
  await flush();
  assert.equal(reminders.show(first.id).status, 'open');
  f.row('blocked', { gap, pendingRequests: [question] }, true,
    { kind: 'response', requestId: approval.requestId, body: { kind: 'answered' } });
  await flush();
  assert.equal(reminders.show(first.id).status, 'done');
  f.row('unknown', { gap }, true,
    { kind: 'frame', body: { events: [{ kind: 'app_request_cancelled', requestId: question.requestId }] } });
  await flush();
  assert.equal(reminders.history().count, 2);
  assert.deepEqual(f.errors, []);
});

test('同毫秒复用请求 ID，重挂回放旧撤回后仅保留第二单', async t => {
  const f = fixture(t, { blockedMs: { question: 1 } });
  const reminders = f.open();
  const unbind = reminders.bind(key);
  const first = { kind: 'question', requestId: 'q', sessionId: to.nativeId, seq: 1 };
  const second = { ...first, seq: 3 };
  const begin = { kind: 'request', direction: 'toApp', id: first.requestId, receivedAt: start };
  const cancel = { kind: 'frame', body: { events: [{ kind: 'app_request_cancelled', requestId: first.requestId }] } };
  f.row('blocked', { pendingRequests: [first] }, true, begin);
  f.row('idle', {}, true, cancel);
  f.row('blocked', { pendingRequests: [second] }, true, begin);
  await flush();
  await f.advance(1);
  const [todo] = reminders.list().items;
  const before = reminders.show(todo.id);

  unbind();
  const reopened = { ...key, openId: 'reopened' };
  reminders.bind(reopened, 3);
  f.row('blocked', { ...reopened, pendingRequests: [first] }, true, { ...begin, seq: 1 });
  f.row('idle', reopened, true, { ...cancel, seq: 2 });
  f.row('blocked', { ...reopened, pendingRequests: [second] }, true, { ...begin, seq: 3 });
  await flush();
  assert.equal(reminders.history().count, 0);
  assert.deepEqual(reminders.list().items.map(item => item.id), [todo.id]);
  assert.deepEqual(reminders.show(todo.id), before);
  assert.equal(f.sent.length, 1);
  f.row('idle', reopened, true, cancel);
  await flush();
  assert.deepEqual(reminders.history().items.map(item => item.id), [todo.id]);
  assert.deepEqual(f.errors, []);
});

test('工作超时从关联回合开始计二十分钟，十分钟后只升级一次，断开后保留并续接', async t => {
  const lead = address('lead');
  const escalation = address('escalation');
  const f = fixture(t, { ownerFor: () => lead, escalateTo: escalation });
  let reminders = f.open();
  let unbind = reminders.bind(key);
  const receipt = { inputId: 'input-work', at: start, openId: key.openId, cursor: 1 };
  const currentTurn = { kind: 'running', sinceSeq: 1, inputId: receipt.inputId };
  f.record('work', 'input_accepted', { attempts: [{ inputId: receipt.inputId, baseline: { openId: key.openId } }] });
  f.row('running', { currentTurn });
  await flush();
  f.record('work', 'turn_started', { started: receipt });
  await flush();
  await f.advance(20 * minute - 1);
  assert.equal(reminders.list().count, 0);
  await f.advance(1);
  const [todo] = reminders.list().items;
  assert.deepEqual(f.sent.map(message => message.to), [lead]);
  assert.equal(reminders.show(todo.id).deliveryId, 'work');
  unbind();
  await flush();
  await f.advance(10 * minute);
  assert.equal(reminders.show(todo.id).pausedReason, '会话未挂接');
  assert.equal(f.sent.length, 1);
  reminders.close();
  reminders = f.open();
  unbind = reminders.bind(key, 1);
  f.row('running', { currentTurn });
  await flush();
  assert.deepEqual(f.sent.map(message => message.to), [lead, escalation]);
  assert.equal(reminders.show(todo.id).notificationIds.length, 2);
  await f.advance(90 * minute);
  assert.equal(f.sent.length, 2);
  f.row('idle');
  f.record('work', 'completed', { completion: { ...receipt, at: Date.now() } });
  await flush();
  assert.equal(reminders.show(todo.id).status, 'done');
  unbind();
  assert.deepEqual(f.errors, []);
});

test('回合结束十五分钟后等待显式回复，正文相同或仅受理均不结案', async t => {
  const f = fixture(t);
  const reminders = f.open();
  f.record('ask', 'queued', { expectsReply: true, text: '相同' });
  await flush();
  await f.advance(1);
  const receipt = { inputId: 'input-ask', at: Date.now(), openId: key.openId, outcome: { kind: 'completed' } };
  f.record('ask', 'completed', { completion: receipt });
  f.record('unsolicited', 'completed', { from: to, to: from, text: '相同', completion: receipt });
  f.record('handled', 'completed', { expectsReply: true, completion: { ...receipt, outcome: { kind: 'handled' } } });
  await flush();
  await f.advance(15 * minute - 1);
  assert.equal(reminders.list().count, 0);
  await f.advance(1);
  const [todo] = reminders.list().items;
  assert.deepEqual(todo.owner, from);
  assert.equal(reminders.show(todo.id).stageStartedAt, start + 1);
  f.record('reverse', 'input_accepted', { from: to, to: from, replyTo: 'ask', text: '另一段正文', accepted: receipt });
  assert.equal(reminders.show(todo.id).status, 'open');
  f.records.get('reverse').observed = receipt;
  await flush();
  await f.advance(1_000);
  assert.equal(reminders.show(todo.id).status, 'done');
  assert.equal(reminders.list().count, 0);
});

test('已暂停的回复待办跨重启保留退避，当前挂接证据恢复后续办', async t => {
  const f = fixture(t, { resultMs: 1, repeatMs: [20] });
  let reminders = f.open();
  const unbind = reminders.bind(key);
  f.row('idle');
  const completion = { inputId: 'ask', at: start, openId: key.openId, outcome: { kind: 'completed' } };
  f.record('ask', 'completed', { expectsReply: true, completion });
  await flush();
  await f.advance(1);
  const [todo] = reminders.list().items;
  const first = reminders.show(todo.id);
  assert.equal(first.reminders, 1);
  unbind();
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(21);
  assert.equal(reminders.show(todo.id).pausedReason, '会话未挂接');
  assert.deepEqual(reminders.show(todo.id).notificationIds, first.notificationIds);
  const reopened = { ...key, openId: 'reopened' };
  reminders.bind(reopened, 1);
  f.row('idle');
  await flush();
  assert.equal(reminders.show(todo.id).reminders, 1);
  f.row('idle', reopened);
  await flush();
  assert.equal(reminders.show(todo.id).pausedReason, undefined);
  assert.equal(reminders.show(todo.id).reminders, 2);
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.errors, []);
});

test('回复首报前断线，重启跨全部退避点保持安静，重挂沿用原期限', async t => {
  const f = fixture(t);
  let reminders = f.open();
  const unbind = reminders.bind(key);
  f.row('idle');
  const completion = { inputId: 'ask', at: start, openId: key.openId, outcome: { kind: 'completed' } };
  f.record('ask', 'completed', { expectsReply: true, completion });
  await flush();
  await f.advance(minute);
  unbind();
  await f.advance(13 * minute);
  reminders.close();
  reminders = f.open();
  await flush();
  for (const minutes of [1, 10, 30, 90]) {
    await f.advance(minutes * minute);
    assert.equal(reminders.list().count, 0);
    assert.equal(f.sent.length, 0);
  }

  const reopened = { ...key, openId: 'reopened' };
  reminders.bind(reopened, 1);
  f.row('idle');
  f.row('idle', reopened, false);
  await flush();
  assert.equal(f.sent.length, 0);
  f.row('idle', reopened);
  await flush();
  const [todo] = reminders.list().items;
  assert.equal(todo.dueAt, start + 15 * minute);
  assert.equal(reminders.show(todo.id).stageStartedAt, start);
  assert.equal(reminders.show(todo.id).reminders, 1);
  assert.deepEqual(f.sent.map(message => message.to), [from]);
  assert.deepEqual(f.errors, []);
});

test('invariant [idempotency] 失败立即开单，重放和重启收敛，通知失败可查询', async t => {
  const f = fixture(t, { repeatMs: [] });
  let reminders = f.open();
  const attempt = { inputId: 'failed-input', baseline: { openId: key.openId, cursor: 3 } };
  const event = f.record('stuck', 'stalled', { stalledAt: start, reason: 'confirmation_pending', attempts: [attempt] });
  reminders.onDeliveryEvent(event);
  await flush();
  const [todo] = reminders.list().items;
  assert.equal(todo.count, 1);
  assert.equal(todo.cause, 'confirmation_pending');
  assert.equal(reminders.show(todo.id).evidence.cursor, 3);
  const [notification] = reminders.show(todo.id).notificationIds;
  f.record(notification, 'failed', { reason: 'runtime_refused' });
  assert.equal(f.delivery.query({ id: notification })[0].reason, 'runtime_refused');
  reminders.close();
  reminders = f.open();
  reminders.onDeliveryEvent(event);
  await flush();
  assert.deepEqual(reminders.show(todo.id).notificationIds, [notification]);
  assert.equal(reminders.list().count, 1);
  f.record('stuck', 'turn_started', { reason: undefined, started: { ...attempt.baseline, inputId: attempt.inputId, at: start } });
  assert.equal(reminders.show(todo.id).status, 'done');
  f.record('cancel', 'stalled', { reason: 'confirmation_pending' });
  const [cancel] = reminders.list().items;
  f.record('cancel', 'cancelled');
  assert.equal(reminders.show(cancel.id).status, 'done');
});
