import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLifecycle } from '../index.mjs';
import { fakePorts } from './fakes.mjs';

const target = { project: 'fixture', role: 'leader' };
const ready = { activity: 'idle', reviewingCards: 0, reviewingGates: 0, blockingHandovers: 0 };
const summary = { phase: 'implementation', inFlightCards: [{ id: 'CARD-1', state: 'active' }],
  pendingItems: [{ id: 'WAIT-1', owner: 'auditor' }], shas: { head: 'a'.repeat(40) }, redLines: ['no-egress'] };

async function fixture(t, overrides = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'role-rotation-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ports = fakePorts();
  const rosterPath = join(dir, 'roster.json');
  const rotation = {
    readWindow: () => ready,
    summarize: () => summary,
    deliver: async envelope => {
      ports.log.push(['deliver', envelope]);
      return { delivered: true, deliveryId: 'delivery-1' };
    },
    waitForReceipt: async ({ successor, deliveryId, acknowledgement }) => ({
      sessionId: successor.sessionId, deliveryId, completed: true, turnId: 'turn-1',
      text: '### 接班确认\r\n  - `' + acknowledgement.toLowerCase() + '`。\r\n示例',
    }),
    ...overrides.rotation,
  };
  const reload = () => createLifecycle({ ...ports, rosterPath, clock: () => 1_000, ...overrides, rotation });
  const api = reload();
  const old = await api.register({ ...target, id: 'holder', effort: 'high', cardId: 'CARD-1', cardActive: true,
    session: { cli: 'codex', model: 'gpt-6.2-sol', cwd: dir, channel: 'headless', sessionId: 'old-native',
      launchId: 'previous-launch', oarId: 'old-host' } });
  const active = () => api.query({ ...target, detail: true }).items[0].session.launchId;
  return { ...ports, api, reload, active, old, rotation, rosterPath, dir };
}

test('rotateRole inherits the roster profile, delivers a compact brief, then atomically switches before graceful close', async t => {
  const f = await fixture(t);
  const close = f.session.close;
  f.rotation.summarize = () => ({ ...summary, inFlightCards: [...summary.inFlightCards,
    ...Array.from({ length: 220 }, (_, n) => ({ id: 'EXTRA-' + n + '-'.repeat(35), state: 'active' }))],
    rawResponse: 'sensitive-fixture-text', account: 'private-fixture-account' });
  f.session.close = (row, options) => {
    assert.equal(f.active(), 'launch-new-1');
    return close(row, options);
  };
  const result = await f.api.rotateRole(target);
  assert.equal(result.action, 'rotated');
  assert.deepEqual(f.log.map(entry => entry[0]), ['verify', 'open', 'verify', 'deliver', 'verify', 'verify', 'close']);
  const envelope = f.log[3][1];
  assert.deepEqual(f.log[1][1], { cli: 'codex', model: 'gpt-6.2-sol', cwd: f.dir, effort: 'high', channel: 'headless',
    rotationAttemptId: envelope.attemptId });
  assert.ok(Buffer.byteLength(envelope.brief) <= 4096);
  assert.match(envelope.brief, /implementation[\s\S]*CARD-1[\s\S]*details omitted[\s\S]*WAIT-1/);
  assert.match(envelope.brief, /a{40}/);
  assert.match(envelope.brief, /no-egress/);
  assert.doesNotMatch(envelope.brief, /sensitive-fixture-text|private-fixture-account|old-native|old-host/);
  assert.deepEqual(f.log.at(-1), ['close', 'previous-launch', 'graceful']);
  assert.equal((await f.reload().rotateRole(target, { planId: result.planId })).action, 'already_rotated');
  await f.reload().observeSessions([f.old]);
  assert.equal(f.active(), 'launch-new-1');
  assert.equal(f.log.filter(item => item[0] === 'open').length, 1);
});

test('invariant [egress] unsafe summary and incomplete window stop before opening a successor', async t => {
  const f = await fixture(t);
  f.rotation.readWindow = () => ({ ...ready, reviewingCards: 1, blockingHandovers: 1 });
  const result = await f.api.rotateRole(target);
  assert.equal(result.action, 'deferred');
  assert.deepEqual(result.blockers, ['cards-under-review', 'blocking-handovers']);
  f.rotation.readWindow = () => ready;
  f.rotation.summarize = () => ({ ...summary, phase: ['s', 'k', '-fixture-marker-1234567890'].join('') });
  assert.equal((await f.api.rotateRole(target)).code, 'invalid-handover-summary');
  assert.equal(f.log.some(([event]) => event === 'open' || event === 'deliver'), false);
});

test('invariant [retry] waits past one slow turn and accepts verified first real business receipt', async t => {
  const f = await fixture(t);
  let reads = 0;
  let firstSignal;
  f.rotation.waitForReceipt = ({ successor, deliveryId, briefDigest, signal }) => {
    if (++reads === 1) {
      firstSignal = signal;
      return new Promise(() => {});
    }
    if (reads === 2) return { sessionId: 'old-native', deliveryId, completed: true, turnId: 'stale',
      kind: 'business-turn', verified: true, briefDigest };
    return { sessionId: successor.sessionId, deliveryId, completed: true, turnId: 'business',
      kind: 'business-turn', verified: true, briefDigest };
  };
  const result = await f.api.rotateRole(target, { receiptTimeoutMs: 5, graceMs: 100, receiptAttempts: 3 });
  assert.equal(firstSignal.aborted, true);
  assert.equal(reads, 3);
  assert.equal(result.action, 'rotated');
  assert.equal(f.log.filter(item => item[0] === 'deliver').length, 1);
});

test('invariant [retry] startup, identity, delivery, receipt, and pre-switch storage errors preserve the predecessor', async t => {
  for (const stage of ['open', 'verify', 'deliver', 'receipt', 'storage', 'window']) {
    await t.test(stage, async t => {
      let failSwitch = false;
      const f = await fixture(t, { atomicRename: (from, to) => {
        if (failSwitch && f.active() === 'previous-launch' && f.log.some(item => item[0] === 'deliver') &&
            f.log.filter(item => item[0] === 'verify').length === 4) {
          failSwitch = false;
          throw Object.assign(new Error('simulated write failure'), { code: 'EIO' });
        }
        renameSync(from, to);
      } });
      failSwitch = stage === 'storage';
      if (stage === 'open') f.session.open = async () => { throw Object.assign(new Error(), { code: 'launch-failed' }); };
      if (stage === 'verify') {
        const verify = f.session.verifyIdentity;
        f.session.verifyIdentity = (row, expected) => row.launchId.startsWith('launch-new-')
          ? { ok: false } : verify(row, expected);
      }
      if (stage === 'deliver') f.rotation.deliver = async () => ({ delivered: false });
      if (stage === 'receipt') f.rotation.waitForReceipt = async ({ successor, deliveryId }) => ({
        sessionId: successor.sessionId, deliveryId, completed: true, turnId: 'irrelevant', text: 'Acknowledged a different task.',
      });
      if (stage === 'window') f.rotation.readWindow = () => f.log.some(item => item[0] === 'deliver')
        ? { ...ready, reviewingGates: 1 } : ready;
      const result = await f.api.rotateRole(target, { receiptAttempts: 1 });
      assert.equal(result.action, stage === 'window' ? 'deferred' : 'retry');
      assert.equal(result.code, { open: 'launch-failed', verify: 'identity-mismatch', deliver: 'handover-delivery-unconfirmed',
        receipt: 'first-turn-unconfirmed', storage: 'EIO', window: 'unsafe-window' }[stage]);
      assert.equal(f.active(), 'previous-launch');
      assert.deepEqual(f.log.filter(item => item[0] === 'close'), stage === 'open' ? [] : [['close', 'launch-new-1', 'graceful']]);
    });
  }
});

test('invariant [idempotency] concurrent command and cleanup retry never create two pending successors', async t => {
  const f = await fixture(t);
  const close = f.session.close;
  f.rotation.waitForReceipt = async () => {
    assert.equal((await f.reload().rotateRole(target)).code, 'rotation-in-progress');
    return null;
  };
  f.session.close = async () => { throw new Error('temporary close fault'); };
  const first = await f.api.rotateRole(target, { receiptAttempts: 1 });
  assert.equal(first.action, 'reconcile');
  assert.equal(first.state, 'cleanup');
  assert.equal(f.active(), 'previous-launch');
  f.session.close = close;
  const retried = await f.reload().rotateRole(target, { planId: first.planId });
  assert.equal(retried.state, 'retry');
  assert.equal(f.log.filter(item => item[0] === 'open').length, 1);
  assert.equal((await readFile(f.rosterPath, 'utf8')).includes('temporary close fault'), false);
});

test('invariant [persistence] ambiguous startup needs scoped launch proof before another attempt', async t => {
  const f = await fixture(t);
  const open = f.session.open;
  let attemptId;
  f.session.open = async spec => {
    attemptId = spec.rotationAttemptId;
    throw Object.assign(new Error(), { code: 'startup-cleanup-failed' });
  };
  const first = await f.api.rotateRole(target);
  assert.equal(first.state, 'launching');
  f.session.open = open;
  const unresolved = await f.reload().rotateRole(target);
  assert.equal(unresolved.code, 'launch-outcome-unknown');
  assert.deepEqual(f.log.filter(([event]) => event === 'open' || event === 'close'), []);
  f.rotation.resolveLaunch = query => {
    assert.equal(query.planId, first.planId);
    assert.equal(query.attemptId, attemptId);
    return { status: 'absent' };
  };
  assert.equal((await f.reload().rotateRole(target)).state, 'retry');
  const retried = await f.reload().rotateRole(target);
  assert.equal(retried.action, 'rotated');
  assert.equal(retried.planId, first.planId);
  assert.notEqual(f.log.find(([event]) => event === 'open')[1].rotationAttemptId, attemptId);
});

test('invariant [persistence] an ambiguous switch write never cleans the successor already in the roster', async t => {
  let failAfterSwitch = false;
  const f = await fixture(t, { atomicRename: (from, to) => {
    renameSync(from, to);
    if (failAfterSwitch && f.active() === 'launch-new-1') {
      failAfterSwitch = false;
      throw Object.assign(new Error(), { code: 'EIO' });
    }
  } });
  failAfterSwitch = true;
  const first = await f.api.rotateRole(target);
  assert.equal(first.action, 'reconcile');
  assert.equal(first.state, 'retiring');
  assert.equal(f.active(), 'launch-new-1');
  assert.deepEqual(f.log.filter(([event]) => event === 'close'), []);
  assert.equal((await f.reload().rotateRole(target, { planId: first.planId })).action, 'rotated');
  assert.deepEqual(f.log.filter(([event]) => event === 'close'), [['close', 'previous-launch', 'graceful']]);
});

test('invariant [persistence] a failed close restores the verified predecessor; an uncertain close preserves the active successor', async t => {
  for (const oldStillLive of [true, false]) {
    await t.test(String(oldStillLive), async t => {
      const f = await fixture(t);
      const verify = f.session.verifyIdentity;
      const close = f.session.close;
      let closing = false;
      f.session.verifyIdentity = (row, expected) => closing && !oldStillLive && row.launchId === 'previous-launch'
        ? { ok: false } : verify(row, expected);
      f.session.close = async (row, options) => {
        if (row.launchId !== 'previous-launch' || closing) return close(row, options);
        closing = true;
        throw Object.assign(new Error(), { code: 'close-unconfirmed' });
      };
      const result = await f.api.rotateRole(target);
      assert.equal(result.action, oldStillLive ? 'retry' : 'reconcile');
      assert.equal(result.state, oldStillLive ? 'retry' : 'retiring');
      assert.equal(f.active(), oldStillLive ? 'previous-launch' : 'launch-new-1');
      if (!oldStillLive) {
        assert.equal((await f.reload().rotateRole(target)).action, 'rotated');
        assert.equal(f.log.filter(item => item[0] === 'open').length, 1);
      }
    });
  }
});
