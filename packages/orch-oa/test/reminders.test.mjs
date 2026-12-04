import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCubeReminders, readCubeReminders } from '../index.mjs';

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
  return { open, directory, delivery, records, sent, events, errors,
    record(id, type, fields = {}) {
      const record = { id, from, to, order: records.size + 1, queuedAt: Date.now(), attempts: [], ...records.get(id), status: type, ...fields };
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

const incidentOptions = { peer: address('peer'), super: address('super'),
  healthAfter: 10, notifyDeliveryAfter: 20, confirmAfter: 12 };

test('事故待办经 Delivery 首报，观察收件后按确认期升级，显式确认冻结升级', async t => {
  const f = fixture(t, { incidents: incidentOptions });
  let reminders = f.open();
  const todo = reminders.add({ owner: to, subject: '待处理', delayMs: 1 });
  await flush();
  assert.deepEqual(reminders.incidents.list(), []);
  await f.advance(1);
  const [first] = reminders.incidents.list();
  assert.equal(first.subject, todo.id);
  assert.deepEqual(f.sent.map(message => message.to), [to]);
  assert.equal(reminders.incidents.ack(first.id, from), false);

  await f.advance(5);
  const [notice] = first.notices;
  f.record(notice.id, 'turn_started', { started: { at: Date.now() } });
  await flush();
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, start + 18);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(11);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.deepEqual(f.sent.map(message => message.to), [to, incidentOptions.peer]);
  assert.equal(reminders.incidents.ack(first.id, to), false);
  assert.equal(reminders.incidents.ack(first.id, incidentOptions.peer), true);
  await f.advance(200);
  assert.equal(reminders.incidents.list()[0].state, 'confirmed');
  assert.equal(f.sent.length, 2);
  reminders.done(todo.id, '已处理');
  await flush();
  assert.equal(reminders.incidents.list()[0].state, 'resolved');
});

test('投递 stalled、failed 及重放合并，人工结案保留水位，真实复发使用新 ID', async t => {
  const f = fixture(t, { incidents: incidentOptions });
  const { incidents, onDeliveryEvent } = f.open();
  const original = { attempts: [{ inputId: 'first-attempt' }] };
  const event = f.record('d1', 'stalled', original);
  onDeliveryEvent(event);
  await flush();
  const [first] = incidents.list();
  f.record('d1', 'failed', original);
  await flush();
  assert.deepEqual(incidents.list().map(row => row.id), [first.id]);
  assert.equal(f.sent.length, 1);
  assert.equal(incidents.resolve(first.id, '人工接手'), true);
  f.record('d1', 'failed', original);
  await flush();
  assert.equal(incidents.list().length, 1);
  f.record('d1', 'turn_started', { started: { at: Date.now() } });
  await flush();
  f.record('d1', 'stalled', { attempts: [{ inputId: 'second-attempt' }], started: undefined });
  await flush();
  const second = incidents.list().find(row => row.state === 'open');
  assert.notEqual(second.id, first.id);
  assert.equal(f.sent.length, 2);
  f.record('d1', 'closed');
  await flush();
  assert.equal(incidents.list().find(row => row.id === second.id).state, 'resolved');
});

test('只有传输受理不启动确认时钟，静默落盘的原生观察能启动', async t => {
  const f = fixture(t, { incidents: { ...incidentOptions, notifyDeliveryAfter: 100 } });
  const reminders = f.open();
  reminders.add({ owner: to, subject: '核对送达证据', delayMs: 0 });
  await flush();
  const [message] = f.sent;
  const { record } = f.record(message.id, 'input_accepted', { accepted: { at: Date.now() } });
  await flush();
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, undefined);
  f.records.set(message.id, { ...record, observed: { at: Date.now() } });
  await f.advance(11);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, start + 12);
  assert.deepEqual(f.sent.map(notice => notice.to), [to, incidentOptions.peer]);
});

test('空闲和普通待批没有健康告警，原生超阈值与进程退出产生事故，恢复后可复发', async t => {
  const f = fixture(t, { incidents: incidentOptions });
  const { incidents } = f.open();
  f.row('idle');
  await f.advance(100);
  f.row('blocked');
  await f.advance(100);
  assert.equal(incidents.list().length, 0);
  f.row('error', { nativeFault: { kind: 'error', since: Date.now(), cursor: 3 } });
  await flush();
  await f.advance(9);
  assert.equal(incidents.list().length, 0);
  await f.advance(1);
  const [first] = incidents.list();
  f.row('unknown');
  await flush();
  assert.equal(incidents.list()[0].state, 'open');
  f.row('idle');
  await flush();
  assert.equal(incidents.list()[0].state, 'resolved');
  f.row('error', { nativeFault: { kind: 'error', since: Date.now(), cursor: 6 } });
  await flush();
  await f.advance(10);
  assert.notEqual(incidents.list().find(row => row.state === 'open').id, first.id);
  f.row('exited', { nativeFault: { kind: 'exited', since: Date.now(), cursor: 7 } });
  await flush();
  assert.deepEqual(incidents.list().filter(row => row.state === 'open').map(row => row.kind), ['exited']);
});

for (const kind of ['blocked', 'exited']) test(`已确认的 ${kind} 复发后独立首报及升级`, async t => {
  const f = fixture(t, { incidents: incidentOptions });
  let reminders = f.open();
  const fault = (cursor, openId = key.openId) => f.row(kind, { openId, nativeFault: { kind, since: Date.now(), cursor } });
  fault(1);
  await f.advance(10);
  const [first] = reminders.incidents.list();
  assert.ok(reminders.incidents.ack(first.id, to));
  const [confirmed] = reminders.incidents.list();
  reminders.close();
  if (kind === 'blocked') f.row('idle', {}, true, { agentPath: [], kind: 'frame',
    body: { type: 'tui/status', native: { evidence: { snapshot: { state: 'idle' } } } } });
  fault(kind === 'blocked' ? 3 : 2, kind === 'blocked' ? key.openId : 'new-open');
  reminders = f.open();
  await f.advance(10);
  const [old, next] = reminders.incidents.list();
  assert.deepEqual(old, { ...confirmed, state: 'resolved', resolvedAt: Date.now() });
  assert.notEqual(next.id, old.id);
  assert.deepEqual(f.sent.map(message => message.id), [old.notices[0].id, next.notices[0].id]);
  await f.advance(20);
  assert.deepEqual(f.sent.map(message => message.to), [to, to, incidentOptions.peer]);
});

test('事故 outbox 跨入队回执断点续接，末档用户接口只调用一次', async t => {
  const intents = [];
  const f = fixture(t, { sendRetryMs: 1, incidents: { ...incidentOptions, notifyUser(intent) {
    intents.push(intent);
    return Date.now();
  } } });
  const { send } = f.delivery;
  f.delivery.send = message => {
    const record = send(message);
    if (f.sent.length === 1) throw new Error('模拟投递持久入队后回执丢失');
    return record;
  };
  let reminders = f.open();
  reminders.add({ owner: to, subject: '需用户裁定', delayMs: 0 });
  await flush();
  assert.equal(f.errors.length, 1);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(1);
  assert.equal(f.errors.length, 1);
  await f.advance(19);
  await f.advance(20);
  await f.advance(20);
  assert.deepEqual(f.sent.map(message => message.to), [to, incidentOptions.peer, incidentOptions.super]);
  const [incident] = reminders.incidents.list();
  assert.equal(intents.length, 1);
  assert.equal(intents[0].id, incident.notices[3].id);
  assert.equal(incident.notices[3].confirmBy, Date.now() + 12);
  reminders.close();
  reminders = f.open();
  await flush();
  assert.equal(reminders.incidents.ack(incident.id, 'user'), true);
  await f.advance(100);
  assert.equal(intents.length, 1);
});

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

const cardInput = { id: 'CARD-1', title: '交付初稿', taskPath: 'tasks/CARD-1/TASK.md', owner: from };

test('卡由受理和当前派发的完成回复推进，重启后去重并防止旧派发回退', async t => {
  const f = fixture(t, { cards: {} });
  let service = f.open();
  const card = () => service.cards.show(cardInput.id);
  const dispatch = { card: cardInput.id };
  const reply = replyTo => ({ from: to, to: from, replyTo });
  assert.equal(service.cards.add(cardInput).state, 'open');
  assert.throws(() => service.cards.add(cardInput), /ID 已存在/);
  f.record('first', 'queued', dispatch);
  assert.equal(card().state, 'open');
  await f.advance(10);
  const first = f.record('first', 'input_accepted');
  assert.equal(card().state, 'active');
  assert.deepEqual(card().assignee, to);
  f.record('first', 'completed');
  assert.equal(card().state, 'active');
  f.record('draft', 'input_accepted', reply('first'));
  assert.equal(card().state, 'active');
  f.record('draft', 'completed');
  assert.equal(card().state, 'review');

  const other = address('other-worker');
  f.record('redo', 'input_accepted', { ...dispatch, to: other });
  assert.equal(card().state, 'active');
  assert.deepEqual(card().assignee, other);
  service.close();
  service = f.open();
  assert.equal(card().state, 'active');
  await f.advance(2);
  service.onDeliveryEvent({ ...first, at: Date.now() });
  assert.equal(card().lastActivityAt, start + 10);
  f.record('first', 'input_accepted');
  f.record('late-result', 'completed', reply('first'));
  assert.equal(card().state, 'active');
  assert.deepEqual(card().assignee, other);
  assert.equal(card().lastActivityAt, start + 12);

  f.record('question', 'queued', { from: other, to: from, replyTo: 'redo' });
  f.record('clarification', 'completed', { to: other, replyTo: 'question' });
  assert.equal(card().state, 'active');
  f.record('final', 'completed', { from: other, to: from, replyTo: 'clarification' });
  assert.equal(card().state, 'review');
  assert.equal(service.cards.note(cardInput.id, '旧备注').note, '旧备注');
  const note = '字'.repeat(200);
  assert.equal(service.cards.note(cardInput.id, note).note, note);
  assert.throws(() => service.cards.note(cardInput.id, note + '字'), /200/);
  assert.equal(service.show(cardInput.id), null);
  assert.equal(service.done(cardInput.id, '普通待办结案'), null);
  assert.equal(service.cards.close(cardInput.id, 'accepted').closeReason, 'accepted');
  assert.equal(service.cards.close(cardInput.id, 'dropped').closeReason, 'accepted');
  f.record('closed-dispatch', 'input_accepted', dispatch);
  assert.deepEqual(card(), { ...cardInput, state: 'closed', assignee: other, note,
    lastActivityAt: start + 12, closeReason: 'accepted' });
  assert.equal(service.cards.list(), '');
  service.close();
  assert.deepEqual(readCubeReminders(f.directory), []);
  assert.deepEqual(f.errors, []);
});

test('worker 提问和负责人答复只刷新活动时间，最终交付才进入验收', async t => {
  const f = fixture(t, { cards: { reviewMs: 20, forgottenMs: 100 }, repeatMs: [] });
  const { cards } = f.open();
  const card = () => cards.show(cardInput.id);
  cards.add(cardInput);
  f.record('dispatch', 'input_accepted', { card: cardInput.id });

  await f.advance(5);
  f.record('question', 'completed', { from: to, to: from, replyTo: 'dispatch', expectsReply: true });
  assert.equal(card().state, 'active');
  assert.equal(card().lastActivityAt, start + 5);
  await f.advance(20);
  assert.equal(f.sent.length, 0);

  f.record('answer', 'completed', { replyTo: 'question' });
  assert.equal(card().state, 'active');
  assert.equal(card().lastActivityAt, start + 25);
  await f.advance(20);
  assert.equal(f.sent.length, 0);

  f.record('final', 'completed', { from: to, to: from, replyTo: 'answer' });
  assert.equal(card().state, 'review');
  await flush();
  await f.advance(20);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /请验收任务卡 · CARD-1/);
  assert.deepEqual(f.errors, []);
});

test('卡的验收 SLA 与无活动 SLA 独立计时，经 OA 向负责人发出', async t => {
  const f = fixture(t, { cards: { reviewMs: 20, forgottenMs: 50 }, repeatMs: [] });
  let service = f.open();
  service.cards.add(cardInput);
  f.record('dispatch', 'input_accepted', { card: cardInput.id });
  await f.advance(5);
  f.record('reply', 'completed', { from: to, to: from, replyTo: 'dispatch' });
  await f.advance(10);
  f.record('extra', 'queued', { from: to, to: from, replyTo: 'dispatch' });
  service.close();
  service = f.open();
  await flush();
  await f.advance(9);
  assert.equal(f.sent.length, 0);
  await f.advance(1);
  assert.match(f.sent[0].text, /请验收任务卡 · CARD-1/);
  await f.advance(39);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.match(f.sent[1].text, /卡被遗忘 · CARD-1/);
  assert.deepEqual(f.sent.map(message => message.to), [from, from]);
  service.cards.note(cardInput.id, '验收中');
  await flush();
  assert.deepEqual(service.list().items.map(todo => todo.type), ['card-review']);
  service.cards.close(cardInput.id, 'dropped');
  await flush();
  assert.equal(service.cards.show(cardInput.id).closeReason, 'dropped');
  assert.equal(service.list().count, 0);
  await f.advance(100);
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.errors, []);
});

test('开放卡清单按十行分页，人读限制 UTF-8 字节，JSON 只给列表字段', t => {
  const { cards } = fixture(t, { cards: {} }).open();
  for (let index = 0; index < 11; index++) {
    cards.add({ ...cardInput, id: `CARD-${index}`, title: '长标题\n声'.repeat(50) + '\x1b',
      owner: address('负责人'.repeat(40)) });
  }
  cards.close('CARD-10', 'dropped');
  const listing = cards.list();
  assert.ok(Buffer.byteLength(listing) <= 1024);
  assert.equal(listing.split('\n').length, 10);
  assert.equal(cards.list({ offset: 10 }), '');
  assert.deepEqual(cards.list({ json: true }), {
    count: 10, ids: Array.from({ length: 10 }, (_, index) => `CARD-${index}`),
  });
  assert.equal(cards.show('CARD-0').taskPath, cardInput.taskPath);
});

test('未启用卡账时，带卡投递仍走普通 OA', async t => {
  const f = fixture(t, { queueMs: 1 });
  const service = f.open();
  assert.equal(service.cards, undefined);
  f.record('tagged', 'queued', { card: cardInput.id });
  await flush();
  await f.advance(1);
  assert.equal(service.list().items[0].type, 'long-queue');
  assert.equal(f.sent.length, 1);
});
