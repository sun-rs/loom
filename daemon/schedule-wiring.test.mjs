import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createAccountStore } from './accounts.mjs';
import { minute, projectFixture, virtualClock } from '../lib/cell/test-support/scheduling.mjs';

const targetModel = 'target-model';
const variables = { codex: 'CODEX_HOME', claude: 'CLAUDE_CONFIG_DIR' };

async function loadDaemon(root) {
  const oar = join(root, 'oar.mjs');
  const xterm = join(root, 'xterm.mjs');
  writeFileSync(oar, `
    export const antigravityRuntime = {}, claudeRuntime = {}, codexRuntime = {}, opencodeRuntime = {};
    export const appRequestKind = () => { throw new Error('Unexpected provider application request'); };
    export const createRuntimeRegistry = () => ({ require: () => ({
      installation: async () => ({ kind: 'available', command: process.env.LOOM_CLAUDE_BIN, version: '2.1.331' }),
      session: async (_installation, options) => options,
    }) });
  `);
  writeFileSync(xterm, 'export default { Terminal: class { constructor() { throw new Error("Unexpected TUI"); } } };');
  const codex = join(root, 'runtimes', 'codex');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(codex, 'failure.js'), 'export function codexFailure() { throw new Error("Unexpected classifier"); }');
  writeFileSync(join(codex, 'refusal.js'), 'export function codexControlRefusal() { throw new Error("Unexpected classifier"); }');
  const modules = { '@botiverse/oar': oar, '@xterm/headless': xterm };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      return Object.hasOwn(modules, specifier)
        ? { url: pathToFileURL(modules[specifier]).href, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  try {
    return { ...await import('./supervisor.mjs'), ...await import('./oar.mjs') };
  } finally {
    hooks.deregister();
  }
}

async function fixture(t) {
  const { project, root } = projectFixture(t);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const marker = join(home, 'current-login.txt');
  const current = Object.fromEntries(Object.entries(variables).map(([cli, key]) => [key, join(home, cli)]));
  for (const path of [home, bin, ...Object.values(current)]) mkdirSync(path, { mode: 0o700 });
  symlinkSync('/usr/bin/git', join(bin, 'git'));
  const stub = join(root, 'unused-provider-stub');
  writeFileSync(stub, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  writeFileSync(marker, 'unchanged fixture');
  writeFileSync(join(project, '.project', 'policy.json'), '{"preferred":[],"deny":[]}');
  const originalEnv = { ...process.env };
  const clearEnv = () => { for (const key of Object.keys(process.env)) delete process.env[key]; };
  clearEnv();
  Object.assign(process.env, {
    HOME: home, LOOM_WORKER_TMP: root, TMPDIR: root, PATH: bin, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0', LOOM_CLAUDE_BIN: stub, ...current,
  });
  t.after(() => { clearEnv(); Object.assign(process.env, originalEnv); });
  const { createSupervisor, openOar } = await loadDaemon(root);
  const clock = virtualClock(Date.now() + minute);
  const reset = clock.now() + 30 * minute;
  const profiles = [];
  const store = createAccountStore(project, { now: clock.now });
  function addProfile(cli, accountRef, usedPercent, model = targetModel) {
    const configDir = join(root, accountRef);
    mkdirSync(configDir, { mode: 0o700 });
    const profile = { cli, accountRef, configDir, models: [model] };
    profiles.push(profile);
    store.observe([{
      cli, account_ref: accountRef, bucket: 'primary', used_percent: usedPercent, resets_at: reset,
      observed_at: clock.now(), source: cli === 'codex' ? 'codex-rollout' : 'claude-headless',
    }]);
    return profile;
  }
  const launches = [];
  const reports = [];
  let supervisor;
  const start = () => supervisor ??= createSupervisor(project, {
    report: line => reports.push(line), now: clock.now,
    externalNotification: async () => {},
    schedulingOptions: {
      readConfig: () => ({ profiles, maxUsedPercent: 85, nearResetMs: 5 * minute }),
      setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    },
    sessionOptions: {
      open: async (row, _project, _resume, launch) => {
        let observer;
        const id = 'fixture-' + launches.length;
        const record = {
          row, launch, disposed: false,
          exhaust() {
            assert.equal(typeof observer, 'function');
            observer({ kind: 'turn_ended', agentPath: [], sessionId: id, seq: 1, receivedAt: clock.now(),
              outcome: { kind: 'failed', failure: 'rate_limited', resetsAt: reset, retryAt: reset } });
          },
        };
        launches.push(record);
        return {
          id, cliVersion: '2.1.331', status: () => ({ value: { kind: 'idle' } }), records: () => [],
          nativeSessionFile: async () => undefined,
          events(fn) { observer = fn; return () => { observer = undefined; }; },
          prompt: async () => ({ kind: 'accepted' }),
          dispose: async () => { record.disposed = true; },
        };
      },
    },
  });
  t.after(() => supervisor?.shutdown());
  const daemon = {
    handle: (...args) => start().handle(...args),
    tick: () => start().tick(),
  };
  const spawn = (task, cli = 'claude', role = 'worker') => daemon.handle('spawn', {
    project, cwd: project, role, task, wave: 'wave-1', model: targetModel, cli, mode: 'headless', effort: 'medium',
    prompt: 'A synthetic offline request',
  });
  return { addProfile, clock, current, daemon, launches, marker, reports, openOar, project, reset, spawn, store };
}

for (const [cli, variable] of Object.entries(variables)) {
  test('worker spawn isolates ' + variable + ' for the selected account', async t => {
    const { addProfile, daemon, launches, current, marker, spawn } = await fixture(t);
    addProfile(cli, 'busy', 72);
    const best = addProfile(cli, 'healthy', 12);
    const { session } = await spawn('select-profile', cli);
    assert.equal(session.cli, cli);
    assert.equal(session.model, targetModel);
    assert.equal(launches.length, 1);
    assert.equal(launches[0].launch?.env?.[variable], best.configDir, 'spawn must inject the selected provider directory');
    assert.equal(process.env[variable], current[variable]);
    assert.equal(readFileSync(marker, 'utf8'), 'unchanged fixture');
    assert.ok(!JSON.stringify(await daemon.handle('board', {})).includes(best.configDir));
  });

  test('OAR launch passes the selected ' + variable + ' to its runtime session', async t => {
    const { addProfile, current, openOar, project } = await fixture(t);
    const account = addProfile(cli, 'isolated', 12);
    const launch = await openOar({
      addr: 'oar-' + randomUUID(), role: 'worker', cli, cwd: project, model: targetModel, effort: 'medium',
    }, project, undefined, { account });
    assert.equal(launch.env[variable], account.configDir, 'the final runtime environment must use the selected directory');
    assert.equal(process.env[variable], current[variable]);
  });
}

test('invariant idempotency repeated unavailable spawns queue their cards with one Super notification', async t => {
  const { addProfile, daemon, launches, project, reset, spawn, store, clock } = await fixture(t);
  const account = addProfile('claude', 'target', 8);
  addProfile('claude', 'other-model', 0, 'alternative-model');
  addProfile('codex', 'other-provider', 0);
  store.observeIncidents([{ cli: 'claude', account_ref: account.accountRef, status: 'quota-wait',
    session_id: 'synthetic-blocked-session', observed_at: clock.now(), resets_at: reset }]);
  const { session: superSession } = await spawn('super-fixture', 'claude', 'super');
  const first = await spawn('blocked-first');
  const second = await spawn('blocked-second');
  assert.equal(first.queued?.task, 'blocked-first', 'unavailable worker must receive a queued spawn receipt');
  assert.equal(second.queued?.task, 'blocked-second');
  assert.equal(launches.length, 1, 'only Super may launch while target accounts are blocked');
  assert.equal(first.queued.reason, 'quota-wait');
  assert.equal(first.queued.resetsAt, reset);
  const board = await daemon.handle('board', {});
  assert.deepEqual(board.scheduleQueue, [first.queued, second.queued]);
  assert.ok(!JSON.stringify(board.scheduleQueue).includes(account.configDir));
  await daemon.tick();
  const { notifications } = await daemon.handle('notifications', { project }, superSession.addr);
  const unavailable = notifications.filter(event => event.type === 'account-scheduling-unavailable');
  assert.equal(unavailable.length, 1);
  assert.equal(unavailable[0].pushRoute, superSession.addr);
});

test('an exhausted running worker queues on its CLI deadline and resumes exactly once without a tick at reset', async t => {
  const { addProfile, clock, daemon, launches, reports, reset, spawn } = await fixture(t);
  const first = addProfile('claude', 'primary', 11);
  addProfile('claude', 'other', 42);
  const launched = await spawn('recover-card');
  launches[0].exhaust();
  await daemon.tick();
  const status = await daemon.handle('status', {});
  assert.equal(status.scheduleQueue?.length, 1, 'a native rate-limit result must persist the worker card in the queue');
  const item = status.scheduleQueue[0];
  assert.deepEqual([item.task, item.wave, item.reason, item.resetsAt], ['recover-card', 'wave-1', 'quota-wait', reset]);
  assert.equal(launches[0].disposed, true);
  assert.equal(launches[0].launch.env.CLAUDE_CONFIG_DIR, first.configDir);
  assert.equal(launches.length, 1, 'a healthy backup cannot preempt the exhausted card before its timer');
  assert.equal(clock.pending(), 1);
  await clock.advance(reset - 1);
  assert.equal(launches.length, 1);
  await clock.advance(reset);
  assert.equal(launches.length, 2, reports.join('\n'));
  assert.notEqual(launches[1].row.addr, launched.session.addr);
  assert.deepEqual([launches[1].row.task, launches[1].row.cli, launches[1].row.model],
    ['recover-card', 'claude', targetModel]);
  assert.deepEqual((await daemon.handle('board', {})).scheduleQueue, []);
  await clock.advance(reset + minute);
  assert.equal(launches.length, 2);
  assert.equal(clock.pending(), 0);
});
