import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from '../fixtures/test-process.mjs';
import { charterGoals, idleAlarmStatus, noticeReply, sessionProcessActivity } from './idle-alarm.mjs';
import { projectHealth } from './project-health.mjs';
import { createSupervisor } from './supervisor.mjs';
import { authorizeSocketCommand } from './socket-auth.mjs';
import { projectTodos } from './todos.mjs';

const minute = 60_000;
const start = Date.UTC(2026, 10, 27, 13, 2);
const project = '/fixture/project';
const decision = { type: 'needs-decision', project, id: 'decision-1', addr: 'leader', at: start, text: 'Choose a rollout.' };
const work = [{ kind: 'card', addr: 'leader', at: start }];
const status = (minutes, input = {}, timing) => idleAlarmStatus({
  project, at: start + minutes * minute, activityAt: start, work, ...input,
}, timing);

function sla(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'todo-sla-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.project', 'loomd'), { recursive: true });
  const clock = { now: start };
  const table = projectTodos(dir, () => clock.now);
  return (minutes, rows, pause) => {
    clock.now = start + minutes * minute;
    table.step(rows.map(item => ({ project, stage: 'pending', createdAt: start, ...item })), () => pause);
    return table.list();
  };
}

test('mechanical project stall routes at 30 and 120 minutes and a later activity starts a new episode', t => {
  assert.equal(status(29).severity, null);
  const warn = status(30);
  assert.equal(warn.lastProgressAt, start);
  assert.equal(warn.stalledMs, 30 * minute);
  const step = sla(t);
  const item = { id: 'card', kind: 'card-step', owner: 'leader', subject: 'card' };
  const routes = minutes => step(minutes, [item])[0].escalations.map(event => event.to);
  assert.deepEqual(routes(29), []);
  assert.deepEqual(routes(30), ['leader']);
  assert.deepEqual(routes(119), ['leader']);
  assert.deepEqual(routes(120), ['leader', 'super']);
  assert.deepEqual(routes(121), ['leader', 'super']);
  assert.equal(status(121, { activityAt: start + 120 * minute }).severity, null);
  assert.equal(status(151, { activityAt: start + 120 * minute }).severity, 'warning');
  assert.equal(status(5, {}, { warningMs: 5 * minute }).severity, 'warning');
});

test('parked projects show a reason and quota expiry releases the project alarm', t => {
  assert.equal(status(300, { work: [], completed: true }).reason, 'completed');
  assert.equal(status(300, { work: [] }).reason, 'no-open-work');
  const pause = { at: start, reason: 'Maintenance window' };
  assert.equal(status(300, { pause }).reason, 'paused');
  const step = sla(t);
  const item = { id: decision.id, kind: 'decision', owner: 'super', subject: decision.id };
  step(0, [item], 'project-paused');
  assert.deepEqual(step(300, [item], 'project-paused')[0].escalations, []);
  const sessions = [{ addr: 'leader', agent: { state: 'working' }, health: { status: 'quota-wait', retryAt: start + 180 * minute } }];
  assert.equal(status(179, { sessions }).reason, 'quota-reset');
  assert.equal(status(180, { sessions }).severity, 'urgent');
  const mixed = [...work, { kind: 'delivery', addr: 'auditor', at: start }];
  assert.equal(status(60, { sessions, work: mixed }).severity, 'warning');
  assert.equal(status(60, { sessions: [{ addr: 'leader', health: { status: 'quota-wait' } }] }).severity, 'warning');
});

test('startup-blocked pauses both SLA clocks until an owner blocker takes over', t => {
  const step = sla(t);
  const items = ['delivery', 'gate'].map(kind => ({ id: kind, kind, owner: 'auditor', subject: kind }));
  step(0, items, 'trust-dialog');
  const state = rows => rows.map(row => [row.overdue, row.waitingMs, row.escalations.map(event => event.to)]);
  const paused = [false, 0, []];
  assert.deepEqual(state(step(300, items, 'trust-dialog')), [paused, paused]);
  assert.deepEqual(state(step(300, items, 'quota-wait')), [paused, paused]);
  assert.deepEqual(state(step(540, items, 'quota-wait')), Array(2).fill([true, 0, ['super', 'user']]));
});

test('taking a decision leaves it pending; SLA levels are recorded once until the matched decision is resolved', t => {
  const taken = { ...decision, takenAt: start + minute, pushedAt: start, pushRoute: 'super' };
  const second = { ...decision, id: 'decision-2', at: start + 10 * minute };
  const input = { work: [], events: [taken, second] };
  assert.equal(status(29, input).pendingDecisions[0].waitingMs, 29 * minute);
  const step = sla(t);
  const items = [taken, second].map(event => ({
    id: event.id, subject: event.id, createdAt: event.at, owner: 'super', kind: 'decision',
  }));
  const reminded = rows => rows.filter(item => item.escalations.length).map(item => item.id);
  assert.deepEqual(reminded(step(29, items)), []);
  assert.deepEqual(reminded(step(30, items)), [taken.id]);
  assert.deepEqual(new Set(reminded(step(40, items))), new Set([taken.id, second.id]));
  const rows = step(60, [{ ...items[0], close: { at: start + 50 * minute, reason: 'decided' } }, items[1]]);
  assert.deepEqual(rows.find(item => item.id === second.id).escalations.map(event => event.to), ['super']);
  assert.equal(rows.find(item => item.id === taken.id).resolvedAt, start + 50 * minute);
});

test('only user waits actually reported to Super receive a reminder grace period', () => {
  const sessions = ['leader', 'auditor'].map(addr => ({ addr, waiting: true, agent: { state: 'working' } }));
  const notified = { ...decision, pushedAt: start + 10 * minute, pushRoute: 'external' };
  const other = { ...notified, id: 'prompt-2', type: 'target-awaiting-user', addr: 'auditor' };
  assert.equal(status(31, { sessions, events: [notified, other] }).reason, 'waiting-user');
  assert.equal(status(31, { sessions, events: [notified, { ...other, pushRoute: 'log' }] }).severity, 'warning');
  assert.equal(status(40, { sessions, events: [notified, other] }).severity, 'warning');
});

test('an exact Super envelope reply can resolve one decision but NOREPLY and combined envelopes cannot', () => {
  const body = { body: 'Use the first option.', at: start + minute, outcome: { kind: 'completed' } };
  const envelope = { target: { addr: 'super' }, projectEvents: [decision.id], received: { at: start }, completion: body };
  const pending = [{ id: decision.id }, { id: 'decision-2' }];
  const superOnly = addr => addr === 'super';
  assert.equal(noticeReply(envelope, pending, superOnly), decision.id);
  assert.equal(noticeReply({ ...envelope, projectEvents: [decision.id, 'decision-2'] }, pending, superOnly), undefined);
  assert.equal(noticeReply({ ...envelope, completion: { ...body, body: 'NOREPLY' } }, pending, superOnly), undefined);
  assert.equal(noticeReply({ ...envelope, target: { addr: 'auditor' } }, pending, superOnly), undefined);
});

test('chapter goals use checked items and ignore non-goals', () => {
  assert.deepEqual(charterGoals('## 目标\n- [x] A\n- [ ] B\n- C\n## 非目标\n- D'), { count: 3, open: 2 });
  assert.deepEqual(charterGoals('## Goals\n1. [X] Shipped'), { count: 1, open: 0 });
});

test('owned process samples count new descendants and CPU advancement without refreshing static workers', () => {
  const uid = process.getuid();
  const clock = { at: start };
  const root = { pid: 999, uid, started: 'root', ppid: 1, pgid: 999, cpuTime: '0:01' };
  const child = { pid: 1000, uid, started: 'child', ppid: root.pid, pgid: 999, cpuTime: '0:01' };
  const sampler = sessionProcessActivity(() => clock.at);
  const rows = [{ addr: 'leader', root: { pid: root.pid, identity: root } }];
  const table = values => new Map(values.map(row => [row.pid, row]));
  assert.deepEqual([...sampler.sample(rows, table([root]))], []);
  clock.at += minute;
  assert.deepEqual([...sampler.sample(rows, table([root, child]))], [['leader', clock.at]]);
  clock.at += minute;
  assert.deepEqual([...sampler.sample(rows, table([root, child]))], []);
  assert.deepEqual([...sampler.sample(rows, table([root, { ...child, cpuTime: '0:02' }]))], [['leader', clock.at]]);
});

test('the health snapshot gives displays normalized role states and actionable alerts in severity order', () => {
  const scopes = [status(120, { events: [decision] })];
  const health = projectHealth(scopes, {
    roles: [
      { project, addr: 's', role: 'super', state: 'busy' },
      { project, addr: 'leader', role: 'leader', health: { status: 'waiting-poll' } },
      { project, addr: 'a', role: 'auditor', health: { status: 'quota-wait', retryAt: start + 240 * minute } },
      { project, addr: 'w', role: 'worker', state: 'idle', lastResultTag: 'BLOCKED', task: 'T1' },
      { project, addr: 'idle', role: 'worker', state: 'idle' },
      { project, addr: 'out', role: 'leader', endedAt: start },
    ],
    events: [{ project, id: 'guard', type: 'needs-decision', reason: 'ccp-required', text: 'CCP required' }],
  });
  assert.deepEqual(health.roles.map(row => [row.addr, row.state]), [
    ['s', 'working'], ['leader', 'waiting-super'], ['a', 'quota-wait'], ['w', 'blocked'], ['out', 'exited'],
  ]);
  assert.equal(health.roles[2].retryAt, start + 240 * minute);
  assert.equal(health.projects[0].pendingCount, 1);
  assert.equal(health.alerts[0].kind, 'project-idle-urgent');
  assert.ok(health.alerts.find(row => row.kind === 'ccp-guard')?.action);
  assert.ok(health.alerts.find(row => row.kind === 'decision-overdue')?.action);
});

test('loomd persists pause, records SLA escalation and shares its fake-clock snapshot with board and status', async t => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'idle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, '.project', 'loomd'), { recursive: true });
  let clock = start;
  const desktop = [];
  const supervisor = createSupervisor(directory, { now: () => clock, report() {},
    externalNotification: async (_project, batch) => { desktop.push(...batch); } });
  t.after(() => supervisor.shutdown());
  await supervisor.handle('notifications', { decision: decision.text });
  await supervisor.tick();
  const [original] = (await supervisor.handle('notifications', {})).notifications;
  assert.equal(original.type, 'needs-decision');
  await supervisor.handle('notifications', { take: true }, undefined, { external: true });
  assert.throws(() => authorizeSocketCommand('pause', {}, { role: 'leader' }), { code: 'forbidden' });
  assert.throws(() => authorizeSocketCommand('notifications', { resolveDecision: original.id }, { role: 'leader' }), { code: 'forbidden' });
  await supervisor.handle('pause', { reason: 'maintenance' }, undefined, { external: true });
  clock += 31 * minute;
  await supervisor.tick();
  const paused = (await supervisor.handle('board', {})).health.projects[0];
  assert.equal(paused.reason, 'paused');
  assert.equal(paused.pendingDecisions[0].waitingMs, 31 * minute);
  const todo = async () => (await supervisor.handle('board', {})).todos.find(row => row.subject === original.id);
  assert.equal((await todo()).waitingMs, 0);
  assert.deepEqual((await todo()).escalations, []);
  await supervisor.handle('pause', { clear: true }, undefined, { external: true });
  await supervisor.tick();
  const snapshot = (await supervisor.handle('board', {})).health;
  assert.deepEqual((await supervisor.handle('status', {})).health, snapshot);
  assert.equal(snapshot.projects[0].severity, 'warning');
  assert.deepEqual((await todo()).escalations, []);
  clock = start + 61 * minute;
  await supervisor.tick();
  assert.deepEqual((await todo()).escalations.map(event => event.to), ['super']);
  clock = start + 151 * minute;
  await supervisor.tick();
  assert.deepEqual((await todo()).escalations.map(event => event.to), ['super', 'user']);
  await supervisor.handle('notifications', { resolveDecision: original.id, reason: 'Selected option A' }, undefined, { external: true });
  clock += 31 * minute;
  await supervisor.tick();
  assert.equal((await supervisor.handle('board', {})).health.projects[0].pendingCount, 0);
  assert.equal((await todo()).resolution, 'Selected option A');
  assert.deepEqual(desktop, []);
});
