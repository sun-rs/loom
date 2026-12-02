import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAgentReminders } from '../index.mjs';

const start = 1_800_000_000_000;
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const directory = mkdtempSync(join(tmpdir(), 'agent-reminders-test-'));
  const listeners = new Set();
  const records = new Map();
  const sent = [];
  const events = [];
  const errors = [];
  const state = {
    subscribe(listener) {
      listeners.add(listener);
      listener({ type: 'snapshot', rows: [] });
      return () => listeners.delete(listener);
    },
  };
  const delivery = {
    send(message) {
      if (!records.has(message.id)) {
        sent.push(message);
        records.set(message.id, { ...message, status: 'queued' });
      }
      return records.get(message.id);
    },
    query(filter) {
      return [...records.values()].filter(record =>
        Object.entries(filter).every(([key, value]) => record[key] === value));
    },
  };
  let service;
  function open() {
    service = createAgentReminders({ directory, state, delivery, onEvent: event => events.push(event),
      onError: error => errors.push(error), ...options });
    return service;
  }
  t.after(() => {
    service?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const publish = event => { for (const listener of listeners) listener(event); };
  return { open, delivery, records, sent, events, errors, publish,
    row(address, state, fields = {}) {
      publish({ type: 'status', row: { source: 'hc', address, state, turn: 1, since: Date.now(),
        observedAt: Date.now(), ...fields } });
    },
    async advance(ms) { t.mock.timers.tick(ms); await flush(); },
  };
}

test('预定到期后只发一条独立消息，相同期限的事项按负责人合并', async t => {
  const f = fixture(t);
  const reminders = f.open();
  const first = reminders.add({ owner: 't1', subject: '检查构建', delayMs: 120_000 });
  const same = reminders.add({ owner: 't1', subject: '检查构建', delayMs: 140_000 });
  const second = reminders.add({ owner: 't1', subject: '等待裁决', delayMs: 120_000 });
  reminders.add({ owner: 't2', subject: '提交测试报告', dueAt: start + 120_000 });
  assert.equal(first.id, same.id);
  assert.equal(same.count, 2);
  assert.equal(same.dueAt, first.dueAt);
  await flush();
  await f.advance(119_999);
  assert.equal(f.sent.length, 0);
  await f.advance(1);
  assert.equal(f.sent.length, 2);
  const [merged] = f.sent.filter(message => message.target === 't1');
  assert.match(merged.text, /待办到期（2 条）\n.*检查构建\n.*等待裁决/);
  assert.equal(f.events.filter(e => e.type === 'due').length, 3);
  const ids = f.events.filter(e => e.type === 'reminded' && e.deliveryId === merged.id).map(e => e.id);
  assert.deepEqual(ids, [first.id, second.id]);
});

test('按退避间隔重发，到次数后只升级一次', async t => {
  const f = fixture(t, { repeatMs: [15, 30, 60], escalateAfterMs: 70, escalation: { t1: 't9' } });
  const reminders = f.open();
  const todo = reminders.add({ owner: 't1', subject: '等待', delayMs: 0 });
  await flush();
  for (const [index, delay] of [15, 30, 60, 70].entries()) {
    await f.advance(delay - 1);
    assert.equal(f.sent.length, index + 1);
    await f.advance(1);
    assert.equal(f.sent.length, index + 2);
  }
  assert.deepEqual(f.sent.map(message => message.target), ['t1', 't1', 't1', 't1', 't9']);
  assert.match(f.sent.at(-1).text, /升级 t1/);
  assert.equal(reminders.show(todo.id).escalatedTo, 't9');
  assert.equal(f.events.filter(event => event.type === 'escalated').length, 1);
  await f.advance(100_000);
  assert.equal(f.sent.length, 5);
});

test('invariant [persistence] 递增退避和硬上限跨重启，静默事项仍可见', async t => {
  const f = fixture(t, { repeatMs: [10, 30, 90], maxReminders: { scheduled: 3 }, escalation: { t1: 't9' } });
  let reminders = f.open();
  const { id } = reminders.add({ owner: 't1', subject: '退避验证', delayMs: 0 });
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
  assert.deepEqual(f.sent.map(message => message.target), ['t1', 't1', 't1']);
  assert.equal(reminders.show(id).reminders, 3);
  assert.equal(reminders.show(id).nextReminderAt, null);
  assert.equal(reminders.list().items[0].silenceReason, 'max-reminders');
  assert.equal(reminders.show(id).silencedAt, start + 40);
});

test('额度暂停衍生的长排队与结果等待各自首报，重置前等待并在第二次后静默', async t => {
  let pause = { resetsAt: start + 100, owner: 't3' };
  const f = fixture(t, { repeatMs: [10, 30, 90], resultMs: 5, queueCheckMs: 10,
    quotaFor: target => target === 't2' ? pause : null });
  const reminders = f.open();
  f.records.set('queued', { id: 'queued', target: 't2', sender: 't1', status: 'queued' });
  reminders.onDeliveryEvent({ type: 'long-queue', target: 't2', eventId: 1 });
  const result = { id: 'result:r', target: 't2', sender: 't1', status: 'delivered',
    deliveredAt: start, attempts: [{ sentAt: start, baseline: { source: 'hc', turn: 1 } }] };
  reminders.onDeliveryEvent({ type: 'delivered', record: result, eventId: 2 });
  f.row('t2', 'error', { kind: 'quota', turn: 2 });
  await flush();
  await f.advance(5);
  assert.equal(f.sent.length, 2);
  for (const message of f.sent) {
    assert.equal(message.target, 't3');
    assert.match(message.text, /额度.*2027-01-15T08:00:00\.100Z/);
  }
  pause = { ...pause, resetsAt: start + 120 };
  reminders.refreshQuota();
  await flush();
  await f.advance(114);
  assert.equal(f.sent.length, 2);
  await f.advance(1);
  assert.equal(f.sent.length, 3);
  await f.advance(200);
  assert.equal(f.sent.length, 3);
  assert.deepEqual(reminders.list().items.map(row => [row.type, row.silenceReason]),
    [['long-queue', 'max-reminders'], ['reply-waiting', 'max-reminders']]);
  pause = null;
  f.row('t2', 'done', { turn: 2 });
  await flush();
  assert.equal(reminders.list().count, 0);
});

test('放弃和长排队自动生成，同一事件回放不计数，不同事件合并', async t => {
  const f = fixture(t, { queueCheckMs: 25, repeatMs: [] });
  const reminders = f.open();
  const record = { id: 'p1', target: 't2', sender: 't1', status: 'abandoned' };
  const abandoned = { type: 'abandoned', eventId: 1, target: 't2', record };
  f.records.set(record.id, record);
  reminders.onDeliveryEvent(abandoned);
  reminders.onDeliveryEvent(abandoned);
  reminders.onDeliveryEvent({ ...abandoned, eventId: 2 });
  const todo = reminders.list().items[0];
  assert.equal(todo.owner, 't1');
  assert.equal(todo.count, 2);
  f.records.set('p2', { id: 'p2', target: 't2', sender: 't1', status: 'queued' });
  const queue = { type: 'long-queue', eventId: 3, target: 't2', count: 1, workingSince: start - 100 };
  reminders.onDeliveryEvent(queue);
  reminders.onDeliveryEvent({ ...queue, eventId: 4 });
  const queued = reminders.list().items.find(item => item.type === 'long-queue');
  assert.equal(queued.count, 2);
  assert.equal(reminders.show(queued.id).stageStartedAt, start - 100);
  await flush();
  assert.equal(f.sent.length, 1);
  // 提醒自己的失败和剩余队列不形成新的提醒。
  f.records.set('own', { ...f.sent[0], id: f.sent[0].id, target: 't2', status: 'queued' });
  reminders.onDeliveryEvent({ type: 'abandoned', eventId: 5, record: f.sent[0] });
  f.records.get('p2').status = 'pending';
  await f.advance(25);
  assert.equal(reminders.show(queued.id).reason, '原消息队列已清');
  f.records.get('p1').status = 'delivered';
  reminders.onDeliveryEvent({ type: 'delivered', eventId: 6, record: f.records.get('p1') });
  assert.equal(reminders.show(todo.id).reason, '原投递已送达');
  assert.equal(reminders.list().count, 0);
});

test('按阻塞类型的阈值与起点创建，断线保留，解除自动结案', async t => {
  const f = fixture(t, { blockedMs: { permission: 20, question: 30, auth: 40 },
    ownerFor: source => source.type === 'blocked' ? 't9' : undefined, repeatMs: [] });
  const reminders = f.open();
  f.row('t7', 'blocked', { kind: 'permission' });
  f.row('t8', 'blocked', { kind: 'question' });
  f.row('t9', 'blocked', { kind: 'auth' });
  await flush();
  await f.advance(19);
  assert.equal(reminders.list().count, 0);
  await f.advance(1);
  assert.equal(reminders.list().count, 1);
  const [permission] = reminders.list().items;
  assert.equal(permission.owner, 't9');
  assert.equal(reminders.show(permission.id).stageStartedAt, start);
  f.row('t7', 'blocked', { kind: 'permission' });
  assert.equal(reminders.show(permission.id).count, 1);
  await f.advance(10);
  assert.equal(reminders.list().count, 2);
  await f.advance(10);
  assert.equal(reminders.list().count, 3);
  f.publish({ type: 'disconnected', source: 'hc' });
  assert.equal(reminders.list().count, 3);
  f.row('t7', 'working');
  assert.equal(reminders.show(permission.id).reason, '原阻塞已解除');
  f.publish({ type: 'removed', address: 't8' });
  assert.equal(reminders.history().count, 2);
});

test('已送达结果等到收件回合完成才起算，再有活动自动结案', async t => {
  const f = fixture(t, { resultMs: 20, repeatMs: [] });
  const reminders = f.open();
  const result = { id: 'result:r', status: 'delivered', sender: 't1', target: 't2',
    deliveredAt: start, attempts: [{ sentAt: start, baseline: { source: 'hc', turn: 1 } }] };
  f.row('t2', 'working', { turn: 1 });
  reminders.onDeliveryEvent({ type: 'delivered', eventId: 1, record: result });
  await flush();
  await f.advance(40);
  assert.equal(reminders.list().count, 0);
  f.row('t2', 'done', { turn: 1 });
  f.row('t2', 'done', { turn: 2 });
  await flush();
  await f.advance(19);
  assert.equal(reminders.list().count, 0);
  await f.advance(1);
  const [todo] = reminders.list().items;
  assert.equal(todo.type, 'reply-waiting');
  assert.equal(todo.owner, 't2');
  f.row('t2', 'working', { turn: 2 });
  f.row('t2', 'done', { turn: 3 });
  assert.equal(reminders.list().count, 0);
  assert.match(reminders.show(todo.id).reason, /接收方已恢复活动/);
});

test('单独的回复事件不算送达，原文匹配的反向投递可被识别', async t => {
  const f = fixture(t, { resultMs: 20 });
  const reminders = f.open();
  const request = { id: 'request', sender: 't1', target: 't2', queuedAt: start, status: 'delivered',
    reply: { text: '结果已交' } };
  f.records.set(request.id, request);
  reminders.onDeliveryEvent({ type: 'reply', eventId: 1, record: request });
  await flush();
  await f.advance(30);
  assert.equal(reminders.list().count, 0);
  const result = { id: 'reverse', sender: 't2', target: 't1', text: request.reply.text,
    status: 'delivered', queuedAt: Date.now(), deliveredAt: Date.now(),
    attempts: [{ sentAt: Date.now(), baseline: { source: 'hc', turn: 2 } }] };
  f.records.set(result.id, result);
  reminders.onDeliveryEvent({ type: 'delivered', eventId: 2, record: result });
  f.row('t1', 'done', { turn: 3 });
  await flush();
  await f.advance(20);
  assert.equal(reminders.list().items[0].type, 'reply-waiting');
});

test('重启保留待办、结案历史和退避位置', async t => {
  const f = fixture(t, { repeatMs: [20], sendRetryMs: 10 });
  let reminders = f.open();
  const pending = reminders.add({ owner: 't1', subject: '未来', delayMs: 10 });
  const finished = reminders.add({ owner: 't1', subject: '已处理', delayMs: 0 });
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
  const todo = reminders.add({ owner: 't1', subject: '一次即可', delayMs: 0 });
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
    const todo = reminders.add({ owner: 't1', subject: `${i} ${long}`, delayMs: 500 });
    if (i < 10) reminders.done(todo.id, '完成');
  }
  const view = reminders.list();
  assert.deepEqual(Object.keys(view), ['count', 'overdue', 'items']);
  assert.equal(view.count, 10);
  assert.equal(view.items.length, 8);
  assert(Buffer.byteLength(JSON.stringify(view)) < 2_200);
  assert.equal(reminders.list({ limit: 0 }).items.length, 0);
  assert.equal(reminders.list({ offset: 8 }).items.length, 2);
  assert(reminders.show(view.items[0].id).subject.length > 3_000);
  assert.equal(reminders.history().count, 10);
});

const projectRoles = { leader: 't1', auditor: 't2', super: 't3' };
const monitorOptions = { repeatMs: [], monitor: {
  shortMs: 15, replyWaitMs: 5, workingMs: 50, escalateMs: 10,
  roles: () => projectRoles,
} };

function startWork(f, service, target = 't1', turn = 2, fields = {}) {
  f.row(target, 'working', { project: 'field', turn, ...fields });
  const basis = { address: target, source: 'hc', project: 'field', turn, state: 'working',
    since: Date.now(), observedAt: Date.now(), ...fields };
  const record = { id: target + '-' + turn, sender: 't9', target, status: 'delivered',
    deliveredAt: Date.now(), attempts: [{ inputId: target + '-' + turn, advance: basis }] };
  f.records.set(record.id, record);
  service.onDeliveryEvent({ type: 'delivered', target, record });
  return record;
}

for (const [state, kind, targets] of [
  ['error', 'runtime', ['t2', 't3']],
  ['done', undefined, ['t2']],
  ['error', 'quota', ['t2', 't3']],
  ['blocked', 'auth', ['t2', 't3']],
]) test(`送达后短回合 ${state} ${kind ?? '无回复'}按项目路由`, async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  startWork(f, service);
  await f.advance(4);
  f.row('t1', state, { project: 'field', kind, turn: 2 });
  await flush();
  await f.advance(5);
  assert.deepEqual(f.sent.map(x => x.target).sort(), targets);
  assert.equal(f.errors.length, 0);
});

for (const [source, role] of [['hc', 'leader'], ['oar', 'auditor']]) {
  test(`invariant [persistence] ${source} ${role} 404 持续期间各通知一次，恢复后结案`, async t => {
    const recorded = JSON.parse(readFileSync(new URL('./fixtures/pilot-cell-agy-404.json', import.meta.url)));
    const f = fixture(t, { ...monitorOptions, monitor: { ...monitorOptions.monitor, shortMs: 8_000 } });
    const target = projectRoles[role];
    const recipient = role === 'leader' ? projectRoles.auditor : projectRoles.leader;
    const project = 'field';
    const publish = (state, fields) => f.row(target, state, { source, project, cli: 'agy', ...fields });
    let service = f.open();
    publish('idle');
    publish('working');
    await f.advance(9_000);
    const since = Date.now();
    publish('error', { kind: null, since });
    for (const [index, at] of recorded.queuedAt.entries()) {
      const queuedAt = since + at - recorded.lastKnownDoneAt;
      await f.advance(queuedAt - Date.now());
      const id = 'queued-' + index;
      f.records.set(id, { id, target, queuedAt, status: 'queued' });
      if (index === 0) {
        await f.advance(120_000 - (Date.now() - since) - 1);
        assert.deepEqual(f.sent, []);
        await f.advance(1);
        assert.deepEqual(f.sent.map(row => row.target).sort(), [recipient, projectRoles.super]);
      }
    }
    service.close();
    service = f.open();
    publish('error', { kind: null, since });
    await f.advance(recorded.recoveredAt - recorded.lastKnownDoneAt - (Date.now() - since));
    assert.equal(f.sent.length, 2);
    assert.equal(service.list().count, 2);
    publish('idle');
    await flush();
    assert.equal(service.list().count, 0);
    assert.deepEqual(service.history().items.map(row => [row.owner, row.reminders]).sort(),
      [[recipient, 1], [projectRoles.super, 1]]);
  });
}

test('短回合在回复观察窗口内收到原生回复时不告警', async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  const record = startWork(f, service);
  await f.advance(4);
  f.row('t1', 'idle', { project: 'field', turn: 2 });
  record.reply = { text: 'DONE' };
  service.onDeliveryEvent({ type: 'reply', target: 't1', record });
  await f.advance(5);
  assert.deepEqual(f.sent, []);
});

test('working 超时先提醒本人，超过升级期限后提醒另一位高级角色，恢复后结案', async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  startWork(f, service, 't2');
  await flush();
  await f.advance(49);
  assert.deepEqual(f.sent, []);
  await f.advance(1);
  assert.deepEqual(f.sent.map(x => x.target), ['t2']);
  await f.advance(10);
  assert.deepEqual(f.sent.map(x => x.target), ['t2', 't1']);
  f.row('t2', 'done', { project: 'field', turn: 2 });
  await flush();
  assert.equal(service.history().items.some(x => x.type === 'monitor-working'), true);
});

test('invariant [persistence] 队头先提醒本人，重启后升级 Auditor 与 Super，原投递完成时结案', async t => {
  const f = fixture(t, monitorOptions);
  let service = f.open();
  const record = { id: 'held', sender: 't9', target: 't1', status: 'queued', queuedAt: start - 50 };
  f.records.set(record.id, record);
  const event = { type: 'held-queue', project: 'field', at: start, state: null, record };
  service.onDeliveryEvent(event);
  await flush();
  assert.deepEqual(f.sent.map(x => x.target), ['t1']);
  service.close();
  service = f.open();
  service.onDeliveryEvent(event);
  await f.advance(9);
  assert.equal(f.sent.length, 1);
  await f.advance(1);
  assert.deepEqual(f.sent.map(x => x.target).sort(), ['t1', 't2', 't3']);
  record.status = 'delivered';
  service.onDeliveryEvent({ type: 'delivered', record });
  await flush();
  assert.equal(service.list().count, 0);
});

test('Leader 与 Auditor 同时出错改送 Super', async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  startWork(f, service, 't1');
  startWork(f, service, 't2');
  f.row('t1', 'error', { project: 'field', turn: 2 });
  f.row('t2', 'error', { project: 'field', turn: 2 });
  await flush();
  assert.deepEqual(f.sent.map(x => x.target), ['t3']);
});

test('两位高级角色先后短回合无回复且仍然空闲时通知 Super', async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  startWork(f, service, 't1');
  startWork(f, service, 't2');
  await f.advance(3);
  f.row('t1', 'done', { project: 'field', turn: 2 });
  await flush();
  await f.advance(5);
  assert.deepEqual(f.sent.map(x => x.target), ['t2']);
  f.row('t2', 'idle', { project: 'field', turn: 2 });
  await flush();
  await f.advance(5);
  assert.deepEqual(f.sent.map(x => x.target), ['t2', 't3']);
  f.row('t1', 'working', { project: 'field', turn: 3 });
  await flush();
  assert.deepEqual(f.sent.map(x => x.target), ['t2', 't3']);
});

test('两位高级角色都工作超时时保留各自首次提醒，交 Super 接手', async t => {
  const f = fixture(t, monitorOptions);
  const service = f.open();
  startWork(f, service, 't1');
  startWork(f, service, 't2');
  await flush();
  await f.advance(50);
  assert.deepEqual(f.sent.map(x => x.target).sort(), ['t1', 't2', 't3']);
  await f.advance(10);
  assert.equal(f.sent.length, 3);
});

test('同一 provider 在一个项目的两位角色同时停止时通知该项目 Super', async t => {
  const f = fixture(t, { ...monitorOptions, monitor: { ...monitorOptions.monitor,
    roles: project => project === 'field' ? projectRoles : { super: 't8' },
  } });
  const service = f.open();
  startWork(f, service, 't1', 2, { cli: 'codex' });
  startWork(f, service, 't4', 2, { cli: 'codex' });
  f.row('t6', 'working', { project: 'other', cli: 'codex', turn: 2 });
  await f.advance(monitorOptions.monitor.shortMs + 1);
  f.row('t1', 'error', { project: 'field', cli: 'codex', turn: 2 });
  f.row('t4', 'error', { project: 'field', cli: 'codex', turn: 2 });
  await flush();
  const alerts = service.list().items;
  assert.equal(alerts.find(row => row.type === 'monitor-provider')?.owner, 't3');
  assert.deepEqual(f.sent.map(x => x.target), ['t3']);
});
