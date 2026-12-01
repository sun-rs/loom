import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLifecycle, decideResume, formatRoster, planRecovery } from '../index.mjs';
import { fakePorts } from './fakes.mjs';

const card = { project: 'fixture', cardId: 'card-1' };
const worker = { project: 'fixture', role: 'worker', id: 'w1' };
const record = (identity, cwd, extra = {}) => ({ ...identity, startedAt: 100, resumable: true,
  session: { cli: 'codex', model: 'gpt-6.2-sol', cwd, channel: 'headless', sessionId: `native-${identity.id}`,
    launchId: `launch-${identity.id}`, oarId: `host-${identity.id}` }, ...extra });
const observation = (id, extra) => ({ address: `oar:host-${id}`, source: 'oar', cli: 'codex', state: 'idle',
  since: 200, observedAt: 900, ...extra });

async function fixture(t, extra = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'lifecycle-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ports = fakePorts();
  let time = 1000;
  const rosterPath = join(dir, 'roster.json');
  const config = { ...ports, rosterPath, clock: () => time, thresholds: { idleMs: 500, stateMaxAgeMs: 200,
    contextMaxAgeMs: 500, sweepMs: 5 }, ...extra };
  const create = options => {
    const lifecycle = createLifecycle({ ...config, ...options });
    t.after(() => lifecycle.dispose());
    return lifecycle;
  };
  const lifecycle = create();
  return { ...ports, lifecycle, create, rosterPath, dir, tick: next => { time = next; },
    record: (identity = worker, fields) => record(identity, dir, fields),
    detail: (instance = lifecycle) => instance.query({ detail: true }).items };
}

test('invariant [persistence] atomic roster reload, field allowlist and bounded status', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 11; i++) {
    const row = f.record({ ...worker, id: `worker-${i}-${'a'.repeat(160)}`, project: 'fixture'.repeat(20) },
      { cardId: 'card'.repeat(40), worktree: f.dir, effort: 'high' });
    row.session.account = 'discarded-account';
    await f.lifecycle.register(row);
  }
  const reopened = f.create();
  const page = reopened.query();
  assert.deepEqual(page, f.lifecycle.query());
  assert.equal(page.items.length, 10);
  assert.equal(page.nextOffset, 10);
  assert.equal(reopened.query({ offset: page.nextOffset }).items.length, 1);
  assert.ok(Buffer.byteLength(formatRoster(page)) <= 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
  const [full] = f.detail(reopened);
  assert.equal(full.elapsedRuntimeMs, 900);
  assert.equal(full.effort, 'high');
  assert.equal(full.worktree, f.dir);
  assert.equal(full.session.account, undefined);
});

test('invariant [persistence] failed replace leaves prior roster and corruption blocks actions', async t => {
  let failWrite = false;
  const f = await fixture(t, { atomicRename(from, to) {
    if (failWrite) throw new Error('interrupted replace');
    renameSync(from, to);
  } });
  await f.lifecycle.register(f.record());
  const original = await readFile(f.rosterPath, 'utf8');
  failWrite = true;
  await assert.rejects(f.lifecycle.update(worker, { cardId: 'after-failure' }), /interrupted replace/);
  assert.equal(await readFile(f.rosterPath, 'utf8'), original);
  await writeFile(f.rosterPath, '{bad');
  await assert.rejects(f.lifecycle.reclaimIdle({ execute: true }), { code: 'roster-corrupt' });
  await assert.rejects(f.lifecycle.update(worker, {}), { code: 'roster-corrupt' });
  assert.equal(await readFile(`${f.rosterPath}.corrupt`, 'utf8'), '{bad');
  assert.equal(await readFile(f.rosterPath, 'utf8'), '{bad');
  assert.deepEqual(f.log, []);
});

test('invariant [persistence] concurrent store instances have one writer across awaited operations', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  await f.lifecycle.register(f.record({ ...worker, id: 'w2' }));
  const entered = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  f.session.verifyIdentity = async () => { entered.resolve(); await unblock.promise; return { ok: true }; };
  const release = f.lifecycle.release(worker, { execute: true });
  await entered.promise;
  const other = f.create();
  try { await assert.rejects(other.update({ ...worker, id: 'w2' }, { cardId: 'racing' }), /locked/); }
  finally { unblock.resolve(); await release; }
  await other.update({ ...worker, id: 'w2' }, { cardId: 'after' });
  assert.deepEqual(f.detail().map(x => [x.status, x.cardId]), [['offline', null], ['live', 'after']]);
});

test('invariant [persistence] writer process exit before rename releases the lock and preserves roster', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  const original = await readFile(f.rosterPath, 'utf8');
  const api = new URL('../index.mjs', import.meta.url).href;
  const fakes = new URL('./fakes.mjs', import.meta.url).href;
  const crash = `import {createLifecycle} from ${JSON.stringify(api)};
    import {fakePorts} from ${JSON.stringify(fakes)};
    import {workerData} from 'node:worker_threads';
    const life = createLifecycle({...fakePorts(), rosterPath: workerData, atomicRename: () => process.exit(73)});
    await life.update({project:'fixture', role:'worker', id:'w1'}, {cardId:'interrupted'});`;
  const crashWorker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(crash)), { workerData: f.rosterPath });
  const code = await new Promise((resolve, reject) => {
    crashWorker.once('error', reject).once('exit', resolve);
  });
  assert.equal(code, 73);
  assert.equal(await readFile(f.rosterPath, 'utf8'), original);
  await f.create().update(worker, { cardId: 'next' });
  assert.equal(f.detail()[0].cardId, 'next');
});

test('idle automatic reclaim closes only unassigned workers and keeps one Leader notice across restart', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record(worker, { cardId: card.cardId, cardActive: false }));
  const others = [
    ...['super', 'leader', 'auditor'].map(role => ({ ...worker, role, id: role })),
    { ...worker, id: 'busy' },
  ];
  for (const who of others) await f.lifecycle.register(f.record(who, who.id === 'busy' ? { cardId: 'busy-card', cardActive: true } : {}));
  f.put([observation('w1'), ...others.map(x => observation(x.id))]);
  assert.equal((await f.lifecycle.reclaimIdle()).find(x => x.id === worker.id).action, 'would_release');
  assert.deepEqual(f.log, []);
  const finished = Promise.withResolvers();
  const timeout = setTimeout(() => finished.reject(new Error('automatic sweep did not run')), 2000);
  const stop = f.lifecycle.startIdleReclaim({ execute: true, onResult: finished.resolve, onError: finished.reject });
  let results;
  try { results = await finished.promise; } finally { clearTimeout(timeout); stop(); }
  assert.equal(results.find(x => x.id === worker.id).notice.status, 'registered');
  const reopened = f.create();
  await reopened.reclaimIdle({ execute: true });
  const row = f.detail(reopened).find(x => x.id === worker.id);
  assert.equal(row.status, 'offline');
  assert.equal(row.offlineReason, 'idle-reclaimed');
  assert.equal(row.session.sessionId, 'native-w1');
  assert.equal(row.runtimeMs, 900);
  assert.deepEqual(f.detail().filter(x => x.id !== 'w1').map(x => x.status), Array(4).fill('live'));
  assert.deepEqual(f.log.filter(x => x[0] !== 'reminder'), [['verify', 'launch-w1'], ['close', 'launch-w1', 'graceful']]);
  const [notice] = f.log.filter(x => x[0] === 'reminder');
  assert.equal(notice[1].owner, 'oar:host-leader');
  assert.equal(f.log.filter(x => x[0] === 'reminder').length, 1);
});

test('idle rejects missing, stale, conflicting, unknown and unavailable state even after identity check', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  for (const rows of [[], [observation('w1', { observedAt: 700 })], [observation('w1'), observation('w1')],
    [observation('w1', { state: null })], [observation('w1', { sessionId: 'other' })],
    [observation('w1', { since: 500 })]]) {
    f.put(rows);
    assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].action, 'skip');
  }
  f.put([observation('w1')]);
  f.emit({ type: 'disconnected', source: 'oar' });
  assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].reason, 'state-disconnected');
  f.lifecycle.dispose();
  const snapshot = f.state.snapshot;
  f.state.snapshot = () => { throw new Error('unavailable'); };
  assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].reason, 'state-unavailable');
  f.state.snapshot = snapshot;
  f.session.verifyIdentity = async () => {
    f.put([observation('w1', { state: 'working', observedAt: 1000 })]);
    return { ok: true };
  };
  assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].action, 'skip');
  assert.deepEqual(f.log, []);
});

test('idle identity mismatch fails closed and notice failure leaves reclaim completed', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  await f.lifecycle.register(f.record({ ...worker, role: 'leader', id: 'leader' }));
  f.put([observation('w1')]);
  f.session.verifyIdentity = async () => ({ ok: true, differences: ['account'] });
  assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].reason, 'identity-mismatch');
  assert.equal(f.log.length, 0);
  f.session.verifyIdentity = async () => ({ ok: true });
  f.reminders.add = () => { f.log.push(['notice-error']); throw new Error('failure'); };
  assert.equal((await f.lifecycle.reclaimIdle({ execute: true }))[0].notice.status, 'failed');
  assert.equal(f.detail().find(x => x.id === 'w1').idleNotice.status, 'failed');
  await f.create().reclaimIdle({ execute: true });
  assert.equal(f.log.filter(x => x[0] === 'notice-error').length, 1);
});

test('pure resume decisions cover same card, missing evidence, expiry, usage and compaction', async t => {
  const f = await fixture(t);
  const context = { observedAt: 700, usedPercent: 85, compactions: 1 };
  const row = f.record(worker, { status: 'offline', cardId: card.cardId, context });
  const good = await f.lifecycle.register(row);
  assert.equal(f.lifecycle.decideResume(card).action, 'resume');
  assert.equal(f.lifecycle.decideResume({ ...card, cardId: 'another' }).action, 'spawn_new');
  for (const fields of [{ status: 'live' }, { pending: 'resume' }, { resumable: false }, { context: null },
    { context: { ...context, observedAt: 499 } }, { context: { ...context, expiresAt: 1000 } },
    { context: { ...context, observedAt: 1001 } }, { context: { ...context, usedPercent: 86 } },
    { context: { ...context, compactions: 2 } }]) {
    assert.equal(decideResume([{ ...good, ...fields }], card, { now: 1000, contextMaxAgeMs: 500 }).action, 'spawn_new');
  }
  assert.deepEqual(f.log, []);
  assert.equal((await f.lifecycle.resumeCard(card, { execute: true })).action, 'resumed');
  assert.equal(f.detail()[0].session.sessionId, 'native-w1');
  assert.equal((await f.lifecycle.resumeCard(card, { execute: true })).action, 'spawn_new');
  assert.equal(f.log.filter(x => x[0] === 'resume').length, 1);
});

test('rotation keeps the old session until a receipt bound to replacement and card is verified', async t => {
  const f = await fixture(t, { confirmHandover: receipt => receipt.receiptId === 'receipt-ok' });
  await f.lifecycle.register(f.record(worker, { cardId: card.cardId, effort: 'high' }));
  const cardFace = { id: card.cardId, ref: 'cards/card-1.md', revision: 'abc123', state: 'open', extra: 'discarded' };
  const handover = await f.lifecycle.beginRotation(worker, { card: cardFace });
  assert.deepEqual(f.create().rotationHandover(worker), handover);
  assert.deepEqual(handover.card, { id: card.cardId, ref: cardFace.ref, revision: 'abc123', state: 'open' });
  assert.equal(f.log.find(x => x[0] === 'open')[1].effort, 'high');
  const receipt = { cardId: card.cardId, replacementLaunchId: handover.replacementLaunchId, receiptId: 'receipt-ok' };
  await assert.rejects(f.lifecycle.confirmRotation(worker, { ...receipt, receiptId: 'late' }), { code: 'handover-unconfirmed' });
  assert.ok(f.log.every(x => x[0] !== 'close'));
  assert.equal(f.detail()[0].session.launchId, 'launch-w1');
  f.tick(1010);
  assert.equal((await f.create().confirmRotation(worker, receipt)).action, 'rotated');
  assert.equal((await f.lifecycle.confirmRotation(worker, receipt)).action, 'already_rotated');
  assert.equal(f.lifecycle.rotationHandover(worker), null);
  const [row] = f.detail();
  assert.equal(row.status, 'live');
  assert.equal(row.session.launchId, handover.replacementLaunchId);
  assert.equal(row.runtimeMs, 910);
  assert.deepEqual(f.log.filter(x => x[0] === 'close'), [['close', 'launch-w1', 'graceful']]);
});

test('rotation launch, proposed profile and identity failures keep old session', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  await assert.rejects(f.lifecycle.beginRotation(worker, { overrides: { model: 'other-model' } }), { code: 'unsupported-codex-model' });
  const open = f.session.open;
  f.session.open = async () => { throw new Error('start failure'); };
  await assert.rejects(f.lifecycle.beginRotation(worker), { code: 'operation-failed' });
  f.session.open = open;
  f.session.verifyIdentity = async record => ({ ok: record.launchId === 'launch-w1' });
  await assert.rejects(f.lifecycle.beginRotation(worker), { code: 'identity-mismatch' });
  assert.equal(f.detail()[0].status, 'live');
  assert.equal(f.detail()[0].pending, 'rotation');
  assert.ok(f.log.every(x => x[0] !== 'close'));
});

test('rotation uses an explicit effort override with runtime readback', async t => {
  const f = await fixture(t, { confirmHandover: () => true });
  const row = f.record(worker, { effort: 'high' });
  row.session.cli = 'agy';
  row.session.model = 'Gemini 4 Neon';
  await f.lifecycle.register(row);
  const handover = await f.lifecycle.beginRotation(worker, { overrides: { effort: 'low' } });
  const result = await f.lifecycle.confirmRotation(worker, { receiptId: 'receipt', cardId: null,
    replacementLaunchId: handover.replacementLaunchId });
  assert.equal(result.record.effort, 'low');
  assert.equal(result.record.session.model, 'Gemini 4 Neon');
});

test('invariant [retry] recovery stops behind Super then resumes in layers, discloses missing and expired sessions', async t => {
  const f = await fixture(t, { confirmPreviousExit: () => true });
  for (const role of ['super', 'leader', 'auditor', 'worker']) {
    await f.lifecycle.register(f.record({ ...worker, role, id: role }, role === 'worker' ? { cardId: 'active', cardActive: true } : {}));
  }
  await f.lifecycle.register(f.record({ ...worker, id: 'finished' }, { cardId: 'finished', cardActive: false }));
  const scope = { projects: ['fixture', 'missing'], openCards: [{ project: 'fixture', cardId: 'active' },
    { project: 'missing', cardId: 'orphan-card' }] };
  const plan = f.lifecycle.recoveryPlan(scope);
  assert.equal(plan[2].steps.length, 2);
  assert.equal(plan[2].steps[1].action, 'spawn_new');
  assert.deepEqual(planRecovery([], { projects: [], openCards: [] })[0].steps[0].action, 'spawn_new');
  const resume = f.session.resume;
  let failed = true;
  f.session.resume = async (row, overrides) => {
    if (row.sessionId === 'native-super' && failed) throw Object.assign(new Error(), { code: 'transport-down' });
    if (row.sessionId === 'native-auditor') throw Object.assign(new Error(), { code: 'session-not-found' });
    return resume(row, overrides);
  };
  const blocked = await f.lifecycle.recover(plan, { execute: true });
  assert.equal(blocked[0].recovery, 'retry');
  assert.ok(blocked.slice(1).every(x => x.recovery === 'blocked'));
  failed = false;
  const result = await f.lifecycle.recover(plan, { execute: true });
  assert.deepEqual(f.log.filter(x => x[0] === 'resume').map(x => x[1]), ['native-super', 'native-leader', 'native-worker']);
  assert.equal(result.find(x => x.project === 'fixture' && x.role === 'auditor').recovery, 'spawn_new');
  await f.create().recover(plan, { execute: true });
  assert.equal(f.log.filter(x => x[0] === 'resume').length, 3);
});

test('invariant [idempotency] interrupted close persists intent and requires proof before reconciliation', async t => {
  const f = await fixture(t);
  await f.lifecycle.register(f.record());
  f.session.close = async () => { throw new Error('connection lost'); };
  await assert.rejects(f.lifecycle.release(worker, { execute: true }), /connection lost/);
  const reopened = f.create();
  assert.equal(f.detail(reopened)[0].pending, 'release');
  await assert.rejects(reopened.release(worker, { execute: true }), { code: 'pending-operation' });
  await assert.rejects(reopened.reconcile(worker, { status: 'offline', launchId: 'launch-w1' }), { code: 'reconciliation-unconfirmed' });
  await reopened.reconcile(worker, { status: 'offline', launchId: 'launch-w1', proof: () => true });
  assert.equal(f.detail(reopened)[0].status, 'offline');
});

test('recovery verifies a user-started Super and refuses ambiguous previous exits', async t => {
  const f = await fixture(t);
  for (const role of ['super', 'leader']) await f.lifecycle.register(f.record({ ...worker, role, id: role }));
  const plan = f.lifecycle.recoveryPlan();
  const report = await f.lifecycle.recover(plan, { execute: true, activeSuper: 'launch-super' });
  assert.equal(report[0].recovery, 'already_resumed');
  assert.equal(report[1].detail, 'previous-exit-unconfirmed');
  assert.equal(report[2].recovery, 'spawn_new');
  assert.deepEqual(f.log, [['verify', 'launch-super']]);
});
