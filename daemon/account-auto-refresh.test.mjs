import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BACKOFF_BASE_MS,
  DEFAULT_BACKOFF_MAX_MS,
  DEFAULT_STALE_THRESHOLD_MS,
  createAccountAutoRefresh,
  mergeAccountStatus,
} from './account-auto-refresh.mjs';

function createFakeClock(start = Date.parse('2026-11-26T12:00:00.000Z')) {
  let time = start;
  let nextId = 1;
  const timers = new Map();
  const now = () => time;
  const setTimer = (callback, delay) => {
    const id = nextId++;
    timers.set(id, { id, callback, runAt: time + Math.max(0, delay) });
    return id;
  };
  const clearTimer = id => {
    timers.delete(id);
  };
  const advance = async ms => {
    time += ms;
    while (true) {
      const due = [...timers.values()]
        .filter(entry => entry.runAt <= time)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id);
      if (!due.length) break;
      const next = due[0];
      timers.delete(next.id);
      await next.callback();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  return { now, setTimer, clearTimer, advance, timers, setTime: value => { time = value; } };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('skips auto-refresh within 15-minute threshold and updates freshness from passive observations', async t => {
  const clock = createFakeClock();
  const calls = [];
  const controller = createAccountAutoRefresh({
    providers: ['codex', 'claude'],
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async (cli, meta) => {
      calls.push({ cli, at: clock.now(), force: meta.force, reason: meta.reason });
      return { ok: true, status: 'ok', observedAt: clock.now(), observations: [] };
    },
  });
  t.after(() => controller.close());

  assert.equal(DEFAULT_STALE_THRESHOLD_MS, 15 * 60_000);

  // Passive snapshots for both CLIs at t=0
  controller.observePassive('codex', { observedAt: clock.now() });
  controller.observePassive('claude', { observedAt: clock.now() });

  // Advance 14m59.999s: still within 15m threshold -> skip both
  await clock.advance(DEFAULT_STALE_THRESHOLD_MS - 1);
  const within = await controller.check({ reason: 'query' });
  assert.equal(calls.length, 0);
  assert.equal(within.outcomes.codex.status, 'fresh');
  assert.equal(within.outcomes.claude.status, 'fresh');

  // Passive update for codex at t=14m59.999s extends codex freshness, but claude ages past 15m
  controller.observePassive('codex', { observedAt: clock.now() });
  await clock.advance(1);

  const afterThreshold = await controller.check({ reason: 'query' });
  assert.deepEqual(calls.map(item => item.cli), ['claude']);
  assert.equal(afterThreshold.outcomes.codex.status, 'fresh');
  assert.equal(afterThreshold.outcomes.claude.status, 'ok');
});

test('auto-triggers refresh when no snapshot exists or latest valid observation exceeds threshold', async t => {
  const clock = createFakeClock();
  const calls = [];
  let persisted = { snapshots: [], accounts: [] };
  const controller = createAccountAutoRefresh({
    providers: ['codex', 'claude'],
    staleThresholdMs: 15 * 60_000,
    pollIntervalMs: 60_000,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    readSnapshot: () => persisted,
    refreshProvider: async (cli, meta) => {
      calls.push({ cli, at: clock.now(), reason: meta.reason });
      const iso = new Date(clock.now()).toISOString();
      persisted = {
        ...persisted,
        snapshots: [
          ...persisted.snapshots.filter(row => row.cli !== cli),
          { cli, source: cli + '-refresh', observed_at: iso, used_percent: 25 },
        ],
      };
      return { ok: true, status: 'ok', observedAt: clock.now(), observations: [] };
    },
  });
  t.after(() => controller.close());

  // Seed only claude; codex has no snapshot yet.
  persisted.snapshots.push({
    cli: 'claude',
    source: 'claude-headless',
    observed_at: new Date(clock.now()).toISOString(),
    used_percent: 10,
  });

  controller.start();
  assert.equal(clock.timers.size, 1);

  // First low-frequency tick at 60s refreshes only codex (missing snapshot).
  await clock.advance(60_000);
  assert.deepEqual(calls.map(item => item.cli), ['codex']);
  assert.equal(calls[0].reason, 'periodic');

  // 13 more minutes (t=14m): claude is 14m old, codex is 13m old -> no new refresh.
  await clock.advance(13 * 60_000);
  assert.equal(calls.length, 1);

  // 1 more minute (t=15m): claude hits 15m threshold -> refreshes claude only.
  await clock.advance(60_000);
  assert.deepEqual(calls.map(item => item.cli), ['codex', 'claude']);

  // 1 more minute (t=16m): codex hits 15m since its t=1m refresh -> refreshes codex only.
  await clock.advance(60_000);
  assert.deepEqual(calls.map(item => item.cli), ['codex', 'claude', 'codex']);
});

test('coalesces concurrent triggers for the same CLI into a single in-flight refresh (singleflight)', async t => {
  const clock = createFakeClock();
  const gates = { codex: deferred(), claude: deferred() };
  const calls = [];
  const controller = createAccountAutoRefresh({
    providers: ['codex', 'claude'],
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async cli => {
      calls.push(cli);
      return gates[cli].promise;
    },
  });
  t.after(() => controller.close());

  // Fire 4 concurrent triggers for codex (mix of ensureFresh, check, manual refresh)
  const p1 = controller.ensureFresh({ providers: ['codex'], reason: 'periodic' });
  const p2 = controller.ensureFresh({ providers: ['codex'], reason: 'query' });
  const p3 = controller.refresh({ providers: ['codex'], force: true, reason: 'manual' });
  const p4 = controller.check({ providers: ['codex', 'claude'], reason: 'query' });

  // codex must only have 1 in-flight call; claude runs independently (1 call)
  assert.deepEqual(calls, ['codex', 'claude']);

  gates.codex.resolve({ ok: true, status: 'ok', observedAt: clock.now(), observations: [{ cli: 'codex' }] });
  gates.claude.resolve({ ok: true, status: 'ok', observedAt: clock.now(), observations: [{ cli: 'claude' }] });

  const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
  assert.equal(r1.outcomes.codex.status, 'ok');
  assert.equal(r2.outcomes.codex.status, 'ok');
  assert.equal(r3.outcomes.codex.status, 'ok');
  assert.equal(r4.outcomes.codex.status, 'ok');
  assert.equal(r4.outcomes.claude.status, 'ok');
  assert.deepEqual(calls, ['codex', 'claude']);
});

test('applies exponential backoff on failure (15m -> 30m -> 1h -> 2h -> 4h cap), resets on success, and allows manual bypass', async t => {
  const clock = createFakeClock();
  let mode = 'timeout';
  let calls = 0;
  const controller = createAccountAutoRefresh({
    providers: ['codex'],
    backoffBaseMs: DEFAULT_BACKOFF_BASE_MS,
    backoffMaxMs: DEFAULT_BACKOFF_MAX_MS,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async () => {
      calls += 1;
      if (mode === 'throw') throw new Error('process crashed');
      if (mode === 'ok') return { ok: true, status: 'ok', observedAt: clock.now(), observations: [] };
      return { ok: false, status: mode, reason: mode };
    },
  });
  t.after(() => controller.close());

  const expectedBackoffs = [900_000, 1_800_000, 3_600_000, 7_200_000, 14_400_000, 14_400_000];
  for (let i = 0; i < expectedBackoffs.length; i++) {
    mode = i === 2 ? 'throw' : 'timeout';
    const res = await controller.check({ reason: 'periodic' });
    assert.equal(calls, i + 1);
    assert.equal(res.outcomes.codex.status, i === 2 ? 'error' : 'timeout');

    const state = controller.getState('codex');
    assert.equal(state.consecutiveFailures, i + 1);
    assert.equal(state.backoffUntil, clock.now() + expectedBackoffs[i]);

    // Inside backoff window: auto check must skip
    await clock.advance(expectedBackoffs[i] - 1);
    const skipped = await controller.check({ reason: 'periodic' });
    assert.equal(calls, i + 1);
    assert.equal(skipped.outcomes.codex.status, 'backoff');
    assert.equal(skipped.outcomes.codex.consecutiveFailures, i + 1);

    // Advance 1ms past backoff window for next iteration
    await clock.advance(1);
  }

  // Trigger one more failure so we are in backoff, then verify manual --refresh bypasses backoff
  mode = 'not-signed-in';
  await controller.check({ reason: 'periodic' });
  const failuresBeforeManual = calls;
  assert.ok(controller.getState('codex').backoffUntil > clock.now());

  mode = 'ok';
  const manual = await controller.refresh({ providers: ['codex'], force: true, reason: 'manual' });
  assert.equal(calls, failuresBeforeManual + 1);
  assert.equal(manual.outcomes.codex.status, 'ok');

  // Success must reset backoff counter and window
  const resetState = controller.getState('codex');
  assert.equal(resetState.consecutiveFailures, 0);
  assert.equal(resetState.backoffUntil, null);

  // Next failure after threshold should start back at 1m (not 15m)
  await clock.advance(DEFAULT_STALE_THRESHOLD_MS);
  mode = 'error';
  await controller.check({ reason: 'periodic' });
  assert.equal(controller.getState('codex').consecutiveFailures, 1);
  assert.equal(controller.getState('codex').backoffUntil, clock.now() + DEFAULT_BACKOFF_BASE_MS);
});

test('never overwrites live quota-wait or auth-expired status with older snapshots or ordinary refreshes', async t => {
  const clock = createFakeClock();
  const inFlight = deferred();
  const persistedObservations = [];
  const controller = createAccountAutoRefresh({
    providers: ['codex', 'claude'],
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async cli => {
      if (cli === 'codex') return inFlight.promise;
      return {
        ok: true,
        status: 'ok',
        observedAt: clock.now(),
        observations: [{ cli, source: 'claude-cli', observed_at: new Date(clock.now()).toISOString(), used_percent: 40 }],
      };
    },
    onObservations: (cli, result) => {
      persistedObservations.push({ cli, result });
    },
  });
  t.after(() => controller.close());

  // Pure merge helper checks
  const liveQuota = { status: 'quota-wait', observedAt: clock.now(), resetsAt: clock.now() + 30 * 60_000 };
  const mergedQuota = mergeAccountStatus(liveQuota, { status: 'ok', observedAt: clock.now() + 1_000, source: 'codex-app-server' }, clock.now() + 1_000);
  assert.equal(mergedQuota.status, 'quota-wait');

  const liveAuth = { status: 'auth-expired', observedAt: clock.now(), resetsAt: null };
  const mergedAuth = mergeAccountStatus(liveAuth, { status: 'ok', observedAt: clock.now() + 60_000, source: 'claude-cli' }, clock.now() + DEFAULT_BACKOFF_BASE_MS);
  assert.equal(mergedAuth.status, 'auth-expired');

  // After quota-wait resetsAt passes, ordinary status can take effect
  const afterReset = mergeAccountStatus(liveQuota, { status: 'ok', observedAt: clock.now() + 31 * 60_000, source: 'codex-app-server' }, clock.now() + 31 * 60_000);
  assert.equal(afterReset.status, 'ok');

  // Start an ordinary refresh for codex; while in-flight, a live quota-wait arrives
  const startedAt = clock.now();
  const refreshPromise = controller.check({ providers: ['codex'], reason: 'periodic' });

  await clock.advance(5_000);
  controller.observeLiveIncident('codex', {
    status: 'quota-wait',
    observedAt: clock.now(),
    resetsAt: clock.now() + 20 * 60_000,
  });

  // Resolve the in-flight refresh with an ordinary ok snapshot from startedAt
  inFlight.resolve({
    ok: true,
    status: 'ok',
    observedAt: startedAt,
    observations: [{ cli: 'codex', source: 'codex-app-server', observed_at: new Date(startedAt).toISOString(), used_percent: 50 }],
  });
  const codexRes = await refreshPromise;
  assert.equal(codexRes.outcomes.codex.preservedStatus, 'quota-wait');
  assert.equal(controller.getState('codex').liveStatus, 'quota-wait');

  // An older passive snapshot must not overwrite live quota-wait
  controller.observePassive('codex', { observedAt: startedAt - 10_000, status: 'ok' });
  assert.equal(controller.getState('codex').liveStatus, 'quota-wait');

  // Live auth-expired on claude must also survive an ordinary refresh
  controller.observeLiveIncident('claude', { status: 'auth-expired', observedAt: clock.now() });
  const claudeRes = await controller.refresh({ providers: ['claude'], force: true, reason: 'manual' });
  assert.equal(claudeRes.outcomes.claude.preservedStatus, 'auth-expired');
  assert.equal(controller.getState('claude').liveStatus, 'auth-expired');
  assert.ok(persistedObservations.length >= 1);
});

test('close clears timers, aborts in-flight refreshes, and prevents timer leaks', async t => {
  const clock = createFakeClock();
  let aborted = false;
  const inFlight = deferred();
  const controller = createAccountAutoRefresh({
    providers: ['codex'],
    pollIntervalMs: 60_000,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async (_cli, { signal }) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        inFlight.resolve({ ok: false, status: 'aborted' });
      }, { once: true });
      return inFlight.promise;
    },
  });

  controller.start();
  assert.equal(clock.timers.size, 1);

  // Trigger a refresh so one is in-flight when close() runs
  const pending = controller.check({ reason: 'query' });
  await controller.close();
  const outcome = await pending;

  assert.equal(aborted, true);
  assert.equal(outcome.outcomes.codex.status, 'aborted');
  assert.equal(clock.timers.size, 0);

  // Starting or checking after close must not schedule any timers or refreshes
  controller.start();
  assert.equal(clock.timers.size, 0);
  const afterClose = await controller.check({ reason: 'periodic' });
  assert.equal(afterClose.outcomes.codex.status, 'closed');
  assert.equal(clock.timers.size, 0);
});

test('exposes read-only getState() and snapshot() across fresh -> stale -> refreshing -> success reset / failure backoff -> manual bypass', async t => {
  const clock = createFakeClock();
  let gate = null;
  let mode = 'ok';
  const controller = createAccountAutoRefresh({
    providers: ['codex', 'claude'],
    staleThresholdMs: DEFAULT_STALE_THRESHOLD_MS,
    backoffBaseMs: DEFAULT_BACKOFF_BASE_MS,
    backoffMaxMs: DEFAULT_BACKOFF_MAX_MS,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    refreshProvider: async cli => {
      if (gate) return gate.promise;
      if (mode === 'ok') {
        return { ok: true, status: 'ok', observedAt: clock.now(), observations: [{ cli }] };
      }
      return { ok: false, status: 'timeout', reason: 'cli-timeout' };
    },
  });
  t.after(() => controller.close());

  // 1. Fresh state after passive observation
  const t0 = clock.now();
  controller.observePassive('codex', { observedAt: t0 });
  const freshSnap = controller.snapshot();
  assert.equal(Object.isFrozen(freshSnap), true);
  assert.equal(Object.isFrozen(freshSnap.providers), true);
  assert.equal(Object.isFrozen(freshSnap.providers.codex), true);
  assert.deepEqual(controller.getState(), freshSnap);
  assert.equal(freshSnap.providers.codex.lastObservedAt, t0);
  assert.equal(freshSnap.providers.codex.lastRefreshAt, null);
  assert.equal(freshSnap.providers.codex.nextEligibleAt, t0 + DEFAULT_STALE_THRESHOLD_MS);
  assert.equal(freshSnap.providers.codex.consecutiveFailures, 0);
  assert.equal(freshSnap.providers.codex.backoffMs, 0);
  assert.equal(freshSnap.providers.codex.inFlight, false);
  assert.equal(freshSnap.providers.codex.lastError, null);
  assert.throws(() => { freshSnap.providers.codex.consecutiveFailures = 99; }, TypeError);

  // 2. Advance past stale threshold -> refreshing (inFlight: true)
  await clock.advance(DEFAULT_STALE_THRESHOLD_MS);
  gate = deferred();
  const inFlightPromise = controller.check({ providers: ['codex'], reason: 'periodic' });
  const refreshingState = controller.getState('codex');
  assert.equal(refreshingState.inFlight, true);
  assert.equal(Object.isFrozen(refreshingState), true);

  // 3. Failure -> backoff state populated
  const tFail = clock.now();
  gate.resolve({ ok: false, status: 'timeout', reason: 'cli-timeout' });
  gate = null;
  await inFlightPromise;
  const failedState = controller.getState('codex');
  assert.equal(failedState.inFlight, false);
  assert.equal(failedState.lastRefreshAt, tFail);
  assert.equal(failedState.consecutiveFailures, 1);
  assert.equal(failedState.backoffMs, DEFAULT_BACKOFF_BASE_MS);
  assert.equal(failedState.nextEligibleAt, tFail + DEFAULT_BACKOFF_BASE_MS);
  assert.equal(failedState.lastError, 'cli-timeout');

  // 4. Second failure doubles backoffMs (2m)
  await clock.advance(DEFAULT_BACKOFF_BASE_MS);
  mode = 'fail';
  await controller.check({ providers: ['codex'], reason: 'periodic' });
  const failed2 = controller.getState('codex');
  assert.equal(failed2.consecutiveFailures, 2);
  assert.equal(failed2.backoffMs, DEFAULT_BACKOFF_BASE_MS * 2);
  assert.equal(failed2.nextEligibleAt, clock.now() + DEFAULT_BACKOFF_BASE_MS * 2);

  // 5. Manual refresh bypasses backoff and resets failure state on success
  mode = 'ok';
  const tManual = clock.now();
  await controller.refresh({ providers: ['codex'], force: true, reason: 'manual' });
  const resetState = controller.getState('codex');
  assert.equal(resetState.inFlight, false);
  assert.equal(resetState.lastObservedAt, tManual);
  assert.equal(resetState.lastRefreshAt, tManual);
  assert.equal(resetState.nextEligibleAt, tManual + DEFAULT_STALE_THRESHOLD_MS);
  assert.equal(resetState.consecutiveFailures, 0);
  assert.equal(resetState.backoffMs, 0);
  assert.equal(resetState.lastError, null);
});

test('C44 persists billed-usage halts across controller reconstruction and notifies Super once', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(process.cwd(), '.loom-auto-halt-'));
  const statePath = join(dir, 'state.json');
  let time = Date.parse('2026-11-27T12:00:00Z');
  let calls = 0;
  let notices = 0;
  const make = () => createAccountAutoRefresh({
    providers: ['claude'], statePath, now: () => time, refreshProvider: async () => {
      calls += 1;
      return { outcomes: { claude: { cli: 'claude', status: 'unsupported', reason: 'billed-usage-detected' } } };
    }, onHalted: () => { notices += 1; },
  });
  const first = make();
  await first.refresh({ providers: ['claude'], force: true });
  assert.equal(calls, 1);
  assert.equal(notices, 1);
  const persisted = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(persisted.claude.reason, 'billed-usage-detected');
  await first.refresh({ providers: ['claude'], force: true });
  assert.equal(calls, 1);
  const second = make();
  await second.refresh({ providers: ['claude'], force: true });
  assert.equal(calls, 1);
  assert.equal(notices, 1);
  await first.close(); await second.close();
  rmSync(dir, { recursive: true, force: true });
});

test('invariant [persistence] billed usage from a later profile halts the provider across restarts', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'loom-account-profile-halt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'state.json');
  const reason = 'billed-usage-detected';
  const refreshProvider = t.mock.fn(async () => ({ outcomes: {
    agy: { cli: 'agy', status: 'ok' }, 'agy:2': { cli: 'agy', status: 'unsupported', reason },
  } }));
  const onHalted = t.mock.fn();
  const options = { providers: ['agy'], statePath, refreshProvider, onHalted };
  const first = createAccountAutoRefresh(options);
  assert.equal((await first.refresh({ force: true })).outcomes.agy.reason, reason);
  await first.close();
  const second = createAccountAutoRefresh(options);
  assert.equal((await second.refresh({ force: true })).outcomes.agy.status, 'halted');
  await second.close();
  assert.equal(refreshProvider.mock.callCount(), 1);
  assert.equal(onHalted.mock.callCount(), 1);
});
