import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountStore } from '../../daemon/accounts.mjs';
import { minute, pendingExport, projectFixture, start } from './test-support/scheduling.mjs';

const scheduler = pendingExport(import.meta.url, './scheduler.mjs', 'selectAccount');
const model = 'target-model';
const account = (accountRef, cli = 'codex', models = [model]) =>
  ({ cli, accountRef, models, configDir: '/test-profiles/' + accountRef });
const [a, b] = [account('a'), account('b')];
const reset = start + 60 * minute;
const window = (usedPercent, overrides) =>
  ({ model: null, usedPercent, resetsAt: reset, observedAt: start - minute, stale: false, ...overrides });
const snapshot = (profile, ...windows) => ({ cli: profile.cli, accountRef: profile.accountRef, windows });
const runtime = (profile, status, resetsAt) => ({
  cli: profile.cli, accountRef: profile.accountRef, status, resetsAt, observedAt: start - 2 * minute,
});
const select = async (snapshots, overrides) => (await scheduler())({
  cli: 'codex', model, profiles: [a, b], snapshots, incidents: [], now: start, ...overrides,
});
const selected = account => ({ kind: 'select', account });

test('rank accounts by their tightest applicable remaining quota', async () => {
  const snapshots = [
    snapshot(a, window(8), window(68, { model }), window(100, { model: 'other-model' })),
    snapshot(b, window(36), window(99, { model: 'other-model' })),
  ];
  assert.deepEqual(await select(Object.freeze(snapshots)), selected(b));
});

test('break equal scores by account reference regardless of declaration order', async () => {
  assert.deepEqual(await select([snapshot(b, window(25)), snapshot(a, window(25))], { profiles: [b, a] }), selected(a));
});

test('exclude the near-reset account and honor a configured inclusive window', async () => {
  const snapshots = [snapshot(a, window(5, { resetsAt: start + 5 * minute })), snapshot(b, window(41))];
  assert.deepEqual(await select(snapshots), selected(b));
  assert.deepEqual(await select(snapshots, { nearResetMs: 4 * minute }), selected(a));
});

test('default and configured thresholds block new work above the limit', async () => {
  const snapshots = [snapshot(a, window(86)), snapshot(b, window(85))];
  assert.deepEqual(await select(snapshots), selected(b));
  assert.deepEqual(await select(snapshots, { maxUsedPercent: 84 }), {
    kind: 'queue', reason: 'threshold', resetsAt: reset, notifySuper: true,
  });
  assert.deepEqual(await select(snapshots, { maxUsedPercent: 90 }), selected(b));
});

for (const status of ['quota-wait', 'auth-expired']) {
  test('live ' + status + ' wins over quota data even when snapshot ingestion is later', async () => {
    const snapshots = [snapshot(a, window(1)), snapshot(b, window(34))];
    const incidents = [runtime(a, status, status === 'quota-wait' ? reset : null)];
    assert.deepEqual(await select(snapshots, { incidents }), selected(b));
    const blocked = await select(snapshots, { profiles: [a], incidents });
    assert.deepEqual(blocked, status === 'quota-wait'
      ? { kind: 'queue', reason: status, resetsAt: reset, notifySuper: true }
      : { kind: 'notify-super', reason: status, resetsAt: null, notifySuper: true });
  });
}

test('never fall back to a different model or CLI when a matching account is blocked', async () => {
  const other = account('other', 'codex', ['other-model']);
  const foreign = account('foreign', 'claude');
  const snapshots = [snapshot(a, window(4)), snapshot(other, window(0)), snapshot(foreign, window(0))];
  assert.deepEqual(await select(snapshots, {
    profiles: [a, other, foreign], incidents: [runtime(a, 'quota-wait', null)],
  }), { kind: 'notify-super', reason: 'quota-wait', resetsAt: null, notifySuper: true });
  assert.deepEqual(await select(snapshots, { profiles: [other, foreign] }), {
    kind: 'notify-super', reason: 'no-account', resetsAt: null, notifySuper: true,
  });
});

test('choose the earliest complete account recovery and allow selection at the reset boundary', async () => {
  const earlier = start + 20 * minute;
  const incidents = [runtime(a, 'quota-wait', earlier), runtime(a, 'quota-wait', reset),
    runtime(b, 'quota-wait', earlier)];
  assert.deepEqual(await select([], { incidents }), {
    kind: 'queue', reason: 'quota-wait', resetsAt: earlier, notifySuper: true,
  });
  assert.deepEqual(await select([], { incidents, now: earlier }), selected(b));
});

test('stale or expired observations cannot outrank current quota readings', async () => {
  const snapshots = [snapshot(a, window(0, { stale: true }), window(99, { resetsAt: start })),
    snapshot(b, window(80))];
  assert.deepEqual(await select(snapshots), selected(b));
  assert.deepEqual(await select(snapshots, { profiles: [a] }), selected(a));
});

test('account store projects stable account IDs and incidents without exposing identity in the public view', t => {
  const { project } = projectFixture(t);
  const store = createAccountStore(project, { now: () => start });
  const row = { cli: 'codex', masked_account: 'a***@example.test', limit_id: 'codex', bucket: 'primary',
    used_percent: 15, resets_at: reset, source: 'codex-rollout', observed_at: start - minute };
  store.observe([{ ...row, account_ref: a.accountRef }, { ...row, session_id: 'unbound-session' }]);
  store.observeIncidents([{ cli: 'codex', account_ref: a.accountRef, status: 'quota-wait',
    session_id: 'synthetic-session', observed_at: start - 2 * minute, resets_at: reset }]);
  assert.equal(typeof store.readScheduling, 'function', 'Missing Wave 3 account-store readScheduling projection');
  assert.deepEqual(store.readScheduling(), {
    snapshots: [snapshot(a, window(15))],
    incidents: [runtime(a, 'quota-wait', reset)],
  });
  assert.ok(store.read().accounts.every(row => !Object.hasOwn(row, 'accountRef') && !Object.hasOwn(row, 'account_ref')));
});
