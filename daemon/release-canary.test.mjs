import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runtimeDirectory } from '../cli/project.mjs';
import { eventPath, writeState } from './io.mjs';
import { activeReleaseFile, upgradeFile } from './release.mjs';

function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'lcan-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(runtimeDirectory(project), { recursive: true });
  const id = randomUUID();
  const current = { root: '/previous' };
  const target = { root: '/candidate' };
  const upgrade = { id, phase: 'switching', current, target };
  const commit = () => {
    const state = { ...upgrade, phase: 'committed', finishedAt: Date.now() };
    writeState(activeReleaseFile(project), JSON.stringify({ upgradeId: id, current: target, previous: current }));
    writeState(upgradeFile(project), JSON.stringify(state));
    return state;
  };
  return { project, id, upgrade, commit };
}

test('a committed upgrade runs its durable canary with no initiating CLI', async t => {
  const { createReleaseCanary, readReleaseCanary, stageReleaseCanary } = await import('./release-canary.mjs');
  const f = fixture(t);
  stageReleaseCanary(f.project, f.upgrade);
  assert.equal(readReleaseCanary(f.project, f.id).status, 'pending');
  const upgrade = f.commit();
  let attempts = 0;
  const daemon = createReleaseCanary(f.project, {
    async call(command) {
      if (command === 'board') return { roles: [] };
      if (command === 'spawn') { attempts++; throw new Error('app-server exited 71'); }
      if (command === 'todo') return { todos: [], todo: { id: 'super-todo' } };
      assert.fail(command);
    },
    async rollback(id, attempt) {
      writeState(upgradeFile(f.project), JSON.stringify({ id: attempt, phase: 'committed', rollback: true, canaryUpgradeId: id }));
    },
  });
  daemon.activate(upgrade, f.id);
  await daemon.tick();
  assert.equal(attempts, 1);
  assert.equal(readReleaseCanary(f.project, f.id).todoId, 'super-todo');
});

test('daemon restart resumes failed canary rollback and preserves a single Super todo', async t => {
  const { createReleaseCanary, readReleaseCanary, stageReleaseCanary } = await import('./release-canary.mjs');
  const f = fixture(t);
  stageReleaseCanary(f.project, f.upgrade);
  const upgrade = f.commit();
  let todoAdds = 0;
  let rollbackId;
  let interruptSpawn;
  let sawSpawn;
  const started = new Promise(resolve => { sawSpawn = resolve; });
  const interrupted = new Promise((resolve, reject) => { interruptSpawn = reject; });
  const call = async (command, args) => {
    if (command === 'board') return { roles: [] };
    if (command === 'spawn') {
      sawSpawn();
      return interrupted;
    }
    if (command === 'todo' && args.action === 'list') return { todos: [] };
    if (command === 'todo' && args.action === 'add') {
      todoAdds++;
      assert.equal(args.owner, 'super');
      return { todo: { id: 'super-todo' } };
    }
    assert.fail(command);
  };
  const first = createReleaseCanary(f.project, { call, async rollback() { assert.fail('Stopped daemon attempted rollback'); } });
  first.activate(upgrade, f.id);
  const inFlight = first.tick();
  await started;
  first.close();
  interruptSpawn(new Error('daemon interrupted'));
  await inFlight;
  assert.equal(readReleaseCanary(f.project, f.id).status, 'running');

  const second = createReleaseCanary(f.project, { call, async rollback(id, attempt) {
    assert.equal(id, f.id);
    rollbackId = attempt;
    throw new Error('first rollback attempt interrupted');
  }, report() {} });
  second.activate(upgrade, f.id);
  await second.tick();
  assert.equal(readReleaseCanary(f.project, f.id).status, 'failed');
  second.close();
  const next = createReleaseCanary(f.project, { call, async rollback(id, attempt) {
    assert.equal(id, f.id);
    assert.equal(attempt, rollbackId);
    writeState(upgradeFile(f.project), JSON.stringify({ id: attempt, phase: 'committed', rollback: true, canaryUpgradeId: id }));
  } });
  next.activate(upgrade, f.id);
  await next.tick();
  assert.equal(todoAdds, 1);
  assert.equal(readReleaseCanary(f.project, f.id).rollback.status, 'rolled-back');
});

test('a hanging Super todo cannot intercept a retry after the first rollback fails', async t => {
  const { createReleaseCanary, readReleaseCanary } = await import('./release-canary.mjs');
  const f = fixture(t);
  const upgrade = f.commit();
  const order = [];
  let alertStarted, releaseAlert;
  const sawAlert = new Promise(resolve => { alertStarted = resolve; });
  const blockedAlert = new Promise(resolve => { releaseAlert = resolve; });
  const daemon = createReleaseCanary(f.project, { report() {}, async call(command, args) {
    if (command === 'board') return { roles: [] };
    if (command === 'spawn') throw new Error('fixture probe failed');
    order.push(args.action);
    if (args.action === 'list') { alertStarted(); return blockedAlert; }
    return { todo: { id: 'super-todo' } };
  }, async rollback(id, attempt) {
    order.push('rollback');
    if (order.length === 1) throw new Error('transient rollback failure');
    writeState(upgradeFile(f.project), JSON.stringify({ id: attempt, phase: 'committed', rollback: true, canaryUpgradeId: id }));
  } });
  t.after(() => { daemon.close(); releaseAlert({ todos: [] }); });
  daemon.activate(upgrade, f.id);
  await Promise.race([daemon.tick(), sawAlert]);
  assert.deepEqual(order, ['rollback']);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 2_000);
  const retry = daemon.tick();
  await sawAlert;
  assert.deepEqual(order, ['rollback', 'rollback', 'list']);
  releaseAlert({ todos: [] });
  await retry;
  assert.equal(readReleaseCanary(f.project, f.id).todoId, 'super-todo');
});

for (const failingAction of ['list', 'add', 'missing receipt ID']) {
  test(`canary rolls back before Super todo ${failingAction} and recovers the alert after restart`, async t => {
    const { createReleaseCanary, finalizeCanaryRollback, readReleaseCanary } = await import('./release-canary.mjs');
    const f = fixture(t);
    const upgrade = f.commit();
    const order = [], todos = [], reports = [];
    let available = false;
    const call = async (command, args) => {
      if (command === 'board') return { roles: [] };
      if (command === 'spawn') throw new Error('fixture probe failed\n');
      order.push(args.action);
      if (args.action === 'add') {
        // The old daemon trims the subject and allocates a new ID on every add.
        todos.push({ id: 'super-todo-' + (todos.length + 1), kind: args.kind, subject: args.subject.trim() });
        if (!available && failingAction === 'missing receipt ID') return { todo: { subject: args.subject } };
      }
      if (!available && args.action === failingAction) throw new Error('fixture todo unavailable');
      return { todos, todo: todos.at(-1) };
    };
    let rollbackState;
    const first = createReleaseCanary(f.project, { call, report: message => reports.push(message),
      async rollback(id, attempt) {
        order.push('rollback');
        const failed = readReleaseCanary(f.project, id);
        assert.equal(failed.status, 'failed');
        assert.equal(failed.rollback.id, attempt);
        assert.equal(failed.alert.status, 'pending');
        rollbackState = { id: attempt, phase: 'committed', rollback: true, canaryUpgradeId: id };
        writeState(upgradeFile(f.project), JSON.stringify(rollbackState));
      },
    });
    first.activate(upgrade, f.id);
    await first.tick();
    first.close();
    assert.equal(order[0], 'rollback');
    assert.match(reports[0] ?? '', /alert.*(?:fixture todo unavailable|missing.*ID)/);
    const pending = readReleaseCanary(f.project, f.id);
    assert.equal(pending.alert.status, 'pending');
    assert.equal(pending.todoId, undefined);
    const extension = { origin: 'newer-writer' };
    writeState(join(runtimeDirectory(f.project), `release-canary-${f.id}.json`),
      JSON.stringify({ ...pending, alert: { ...pending.alert, extension } }));
    if (failingAction === 'missing receipt ID') {
      // The persisted subject can differ after a handoff while the canary ID stays fixed.
      todos[0].subject = todos[0].subject.replace('fixture probe failed', 'previous daemon diagnostic');
    }

    finalizeCanaryRollback(f.project, rollbackState);
    writeState(activeReleaseFile(f.project), JSON.stringify({
      upgradeId: rollbackState.id, current: upgrade.current, canaryUpgradeId: f.id,
    }));
    const restarted = { id: randomUUID(), phase: 'committed', restart: true };
    writeState(upgradeFile(f.project), JSON.stringify(restarted));
    available = true;
    const next = createReleaseCanary(f.project, { call, async rollback() { assert.fail('Rollback repeated'); } });
    next.activate(restarted, rollbackState.id, f.id);
    await next.tick();
    const recovered = readReleaseCanary(f.project, f.id);
    assert.equal(recovered.rollback.status, 'rolled-back');
    assert.equal(recovered.todoId, 'super-todo-1');
    assert.deepEqual(recovered.alert, { status: 'sent', extension });
    assert.equal(todos.length, 1);
  });
}

test('worker capacity waits for a seat and passes without rolling back a healthy release', async t => {
  const { createReleaseCanary, readReleaseCanary } = await import('./release-canary.mjs');
  const f = fixture(t);
  const upgrade = f.commit();
  const addr = 'oar-' + randomUUID();
  const deliveryId = randomUUID();
  const path = eventPath(f.project, addr);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ type: 'turn-end', inputIds: [deliveryId], outcome: { kind: 'completed' }, finalReply: 'OK' }) + '\n');
  let attempts = 0;
  const daemon = createReleaseCanary(f.project, {
    async call(command) {
      if (command === 'board') return { roles: [] };
      if (command === 'spawn') {
        if (++attempts === 1) throw Object.assign(new Error('all seats occupied'), { code: 'worker-capacity' });
        return { session: { addr, cli: 'codex', backend: 'headless' }, workerTier: 'sandbox', deliveryId };
      }
      if (command === 'activity-history') return { activity: { items: [{ summary: 'assistant', preview: 'OK', loomSeq: 2 }] } };
      assert.fail(command);
    },
    async rollback() { assert.fail('Healthy release rolled back'); },
  });
  daemon.activate(upgrade, f.id);
  await daemon.tick();
  assert.equal(attempts, 2);
  const canary = readReleaseCanary(f.project, f.id);
  assert.equal(canary.status, 'passed');
  assert.equal(canary.checks[0].historySeq, 2);
});
