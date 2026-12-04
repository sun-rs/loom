import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OrchestrationDb, dispatchSessionAddress } from '@loom/orch-core';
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
  const core = new OrchestrationDb(':memory:', {
    resolveTarget: key => ({ kind: 'live', target: { key, cursor: 1 } }),
    writer: ({ key }) => ({ key, channel: 'prompt' }),
    authenticateCaller: key => ({ key }),
  });
  const run = core.createRun({ objective: 'sender', coordinatorHandle: dispatchSessionAddress(from) });
  const insert = core.insertMessage.bind(core);
  core.insertMessage = message => {
    const row = insert(message);
    if (message.id?.startsWith('agent-reminders:')) {
      const dispatch = message.to.startsWith('dispatch:') && core.getDispatchContextById(message.to.slice(9));
      const to = address(JSON.parse(dispatch ? dispatch.assignee_handle : core.getRun(message.runId).coordinator_handle)[1]);
      sent.push({ id: message.id, text: message.body, to });
    }
    return row;
  };
  let service, current;
  let eventId = 0;
  function open() {
    service = createCubeReminders({ directory, state, history, core, sender: address('OA'), onEvent: event => events.push(event),
      onError: error => errors.push(error), ...options });
    return service;
  }
  t.after(() => {
    service?.close();
    core.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { open, directory, core, run, sent, events, errors,
    emit(type, objectId, fields = {}) {
      const event = { eventId: String(++eventId), type, objectId, at: Date.now(), from, to,
        attemptId: objectId, openId: key.openId, generation: 1, ...fields };
      core.transaction(() => core.events.append(event));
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

const ack = (incidents, incident, by, tier = incident.tier) =>
  incidents.ack(incident.id, by, { tier, noticeId: incident.notices[tier].id });

const secondary = address('secondary');
const tertiary = address('tertiary');
const incidentOptions = { escalation: () => [secondary, tertiary],
  healthAfter: 10, notifyDeliveryAfter: 20, confirmAfter: 12 };

test('事故首报及升级投给无 Run 收件人，收到第二档后计时，显式确认冻结升级', async t => {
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
  f.emit('mail.received', notice.id);
  await flush();
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, start + 18);
  reminders.close();
  reminders = f.open();
  await flush();
  await f.advance(11);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.deepEqual(f.sent.map(message => message.to), [to, secondary]);
  assert.equal(reminders.incidents.ack(first.id, to), false);
  const upgraded = reminders.incidents.list()[0];
  assert.equal(ack(reminders.incidents, upgraded, secondary), false);
  await f.advance(3);
  f.emit('mail.received', upgraded.notices[1].id, { to: secondary });
  await flush();
  const notice2 = reminders.incidents.list()[0].notices[1];
  assert.equal(notice2.confirmBy, notice2.receivedAt + incidentOptions.confirmAfter);
  assert.equal(ack(reminders.incidents, upgraded, secondary, 0), false);
  assert.equal(ack(reminders.incidents, upgraded, from), false);
  assert.equal(ack(reminders.incidents, upgraded, secondary), true);
  await f.advance(200);
  assert.equal(reminders.incidents.list()[0].state, 'confirmed');
  assert.equal(f.sent.length, 2);
  reminders.done(todo.id, '已处理');
  await flush();
  assert.equal(reminders.incidents.list()[0].state, 'resolved');
});

test('invariant [idempotency] 同尝试的滞留、重放和结案收敛，新的尝试可再次报警', async t => {
  const f = fixture(t, { incidents: incidentOptions });
  let { incidents, close } = f.open();
  const event = f.emit('mail.stalled', 'd1', { reason: 'timeout' });
  f.core.transaction(() => f.core.events.append(event));
  await flush();
  const [first] = incidents.list();
  assert.equal(first.kind, 'delivery-failed');
  assert.equal(f.sent.length, 1);
  assert.equal(incidents.resolve(first.id, '人工接手'), true);
  f.emit('mail.stalled', 'd1', { reason: 'confirmation_timeout' });
  await flush();
  assert.equal(incidents.list().length, 1);
  close();
  ({ incidents } = f.open());
  f.emit('mail.accepted', 'd1', { attemptId: 'second' });
  f.emit('mail.stalled', 'd1', { attemptId: 'second' });
  f.emit('turn.completed', 'd1');
  await flush();
  const second = incidents.list().find(row => row.state === 'open');
  assert.notEqual(second.id, first.id);
  f.emit('turn.completed', 'd1', { attemptId: 'second' });
  await flush();
  assert.equal(incidents.list().find(row => row.id === second.id).state, 'resolved');
});

test('首次写入不明时，从尚未受理的排队阶段开启事故', async t => {
  const f = fixture(t, { incidents: incidentOptions });
  const reminders = f.open();
  f.emit('mail.queued', 'missing-ack', { attemptId: undefined, openId: undefined });
  await flush();
  const stalled = f.emit('mail.stalled', 'missing-ack', { attemptId: 'first-write', reason: 'write_unconfirmed' });
  f.core.transaction(() => f.core.events.append(stalled));
  await flush();
  const [incident] = reminders.incidents.list();
  assert.equal(incident.kind, 'delivery-failed');
  assert.equal(incident.evidence.reason, 'write_unconfirmed');
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.errors, []);
});

test('只有匹配收件人的 Orca 收件凭据才启动确认时钟', async t => {
  const f = fixture(t, { incidents: { ...incidentOptions, notifyDeliveryAfter: 100 } });
  const reminders = f.open();
  reminders.add({ owner: to, subject: '核对送达证据', delayMs: 0 });
  await flush();
  const [message] = f.sent;
  f.emit('mail.accepted', message.id);
  f.emit('mail.received', message.id, { to: from });
  await flush();
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, undefined);
  f.emit('mail.received', message.id);
  await f.advance(11);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.equal(reminders.incidents.list()[0].notices[0].confirmBy, start + 12);
  assert.deepEqual(f.sent.map(notice => notice.to), [to, secondary]);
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

for (const [code, openId] of [[0, 'new-open'], [1, key.openId]]) test(`退出码 ${code}、代次 ${openId} 仍触发事故`, async t => {
  const f = fixture(t, { incidents: incidentOptions });
  f.row('idle', {}, true, { kind: 'request', direction: 'toRuntime', id: 'dispose', agentPath: [], body: { kind: 'dispose' } });
  f.row('exited', { openId, nativeFault: { kind: 'exited', since: Date.now(), cursor: 2 } }, true,
    { kind: 'response', requestId: 'dispose', agentPath: [], body: { kind: 'exited', code } });
  const reminders = f.open();
  await flush();
  assert.deepEqual(reminders.incidents.list().map(row => row.kind), ['exited']);
  assert.equal(f.sent.length, 1);
});

for (const kind of ['blocked', 'exited']) test(`已确认的 ${kind} 复发后独立首报及升级`, async t => {
  const f = fixture(t, { incidents: incidentOptions });
  let reminders = f.open();
  const fault = (cursor, openId = key.openId) => f.row(kind, { openId, nativeFault: { kind, since: Date.now(), cursor } });
  fault(1);
  await f.advance(10);
  const [first] = reminders.incidents.list();
  f.emit('mail.received', first.notices[0].id);
  await flush();
  assert.ok(ack(reminders.incidents, first, to));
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
  assert.deepEqual(f.sent.map(message => message.to), [to, to, secondary]);
});

test('事故 outbox 跨入队回执断点续接，末级通知器只调用一次', async t => {
  const intents = [];
  const f = fixture(t, { sendRetryMs: 1, incidents: { ...incidentOptions, finalNotifier(intent) {
    intents.push(intent);
    return Date.now();
  } } });
  const insert = f.core.insertMessage;
  f.core.insertMessage = message => {
    const record = insert(message);
    if (f.sent.length === 1) throw new Error('模拟投递持久入队后回执丢失');
    return record;
  };
  let reminders = f.open();
  reminders.add({ owner: to, subject: '需确认', delayMs: 0 });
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
  assert.deepEqual(f.sent.map(message => message.to), [to, secondary, tertiary]);
  const [incident] = reminders.incidents.list();
  assert.equal(intents.length, 1);
  assert.equal(intents[0].id, incident.notices[3].id);
  assert.equal(incident.notices[3].confirmBy, Date.now() + 12);
  reminders.close();
  reminders = f.open();
  await flush();
  assert.equal(ack(reminders.incidents, incident, 'final'), true);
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
  const insert = f.core.insertMessage;
  f.core.insertMessage = message => { insert(message); throw new Error('模拟入队后中断'); };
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

test('Orca 投递阶段分别计时，旧尝试终态只结旧单', async t => {
  const f = fixture(t, { queueMs: 10, workingMs: 20, repeatMs: [] });
  const reminders = f.open();
  reminders.bind(key);
  f.row('idle');
  f.emit('mail.queued', 'one');
  await flush();
  await f.advance(10);
  const [queued] = reminders.list().items;
  assert.equal(reminders.show(queued.id).stage, '等待投递受理');
  f.emit('mail.accepted', 'one');
  await flush();
  assert.equal(reminders.show(queued.id).status, 'done');
  await f.advance(10);
  const [accepted] = reminders.list().items;
  assert.equal(reminders.show(accepted.id).stage, '等待回合开始');
  f.emit('turn.started', 'one');
  await flush();
  assert.equal(reminders.show(accepted.id).status, 'done');
  await f.advance(20);
  const [working] = reminders.list().items;
  assert.equal(working.type, 'mail-working');
  f.emit('turn.completed', 'one', { attemptId: 'old' });
  await flush();
  assert.equal(reminders.show(working.id).status, 'open');
  f.emit('turn.completed', 'one');
  await flush();
  assert.equal(reminders.show(working.id).status, 'done');
  assert.deepEqual(f.errors, []);
});

test('重开后结案已手工消费的旧版及新版邮件，只继续提醒未读邮件', async t => {
  const f = fixture(t, { queueMs: 10, repeatMs: [5] });
  let reminders = f.open();
  f.row('idle');
  reminders.bind(key);
  const mailboxHandle = `run:${f.run.id}`;
  for (const id of ['legacy', 'taken', 'unread']) {
    f.core.insertMessage({ id, from: dispatchSessionAddress(from), to: mailboxHandle, subject: id, runId: f.run.id });
    f.emit('mail.queued', id, { runId: f.run.id, attemptId: undefined });
  }
  await flush();
  await f.advance(10);
  const todos = new Map(reminders.list().items.map(({ id }) => [reminders.show(id).deliveryId, id]));
  assert.equal(todos.size, 3);
  const noticesBeforeClose = f.sent.length;
  reminders.close();

  const taker = { kind: 'orca' };
  f.core.markAsRead(['legacy'], taker);
  const take = f.core.takeMailboxDelivery({ runId: f.run.id, mailboxHandle, consumerGeneration: f.run.consumer_generation, limit: 1, taker });
  assert.deepEqual(take.messages.map(({ id }) => id), ['taken']);
  reminders = f.open();
  reminders.bind(key);
  await flush();
  assert.equal(reminders.show(todos.get('legacy')).status, 'done');
  assert.equal(reminders.show(todos.get('taken')).status, 'done');
  assert.equal(reminders.show(todos.get('unread')).status, 'open');
  await f.advance(5);
  const notices = f.sent.slice(noticesBeforeClose);
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /unread/);
  assert.doesNotMatch(notices[0].text, /legacy|taken/);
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
  f.emit('mail.accepted', 'work', { attemptId: receipt.inputId });
  f.row('running', { currentTurn });
  await flush();
  f.emit('turn.started', 'work', { attemptId: receipt.inputId, ...receipt });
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
  f.emit('turn.completed', 'work', { attemptId: receipt.inputId });
  await flush();
  assert.equal(reminders.show(todo.id).status, 'done');
  unbind();
  assert.deepEqual(f.errors, []);
});

function claim(f, taskId, target = key, retryOf) {
  return f.core.createDispatchContext({ taskId, target, creator: { kind: 'system' }, maxDepth: 2, retryOf });
}

function report(f, dispatch, outcome = 'succeeded', callerEvidence = key) {
  return f.core.settleWorkerReport({ taskId: dispatch.task_id, dispatchId: dispatch.id, outcome,
    result: outcome === 'succeeded' ? '交付结果' : '工具报错', callerEvidence });
}

test('invariant [idempotency] 派发和原生监视合并同一工作回合，人工回合仍单独提醒', async t => {
  const f = fixture(t, { workingMs: 1, ownerFor: () => from, incidents: { escalation: () => [] } });
  const { core, run } = f;
  const { dispatch } = core.createStartingWorkerDispatch({ taskSpec: '派发任务', taskRunId: run.id, target: key,
    creator: { kind: 'system' }, maxDepth: 1, startOptions: { inputId: 'assigned-turn' } });
  let oa = f.open();
  oa.bind(key);
  f.row('running', { currentTurn: { inputId: 'assigned-turn', sinceSeq: 1 } });
  core.markWorkerDispatchReady(dispatch.id);
  await flush();
  const startedAt = core.events.read().find(event => event.type === 'dispatch.started').at;
  await f.advance(Math.max(1, startedAt - Date.now() + 1));
  const [todo] = oa.list().items;
  assert.deepEqual(oa.list().items.map(item => item.type), ['dispatch-working']);
  assert.equal(oa.show(todo.id).evidence.inputId, 'assigned-turn');
  assert.equal(oa.incidents.list().length, 1);
  assert.equal(f.sent.length, 1);
  oa.close();
  oa = f.open();
  const resumed = { ...key, openId: 'resumed' };
  // Simulate the core's verified reassociation of the same live Dispatch.
  core.db.prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?').run(resumed.openId, dispatch.id);
  oa.bind(resumed);
  f.row('running', { openId: resumed.openId, currentTurn: { inputId: 'assigned-turn', sinceSeq: 2 } });
  await f.advance(1);
  assert.deepEqual(oa.list().items.map(item => item.id), [todo.id]);
  assert.equal(oa.show(todo.id).pausedReason, undefined);
  assert.equal(oa.incidents.list().length, 1);
  assert.equal(f.sent.length, 1);
  assert.equal(report(f, dispatch, 'succeeded', resumed).action, 'settled');
  f.row('running', { openId: resumed.openId, currentTurn: { inputId: 'manual-turn', sinceSeq: 3 } });
  await f.advance(1);
  assert.equal(oa.show(todo.id).status, 'done');
  assert.deepEqual(oa.list().items.map(item => item.type), ['monitor-working']);
});

test('invariant [persistence] 启动补发问答与决策门，持久期限和精确结案', async t => {
  const f = fixture(t, { resultMs: 10, workingMs: 1_000_000, repeatMs: [] });
  const { core, run } = f;
  const task = core.createTask({ runId: run.id, spec: '等待决策' });
  const dispatch = claim(f, core.createTask({ runId: run.id, spec: '等待答复' }).id);
  const { question } = core.createQuestion({ runId: run.id, dispatchId: dispatch.id,
    askerHandle: dispatch.assignee_handle, consumerGeneration: dispatch.consumer_generation, question: '是否继续？' });
  const gate = core.createGate({ taskId: task.id, question: '是否发布？' });
  let reminders = f.open();
  await flush();
  const stages = () => reminders.list().items.map(todo => reminders.show(todo.id));
  assert.deepEqual(stages().map(todo => todo.type).sort(), ['gate-waiting', 'question-waiting']);
  const before = stages().map(({ id, dueAt }) => [id, dueAt]);
  reminders.close();
  reminders = f.open();
  await flush();
  assert.deepEqual(stages().map(({ id, dueAt }) => [id, dueAt]), before);
  core.resolveGate(gate.id, '同意');
  await flush();
  assert.deepEqual(stages().map(todo => todo.type), ['question-waiting']);
  assert.throws(() => core.answerQuestion({ runId: run.id, messageId: question.message_id,
    consumerGeneration: run.consumer_generation + 1, body: '错代次' }), { code: 'consumer_fenced' });
  core.answerQuestion({ runId: run.id, messageId: question.message_id,
    consumerGeneration: run.consumer_generation, body: '继续' });
  await flush();
  assert.equal(reminders.list().count, 0);
  assert.equal(reminders.history().count, 2);
  assert.deepEqual(f.errors, []);
});

test('工作代次未知时跨重启暂停，同代证据沿用原期限，异代终态不能结案', async t => {
  const f = fixture(t, { workingMs: 1, escalateTo: address('escalation'), escalateMs: 20 });
  let reminders = f.open();
  reminders.bind(key);
  f.row('idle');
  f.emit('turn.started', 'job');
  await flush();
  await f.advance(1);
  const [todo] = reminders.list().items;
  reminders.close();
  reminders = f.open();
  reminders.bind({ ...key, openId: 'other' });
  f.row('idle', { openId: 'other' });
  await f.advance(25);
  assert.equal(reminders.show(todo.id).pausedReason, '等待当前会话代次');
  assert.equal(reminders.show(todo.id).dueAt, start + 1);
  f.emit('turn.completed', 'job', { openId: 'other' });
  await flush();
  assert.equal(reminders.show(todo.id).status, 'open');
  reminders.bind(key);
  f.row('idle');
  await flush();
  assert.equal(reminders.show(todo.id).escalatedAt, Date.now());
  f.emit('turn.completed', 'job');
  await flush();
  assert.equal(reminders.show(todo.id).status, 'done');
  assert.deepEqual(f.errors, []);
});

const cardInput = { id: 'CARD-1', title: '交付初稿', taskPath: 'tasks/CARD-1/TASK.md', owner: from };
test('放弃与两种派发认领互斥，依赖任务继续等待', t => {
  const f = fixture(t, { cards: {} });
  const { core, run } = f;
  const { cards } = f.open();
  cards.add({ ...cardInput, runId: run.id });
  const taskId = cardInput.id;
  const dependent = core.createTask({ runId: run.id, spec: '下游', deps: [taskId] });
  const params = { taskId, target: key, creator: { kind: 'system' }, maxDepth: 2, startOptions: {} };
  const { dispatch } = core.createStartingWorkerDispatch(params);
  assert.throws(() => cards.close(taskId, 'dropped', from), { code: 'task_not_startable' });
  assert.equal(cards.show(taskId).closeReason, null);
  core.failWorkerStart(dispatch.id, 'confirmed_failure', '未写入');
  assert.equal(cards.close(taskId, 'dropped', from).closeReason, 'dropped');
  assert.equal(core.getTask(taskId).result, 'dropped');
  assert.equal(core.getTask(dependent.id).status, 'pending');
  assert.throws(() => claim(f, taskId, key, dispatch.id), /scheduling has been revoked/);
  assert.throws(() => core.createStartingWorkerDispatch({ ...params, retryOf: dispatch.id }), /scheduling has been revoked/);
  assert.equal(core.getDispatchContext(taskId).id, dispatch.id);
});

test('旧库中的放弃记录撤销待派任务，仍在途的卡恢复开放', t => {
  const f = fixture(t, { cards: {} });
  const { core, run } = f;
  const oa = f.open();
  for (const id of ['legacy-ready', 'legacy-active']) oa.cards.add({ ...cardInput, id, runId: run.id });
  claim(f, 'legacy-active');
  core.db.exec("UPDATE oa_task_cards SET close_reason = 'dropped'");
  oa.close();
  const { cards } = f.open();
  assert.equal(core.getTask('legacy-ready').result, 'dropped');
  assert.equal(cards.show('legacy-ready').state, 'closed');
  assert.equal(cards.show('legacy-active').state, 'active');
  assert.throws(() => cards.close('legacy-active', 'dropped', cardInput.owner), { code: 'task_not_startable' });
});

test('卡状态投影当前 Task/Dispatch，负责人只验收当前有效结果，旧派发迟答不推进', async t => {
  const f = fixture(t, { cards: {}, incidents: incidentOptions });
  const { cards, incidents } = f.open();
  const card = () => cards.show(cardInput.id);
  assert.equal(cards.add({ ...cardInput, runId: f.run.id }).state, 'open');
  assert.throws(() => cards.add({ ...cardInput, runId: f.run.id }), /ID 已存在/);
  const old = claim(f, cardInput.id);
  assert.equal(card().state, 'active');
  assert.throws(() => cards.close(cardInput.id, 'accepted', from), /负责人/);
  assert.equal(report(f, old, 'failed').action, 'settled');
  await flush();
  assert.deepEqual(incidents.list().map(incident => incident.kind), ['dispatch-failed']);
  const current = claim(f, cardInput.id, key, old.id);
  assert.equal(report(f, old).code, 'stale_dispatch');
  f.emit('turn.completed', 'old-mail', { taskId: cardInput.id, dispatchId: old.id });
  await flush();
  assert.equal(card().state, 'active');
  assert.equal(incidents.list()[0].state, 'resolved');
  assert.equal(report(f, current).action, 'settled');
  assert.equal(card().state, 'review');
  assert.equal(cards.note(cardInput.id, '验收中').note, '验收中');
  assert.throws(() => cards.close(cardInput.id, 'accepted', to), /负责人/);
  assert.equal(cards.close(cardInput.id, 'accepted', from).closeReason, 'accepted');
  assert.equal(cards.show(cardInput.id).taskPath, cardInput.taskPath);
  assert.equal(cards.list(), '');
  assert.deepEqual(f.errors, []);
});

test('任务卡验收和无活动 SLA 独立计时，结案关闭两个待办', async t => {
  const f = fixture(t, { cards: { reviewMs: 1, forgottenMs: 10 }, repeatMs: [] });
  const reminders = f.open();
  const { cards } = reminders;
  cards.add({ ...cardInput, runId: f.run.id });
  assert.equal(report(f, claim(f, cardInput.id)).action, 'settled');
  await flush();
  await f.advance(1);
  assert.deepEqual(reminders.list().items.map(todo => todo.type), ['card-review']);
  await f.advance(9);
  assert.deepEqual(reminders.list().items.map(todo => todo.type), ['card-review', 'card-forgotten']);
  assert.equal(cards.close(cardInput.id, 'dropped', from).closeReason, 'dropped');
  await flush();
  assert.equal(reminders.list().count, 0);
  assert.equal(reminders.history().count, 2);
});

test('开放卡清单按十行分页，文本和 JSON 都小于 1 KiB', t => {
  const f = fixture(t, { cards: {} });
  const { cards } = f.open();
  for (let index = 0; index < 11; index++) {
    cards.add({ ...cardInput, runId: f.run.id, id: `CARD-${index}`, title: '长标题\n声'.repeat(50) + '\x1b' });
  }
  cards.close('CARD-10', 'dropped', from);
  const listing = cards.list();
  const json = cards.list({ json: true });
  assert(Buffer.byteLength(listing) <= 1024);
  assert(Buffer.byteLength(JSON.stringify(json)) <= 1024);
  assert.equal(listing.split('\n').length, 10);
  assert.equal(cards.list({ offset: 10 }), '');
  assert.deepEqual(json, { count: 10, ids: Array.from({ length: 10 }, (_, i) => `CARD-${i}`) });
  assert.equal(cards.show('CARD-0').taskPath, cardInput.taskPath);
});
