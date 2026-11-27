import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createAccountStore } from './accounts.mjs';
import { projectIndex } from '../cli/project.mjs';
import { deliveryId } from '../inbox/message.mjs';
import { minute, projectFixture, virtualClock } from '../lib/cell/test-support/scheduling.mjs';

const targetModel = 'target-model';
const variables = { codex: 'CODEX_HOME', claude: 'CLAUDE_CONFIG_DIR' };
const secureStorageDir = 'CLAUDE_SECURESTORAGE_CONFIG_DIR';
const resumedHeading = '## Loom quota resumption';

function oarChildEnv(overrides) {
  const env = { ...process.env, ...overrides };
  for (const key of Object.keys(env)) if (env[key] === null) delete env[key];
  return env;
}

async function loadDaemon(root) {
  const oar = join(root, 'oar.mjs');
  const xterm = join(root, 'xterm.mjs');
  const tuiTransport = join(root, 'tui-transport.mjs');
  writeFileSync(oar, `
    export const antigravityRuntime = {}, claudeRuntime = {}, codexRuntime = {}, opencodeRuntime = {};
    export const appRequestKind = () => { throw new Error('Unexpected provider application request'); };
    export const createRuntimeRegistry = () => ({ require: () => ({
      installation: async ({ env }) => ({
        kind: 'available', command: env.OAR_CLAUDE_BIN ?? env.OAR_CODEX_BIN, version: '2.1.331', probeEnv: env,
      }),
      session: async (installation, options) => ({ ...options, probeEnv: installation.probeEnv }),
    }) });
  `);
  writeFileSync(xterm, 'export default { Terminal: class { constructor() { throw new Error("Unexpected TUI"); } } };');
  writeFileSync(tuiTransport, `
    export function absoluteCommand() { throw new Error('Unexpected TUI executable lookup'); }
    export async function openNativeTui({ name, env, unset }) {
      return { sessionId: 'fixture-tui', status: async () => ({ address: name, state: 'live',
        created_ms: Date.now(), status_ms: Date.now(), env, unset }) };
    }
  `);
  const codex = join(root, 'runtimes', 'codex');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(codex, 'failure.js'), 'export function codexFailure() { throw new Error("Unexpected classifier"); }');
  writeFileSync(join(codex, 'refusal.js'), 'export function codexControlRefusal() { throw new Error("Unexpected classifier"); }');
  const modules = { '@botiverse/oar': oar, '@xterm/headless': xterm };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../runtimes/tui/transport.mjs' && context.parentURL === new URL('./tui.mjs', import.meta.url).href) {
        return { url: pathToFileURL(tuiTransport).href, shortCircuit: true };
      }
      return Object.hasOwn(modules, specifier)
        ? { url: pathToFileURL(modules[specifier]).href, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  try {
    return { ...await import('./supervisor.mjs'), ...await import('./oar.mjs'), ...await import('./tui.mjs') };
  } finally {
    hooks.deregister();
  }
}

async function fixture(t, { policyOnly = false, refreshExecutable, trackTurns = false, captureTui = false } = {}) {
  const { project, root } = projectFixture(t);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const marker = join(home, 'current-login.txt');
  const current = Object.fromEntries(Object.entries(variables).map(([cli, key]) => [key, join(home, cli)]));
  for (const path of [home, bin, ...Object.values(current)]) mkdirSync(path, { mode: 0o700 });
  symlinkSync(process.env.LOOM_TEST_GIT ?? '/usr/bin/git', join(bin, 'git'));
  const stub = join(root, 'unused-provider-stub');
  writeFileSync(stub, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  const ccpDir = join(home, 'ccp', 'bin');
  const localBin = join(home, '.local', 'bin');
  mkdirSync(ccpDir, { recursive: true, mode: 0o700 });
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  const claudeProtected = join(ccpDir, 'claude-protected');
  writeFileSync(claudeProtected, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  symlinkSync(claudeProtected, join(localBin, 'claude'));
  writeFileSync(marker, 'unchanged fixture');
  writeFileSync(join(project, '.project', 'policy.json'), '{"preferred":[],"deny":[]}');
  const originalEnv = { ...process.env };
  const clearEnv = () => { for (const key of Object.keys(process.env)) delete process.env[key]; };
  clearEnv();
  Object.assign(process.env, {
    HOME: home, LOOM_WORKER_TMP: root, TMPDIR: root, PATH: bin, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    LOOM_DESKTOP_NOTIFY: '0', LOOM_HERDR_LAYOUT: '0', LOOM_CODEX_BIN: stub, ...current,
  });
  t.after(() => { clearEnv(); Object.assign(process.env, originalEnv); });
  const { createSupervisor, openOar, openTui } = await loadDaemon(root);
  const clock = virtualClock(Date.now() + minute);
  const reset = clock.now() + 30 * minute;
  const profiles = [];
  const store = createAccountStore(project, { now: clock.now });
  const writePolicy = (accounts, accountScheduling) => writeFileSync(join(project, '.project', 'policy.json'),
    JSON.stringify({ preferred: [], deny: [], delivery: { coalesceMs: 0 }, accounts, accountScheduling }));
  function makeProfile(cli, accountRef, model = targetModel) {
    const configDir = join(root, accountRef);
    mkdirSync(configDir, { mode: 0o700 });
    return { cli, accountRef, configDir, models: [model] };
  }
  function addProfile(cli, accountRef, usedPercent, model = targetModel) {
    const profile = makeProfile(cli, accountRef, model);
    profiles.push(profile);
    store.observe([{
      cli, account_ref: accountRef, bucket: 'primary', used_percent: usedPercent, resets_at: reset,
      observed_at: clock.now(), source: cli === 'codex' ? 'codex-rollout' : 'claude-headless',
    }]);
    return profile;
  }
  const launches = [];
  const tuiLaunches = [];
  const reports = [];
  let supervisor;
  const start = () => supervisor ??= createSupervisor(project, {
    report: line => reports.push(line), now: clock.now,
    externalNotification: async () => {},
    ...(refreshExecutable && { accountOptions: { executables: { claude: refreshExecutable(root) } } }),
    ...(trackTurns && { window: 2 * minute, sealWindow: 2 * minute, partialWindow: minute }),
    schedulingOptions: {
      ...(!policyOnly && { readConfig: () => ({ enabled: true, profiles, maxUsedPercent: 85, nearResetMs: 5 * minute }) }),
      setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    },
    sessionOptions: {
      ...(captureTui && {
        getPane: async () => undefined,
        async openPane(...args) {
          const opened = await openTui(...args);
          const { env, unset } = opened.terminal;
          const inherited = Object.entries(process.env).filter(([key]) => !unset.includes(key));
          const overrides = Object.entries(env).map(([key, value]) => [key, String(value)]);
          tuiLaunches.push(Object.fromEntries([...inherited, ...overrides]));
          return opened;
        },
      }),
      open: async (row, _project, resume, launch) => {
        let observer, rawObserver, active;
        let seq = 0;
        const id = resume ?? 'fixture-' + launches.length;
        const emit = (kind, fields = {}) => observer?.({
          kind, ...fields, agentPath: [], sessionId: id, seq: seq++, receivedAt: clock.now(),
        });
        const end = outcome => {
          emit('turn_ended', { inputId: active?.inputId, outcome });
          active = undefined;
        };
        const record = {
          row, resume, launch, prompts: [], disposed: false,
          liveAtOpen: projectIndex(project).query().filter(item => item.endedAt === null).map(item => item.addr),
          exhaust() {
            assert.equal(typeof observer, 'function');
            end({ kind: 'failed', failure: 'rate_limited', resetsAt: reset, retryAt: reset });
          },
          quota(usedPercent) {
            assert.equal(typeof rawObserver, 'function');
            const native = {
              type: 'rate_limit_event', session_id: id, timestamp: new Date(clock.now()).toISOString(),
              rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour',
                utilization: usedPercent / 100, resetsAt: new Date(reset).toISOString() },
            };
            rawObserver({ kind: 'frame', sessionId: id, agentPath: [], seq: seq++, receivedAt: clock.now(),
              body: { type: native.type, native, events: [] } });
          },
          isActive: () => Boolean(active),
          finish(body) {
            assert.ok(active, 'fixture must receive the startup message before finishing');
            emit('text_delta', { phase: 'final_answer', text: body });
            end({ kind: 'completed' });
          },
        };
        launches.push(record);
        return {
          id, cliVersion: '2.1.331', records: () => [],
          status: () => ({ value: active
            ? { kind: 'running', sinceSeq: active.sinceSeq, lastEventAt: active.at } : { kind: 'idle' } }),
          nativeSessionFile: async () => undefined,
          events(fn) { observer = fn; return () => { observer = undefined; }; },
          rawEvents(fn) { rawObserver = fn; return () => { rawObserver = undefined; }; },
          async prompt(input) {
            const requestId = randomUUID();
            if (trackTurns) {
              record.prompts.push(input);
              active = { inputId: deliveryId(input), sinceSeq: seq, at: clock.now() };
              emit('turn_started', { requestId, input });
              emit('turn_active', { inputId: active.inputId });
            }
            return { kind: 'accepted', requestId, seq: seq - 1 };
          },
          dispose: async () => { record.disposed = true; },
        };
      },
    },
  });
  t.after(() => supervisor?.shutdown());
  async function shutdown() {
    await supervisor?.shutdown();
    supervisor = undefined;
  }
  const daemon = {
    handle: (...args) => start().handle(...args),
    tick: () => start().tick(),
  };
  const spawnArgs = (task, cli = 'claude', role = 'worker') => ({
    project, cwd: project, role, task, wave: 'wave-1', model: targetModel, cli, mode: 'headless', effort: 'medium',
    prompt: 'A synthetic offline request',
  });
  const spawn = (...args) => daemon.handle('spawn', spawnArgs(...args));
  const read = path => JSON.parse(readFileSync(join(project, '.project', path), 'utf8'));
  const write = (path, value) => writeFileSync(join(project, '.project', path), JSON.stringify(value), { mode: 0o600 });
  return { addProfile, makeProfile, clock, current, daemon, launches, tuiLaunches, marker, read, reports, openOar, project,
    reset, shutdown, spawn, spawnArgs, store, write, writePolicy };
}

test('bound Claude headless launch clears the inherited secure storage selector in sessions and OAR', async t => {
  const f = await fixture(t);
  process.env[secureStorageDir] = f.current.CLAUDE_CONFIG_DIR;
  const account = f.addProfile('claude', 'isolated', 12);
  const { session } = await f.spawn('headless-secure-storage');
  const direct = await f.openOar(session, f.project, undefined, { account });
  for (const launch of [direct, f.launches[0].launch]) {
    const env = oarChildEnv(launch.env);
    assert.equal(env.CLAUDE_CONFIG_DIR, account.configDir);
    assert.ok(!Object.hasOwn(env, secureStorageDir), 'bound headless child must omit the inherited secure storage selector');
  }
  assert.ok(!Object.hasOwn(oarChildEnv(direct.probeEnv), secureStorageDir), 'bound Claude probe must omit the inherited selector');
  assert.equal(process.env[secureStorageDir], f.current.CLAUDE_CONFIG_DIR);
});

test('bound Claude TUI launch explicitly unsets the inherited secure storage selector', async t => {
  const f = await fixture(t, { captureTui: true });
  process.env[secureStorageDir] = f.current.CLAUDE_CONFIG_DIR;
  const account = f.addProfile('claude', 'isolated', 12);
  await f.daemon.handle('spawn', { ...f.spawnArgs('tui-secure-storage'), mode: 'tui' });
  assert.equal(f.tuiLaunches.length, 1);
  assert.equal(f.tuiLaunches[0].CLAUDE_CONFIG_DIR, account.configDir);
  assert.ok(!Object.hasOwn(f.tuiLaunches[0], secureStorageDir), 'bound TUI child must omit the inherited secure storage selector');
  assert.equal(process.env[secureStorageDir], f.current.CLAUDE_CONFIG_DIR);
});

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

test('default account scheduling launches without switching away from an account above 85 percent', async t => {
  const f = await fixture(t, { policyOnly: true });
  const primary = f.addProfile('claude', 'primary', 91);
  const backup = f.addProfile('claude', 'backup', 20);
  f.writePolicy({ profiles: [primary, backup] });

  const { session, queued } = await f.spawn('default-over-threshold');
  assert.ok(session);
  assert.equal(queued, undefined);
  assert.equal(f.launches[0].launch?.env?.CLAUDE_CONFIG_DIR, undefined);
  assert.deepEqual((await f.daemon.handle('status', {})).scheduleQueue, []);
});

test('default account scheduling still dispatches when all matching accounts are exhausted', async t => {
  const f = await fixture(t, { policyOnly: true, trackTurns: true });
  const profiles = ['primary', 'backup'].map(ref => f.addProfile('claude', ref, 100));
  f.writePolicy({ profiles });
  for (const { accountRef } of profiles) {
    f.store.observeIncidents([{ cli: 'claude', account_ref: accountRef, status: 'quota-wait',
      session_id: 'synthetic-' + accountRef, observed_at: f.clock.now(), resets_at: f.reset }]);
  }

  const { session, queued } = await f.spawn('default-exhausted');
  assert.ok(session, 'normal dispatch must start a worker even when all configured accounts are exhausted');
  assert.equal(queued, undefined);
  await f.daemon.tick();
  assert.ok(f.launches[0].prompts[0]);
  assert.deepEqual((await f.daemon.handle('status', {})).scheduleQueue, []);
});

test('disabling account scheduling stops quota recovery for an already bound worker', async t => {
  const f = await fixture(t, { policyOnly: true, trackTurns: true });
  const profiles = ['primary', 'backup'].map(ref => f.addProfile('claude', ref, 20));
  f.writePolicy({ profiles }, { enabled: true });
  await f.spawn('bound-before-disable');
  await f.daemon.tick();
  const [original] = f.launches;
  assert.ok(original.launch?.env?.CLAUDE_CONFIG_DIR);

  f.writePolicy({ profiles });
  original.exhaust();
  await f.daemon.tick();
  assert.equal(original.disposed, false);
  assert.equal(f.launches.length, 1);
  assert.deepEqual((await f.daemon.handle('status', {})).scheduleQueue, []);
});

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

test('C6 queues an exhausted worker only when its CLI and model have no healthy account, notifies Super and retries once', async t => {
  const { addProfile, clock, daemon, launches, reports, reset, spawn } = await fixture(t);
  const first = addProfile('claude', 'primary', 11);
  addProfile('claude', 'other-model', 0, 'alternative-model');
  addProfile('codex', 'other-cli', 0);
  const { session: superSession } = await spawn('super-fixture', 'claude', 'super');
  const launched = await spawn('recover-card');
  const worker = launches.find(({ row }) => row.addr === launched.session.addr);
  worker.exhaust();
  await daemon.tick();
  const status = await daemon.handle('status', {});
  assert.equal(status.scheduleQueue?.length, 1, 'a native rate-limit result must persist the worker card in the queue');
  const item = status.scheduleQueue[0];
  assert.deepEqual([item.task, item.wave, item.reason, item.resetsAt], ['recover-card', 'wave-1', 'quota-wait', reset]);
  assert.equal(worker.disposed, true);
  assert.equal(worker.launch.env.CLAUDE_CONFIG_DIR, first.configDir);
  assert.equal(launches.length, 2, 'a different model or CLI must never take over the card');
  const { notifications } = await daemon.handle('notifications', {}, superSession.addr);
  const notices = notifications.filter(event => event.type === 'account-scheduling-unavailable');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].pushRoute, superSession.addr);
  assert.ok(notices[0].text.includes(new Date(reset).toISOString()), 'Super must receive the expected recovery time');
  assert.equal(clock.pending(), 1);
  await clock.advance(reset - 1);
  assert.equal(launches.length, 2);
  await clock.advance(reset);
  assert.equal(launches.length, 3, reports.join('\n'));
  assert.notEqual(launches[2].row.addr, launched.session.addr);
  assert.deepEqual([launches[2].row.task, launches[2].row.cli, launches[2].row.model],
    ['recover-card', 'claude', targetModel]);
  assert.deepEqual((await daemon.handle('board', {})).scheduleQueue, []);
  await clock.advance(reset + minute);
  assert.equal(launches.length, 3);
  assert.equal(clock.pending(), 0);
});

test('C6 immediately resumes an exhausted worker on a healthy account for the same CLI and model', async t => {
  const f = await fixture(t, { trackTurns: true });
  const primary = f.addProfile('claude', 'primary', 11);
  const backup = f.addProfile('claude', 'backup', 42);
  f.addProfile('claude', 'other-model', 0, 'alternative-model');
  f.addProfile('codex', 'other-cli', 0);
  const { session: original } = await f.spawn('immediate-recovery');
  await f.daemon.tick();
  const [worker] = f.launches;
  assert.equal(worker.launch.env.CLAUDE_CONFIG_DIR, primary.configDir);
  assert.ok(worker.prompts[0], 'the original worker must be running on the primary account');

  const interruptedAt = f.clock.now();
  worker.exhaust();
  await f.daemon.tick();
  const { scheduleQueue } = await f.daemon.handle('status', {});
  assert.deepEqual(scheduleQueue, [], 'a healthy matching backup must resume the card without waiting for reset');
  assert.equal(f.clock.now(), interruptedAt);
  assert.ok(f.clock.now() < f.reset);
  assert.equal(worker.disposed, true);
  assert.equal(f.launches.length, 2);
  const replacement = f.launches[1];
  assert.notEqual(replacement.row.addr, original.addr);
  assert.ok(!replacement.liveAtOpen.includes(original.addr), 'the exhausted worker must stop before the replacement starts');
  assert.deepEqual([replacement.row.task, replacement.row.cli, replacement.row.model],
    [original.task, original.cli, original.model]);
  assert.equal(replacement.launch.env.CLAUDE_CONFIG_DIR, backup.configDir);

  await f.daemon.tick();
  const prompt = replacement.prompts[0];
  assert.ok(prompt.includes(resumedHeading));
  assert.match(prompt, /resuming after a quota interruption/i);
  assert.match(prompt, /before making any changes, verify the branch, SHA, WIP, and active rulings/i);
  assert.ok(prompt.includes(f.spawnArgs(original.task).prompt));
  await f.clock.advance(f.reset);
  assert.equal(f.launches.length, 2, 'the original deadline must not launch a duplicate');
});

test('C6 prefixes only a resumed worker prompt with worktree guidance and automatic follow-up forwarding', async t => {
  const f = await fixture(t, { trackTurns: true });
  f.addProfile('claude', 'only-account', 12);
  const { session: original } = await f.spawn('interrupted-card');
  await f.daemon.tick();
  f.launches[0].exhaust();
  await f.daemon.tick();
  assert.equal((await f.spawn('first-dispatch')).queued?.task, 'first-dispatch');
  await f.clock.advance(f.reset);
  await f.daemon.tick();
  const retry = f.launches.find(({ row }) => row.task === original.task && row.addr !== original.addr);
  const first = f.launches.find(({ row }) => row.task === 'first-dispatch');
  assert.ok(retry?.prompts[0]);
  assert.ok(first?.prompts[0]);
  const originalPrompt = f.spawnArgs(original.task).prompt;
  assert.doesNotMatch(first.prompts[0], /Loom quota resumption|Previous worker address/);
  assert.ok(first.prompts[0].includes(originalPrompt));
  const prefixAt = retry.prompts[0].indexOf(resumedHeading);
  const originalAt = retry.prompts[0].indexOf(originalPrompt);
  assert.ok(prefixAt >= 0 && originalAt > prefixAt, 'the quota resumption notice must precede the original prompt');
  const notice = retry.prompts[0].slice(prefixAt, originalAt);
  assert.match(notice, /resuming after a quota interruption/i);
  assert.ok(notice.includes('Previous worker address: ' + original.addr));
  assert.match(notice, /before making any changes, verify the branch, SHA, WIP, and active rulings/i);
  assert.match(notice, /(?=[^\n]*\bloomd\b)(?=[^\n]*\bautomatically\b)[^\n]*(?:forward|rerout|redirect|transfer)/i);
  assert.match(notice, /(?:follow-up|additional|appended) messages[^\n]*(?:previous|old) (?:worker|address)/i);
  assert.match(notice, /no(?:t)? need to (?:read|check)[^\n]*(?:separat|old|previous)|no separate (?:reading|lookup)/i);
});

async function interruptedChild(t) {
  const f = await fixture(t, { trackTurns: true });
  f.addProfile('claude', 'only-account', 12);
  const { session: parent } = await f.spawn('parent', 'claude', 'leader');
  await f.daemon.tick();
  const { session: original } = await f.daemon.handle('spawn', f.spawnArgs('interrupted-child'), parent.addr);
  await f.daemon.tick();
  const parentLaunch = f.launches.find(({ row }) => row.addr === parent.addr);
  const originalLaunch = f.launches.find(({ row }) => row.addr === original.addr);
  const resume = async () => {
    originalLaunch.exhaust();
    await f.daemon.tick();
    await f.clock.advance(f.reset);
    const replacement = f.launches.find(({ row }) => row.task === original.task && row.addr !== original.addr);
    assert.ok(replacement);
    return replacement;
  };
  return { f, parent, parentLaunch, original, originalLaunch, resume };
}

test('C6 wakes the parent once with a durable resumption notice carrying both worker addresses', async t => {
  const { f, parent, parentLaunch, original, resume } = await interruptedChild(t);
  parentLaunch.finish('NOREPLY dispatch recorded');
  const replacement = await resume();
  assert.equal(replacement.row.parent, parent.addr);
  await f.daemon.tick();
  await f.daemon.tick();
  const { notifications } = await f.daemon.handle('notifications', { project: f.project }, parent.addr);
  const notices = notifications.filter(notice => notice.type === 'worker-schedule-resumed' && notice.addr === parent.addr &&
    notice.text.includes(original.addr) && notice.text.includes(replacement.row.addr));
  assert.equal(notices.length, 1, 'the parent must be told both addresses before the replacement finishes');
  assert.equal(notices[0].previousAddr, original.addr);
  assert.equal(notices[0].workerAddr, replacement.row.addr);
  assert.ok(!notices[0].logOnly, 'the resumption notice must be eligible to wake the parent');
  assert.equal(notices[0].pushRoute, parent.addr);
  const wakes = parentLaunch.prompts.filter(prompt => prompt.includes(original.addr) && prompt.includes(replacement.row.addr));
  assert.equal(wakes.length, 1, 'the notice must reach the parent without a manual notification read');
});

test('C6 sends follow-ups addressed to the retired worker to its replacement and marks the receipt', async t => {
  const { f, parent, original, originalLaunch, resume } = await interruptedChild(t);
  const replacement = await resume();
  const text = 'Continue with the isolated regression case';
  const sent = await f.daemon.handle('send', { target: original.addr, text, mode: 'queue' }, parent.addr);
  assert.equal(sent.reroutedFrom, original.addr);
  assert.equal(sent.redirectedTo, replacement.row.addr);
  await f.daemon.tick();
  replacement.finish('NOREPLY startup complete');
  await f.daemon.tick();
  await f.daemon.tick();
  assert.equal(replacement.prompts.filter(prompt => deliveryId(prompt) === sent.deliveryId && prompt.includes(text)).length, 1);
  assert.ok(!originalLaunch.prompts.some(prompt => prompt.includes(text)));
});

test('C6 carries an undelivered follow-up for the exhausted worker to its replacement', async t => {
  const { f, parent, original, originalLaunch, resume } = await interruptedChild(t);
  const text = 'Apply this follow-up after the startup turn';
  const sent = await f.daemon.handle('send', { target: original.addr, text, mode: 'queue' }, parent.addr);
  assert.equal(sent.status, 'queued');
  const replacement = await resume();
  await f.daemon.tick();
  replacement.finish('NOREPLY startup complete');
  await f.daemon.tick();
  await f.daemon.tick();
  assert.equal(replacement.prompts.filter(prompt => deliveryId(prompt) === sent.deliveryId && prompt.includes(text)).length, 1);
  assert.ok(!originalLaunch.prompts.some(prompt => prompt.includes(text)));
});

function recordedRefresh(root) {
  const ccpDir = join(root, 'home', 'ccp', 'bin');
  const executable = join(root, 'home', '.local', 'bin', 'claude');
  mkdirSync(ccpDir, { recursive: true, mode: 0o700 });
  const target = join(ccpDir, 'claude-protected');
  writeFileSync(target, `#!/bin/sh
exec "${process.execPath}" "${target}.cjs" "$@"
`, { mode: 0o700 });
  writeFileSync(target + '.cjs', `
    const { appendFileSync, readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const args = process.argv.slice(2).join(' ');
    const configDir = process.env.CLAUDE_CONFIG_DIR;
    appendFileSync(${JSON.stringify(join(root, 'refresh-calls.jsonl'))}, JSON.stringify({ configDir, args }) + '\\n');
    if (args === 'auth status --json') {
      console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
    } else if (args === '--version') {
      console.log('2.1.331 (Claude Code)');
    } else if (args === '-p /usage --no-session-persistence --output-format json') {
      const used = readFileSync(join(configDir, 'fixture-usage.txt'), 'utf8');
      console.log(JSON.stringify({
        type: 'result', subtype: 'success', is_error: false, local_command: 'usage', num_turns: 0,
        duration_api_ms: 0, total_cost_usd: 0, result: 'Current session: ' + used + '% used',
      }));
    } else {
      process.exitCode = 2;
    }
  `);
  return executable;
}

test('policy profiles reach default account refresh and refreshed usage changes worker selection', async t => {
  const f = await fixture(t, { policyOnly: true, refreshExecutable: recordedRefresh });
  const primary = f.makeProfile('claude', 'a-primary');
  const backup = f.makeProfile('claude', 'b-backup');
  f.writePolicy({ profiles: [primary, backup] }, { enabled: true });
  const setUsage = (profile, used) =>
    writeFileSync(join(profile.configDir, 'fixture-usage.txt'), String(used));
  setUsage(primary, 69);
  setUsage(backup, 23);

  const refreshed = await f.daemon.handle('accounts-refresh', {});
  const calls = readFileSync(join(f.project, '..', 'refresh-calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(new Set(calls.map(call => call.configDir)), new Set([primary.configDir, backup.configDir]),
    'default refresh must run separately in each policy directory');
  assert.deepEqual(Object.values(refreshed.outcomes).map(outcome => outcome.status), ['ok', 'ok']);
  await f.spawn('after-first-refresh');
  assert.equal(f.launches.at(-1).launch?.env?.CLAUDE_CONFIG_DIR, backup.configDir);

  await f.clock.advance(f.clock.now() + minute);
  setUsage(primary, 13);
  setUsage(backup, 71);
  await f.daemon.handle('accounts-refresh', {});
  await f.spawn('after-second-refresh');
  assert.equal(f.launches.at(-1).launch?.env?.CLAUDE_CONFIG_DIR, primary.configDir);
  const { snapshots } = f.read('loomd/accounts.json');
  assert.deepEqual(new Map(snapshots.filter(row => row.source === 'claude-cli')
    .map(row => [row.account_ref, row.used_percent])), new Map([[primary.accountRef, 13], [backup.accountRef, 71]]));
});

test('bound passive Claude usage is charged to the selected policy account and changes worker selection', async t => {
  const f = await fixture(t, { policyOnly: true });
  const primary = f.makeProfile('claude', 'a-primary');
  const backup = f.makeProfile('claude', 'b-backup');
  f.writePolicy({ profiles: [primary, backup] }, { enabled: true });

  const { session } = await f.spawn('passive-source');
  const first = f.launches.at(-1);
  assert.equal(first.launch?.env?.CLAUDE_CONFIG_DIR, primary.configDir);
  first.quota(91);
  await f.daemon.tick();

  const { snapshots } = f.read('loomd/accounts.json');
  const passive = snapshots.filter(row => row.source === 'claude-headless');
  assert.deepEqual(passive.map(row => [row.session_id, row.account_ref, row.used_percent]),
    [[session.sessionId, primary.accountRef, 91]]);
  await f.spawn('after-passive-usage');
  assert.equal(f.launches.at(-1).launch?.env?.CLAUDE_CONFIG_DIR, backup.configDir);
});

const queueStatePath = 'loomd/schedule-queue.json';

function pendingCard(f, task, { previousAddr, resetsAt = f.clock.now() } = {}) {
  const request = f.spawnArgs(task);
  return {
    id: 'retry-' + task, task, wave: request.wave, cli: request.cli, model: request.model, reason: 'quota-wait',
    resetsAt, request, ...(previousAddr && { previousAddr }),
  };
}

test('default account scheduling leaves persisted retries dormant until it is enabled', async t => {
  const f = await fixture(t, { policyOnly: true });
  const ready = f.addProfile('claude', 'ready', 12);
  f.writePolicy({ profiles: [ready] });
  const entry = pendingCard(f, 'dormant-retry');
  f.write(queueStatePath, { version: 1, pending: [entry], completed: [] });

  await f.daemon.tick();
  await f.clock.advance(entry.resetsAt);
  assert.equal(f.launches.length, 0);
  assert.deepEqual(f.read(queueStatePath).pending, [entry]);

  f.writePolicy({ profiles: [ready] }, { enabled: true });
  await f.daemon.tick();
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].row.task, entry.task);
  assert.deepEqual((await f.daemon.handle('status', {})).scheduleQueue, []);
});

test('invariant idempotency restart adopts the durable retry job at its original address before acknowledging the queue', async t => {
  const f = await fixture(t);
  f.addProfile('claude', 'ready', 12);
  const entry = pendingCard(f, 'durable-retry');
  const { session } = await f.spawn(entry.task);
  const jobPath = 'loomd/sessions/' + session.addr + '.json';
  const job = f.read(jobPath);
  await f.shutdown();
  // Crash image after the retry job and index entry commit, before queue acknowledgement.
  f.write(jobPath, { ...job, scheduleQueueId: entry.id });
  f.write(queueStatePath, { version: 1, pending: [entry], completed: [] });

  await f.daemon.tick();
  await f.clock.advance(entry.resetsAt);
  await f.daemon.tick();
  const status = await f.daemon.handle('status', {});
  assert.deepEqual(status.sessions.map(row => row.addr), [session.addr]);
  assert.deepEqual([...new Set(f.launches.map(launch => launch.row.addr))], [session.addr]);
  assert.ok(f.launches.slice(1).every(launch => launch.resume === session.sessionId));
  assert.deepEqual(f.read(queueStatePath).completed, [entry.id],
    'restart must acknowledge the pending retry against the durable job');
  assert.deepEqual(status.scheduleQueue, []);
});

test('invariant persistence restart stops the original worker before dispatching its persisted retry', async t => {
  const f = await fixture(t);
  f.addProfile('claude', 'ready', 12);
  const { session: original } = await f.spawn('persisted-retry');
  const entry = pendingCard(f, original.task, { previousAddr: original.addr, resetsAt: f.reset });
  await f.shutdown();
  // Crash image after queue persistence and before the original worker stop.
  assert.equal(projectIndex(f.project).query({ addr: original.addr })[0].endedAt, null);
  f.write(queueStatePath, { version: 1, pending: [entry], completed: [] });

  await f.daemon.tick();
  await f.clock.advance(f.reset - 1);
  assert.ok(f.launches.every(launch => launch.row.addr === original.addr), 'retry must wait for the reset');
  await f.clock.advance(f.reset);
  const [retry, duplicate] = f.launches.filter(launch => launch.row.addr !== original.addr);
  assert.ok(retry, 'restart must dispatch the persisted retry at the deadline');
  assert.equal(duplicate, undefined);
  assert.ok(!retry.liveAtOpen.includes(original.addr), 'the original worker must already be stopped at retry launch');
  assert.notEqual(projectIndex(f.project).query({ addr: original.addr })[0].endedAt, null);
  assert.equal(retry.row.task, original.task);
  assert.deepEqual((await f.daemon.handle('status', {})).scheduleQueue, []);
});

test('invariant idempotency a barrier waits for its queued card and publishes one result including the resumed card', async t => {
  const f = await fixture(t, { trackTurns: true });
  f.writePolicy();
  f.addProfile('claude', 'primary', 12);
  const { session: leader } = await f.spawn('leader', 'claude', 'leader');
  await f.daemon.tick();
  const barrier = task => f.daemon.handle('spawn', {
    ...f.spawnArgs(task), deliver: 'barrier', barrier: 'schedule-barrier',
  }, leader.addr);
  const { session: peer } = await barrier('peer-card');
  const { session: exhausted } = await barrier('queued-card');
  const launchFor = addr => f.launches.find(launch => launch.row.addr === addr);
  const batches = () => f.read('inbox/state.json').messages.filter(message => message.waveBatch);
  await f.daemon.tick();
  launchFor(peer.addr).finish('DONE peer-card');
  launchFor(exhausted.addr).exhaust();
  await f.daemon.tick();
  launchFor(leader.addr).finish('dispatch sealed');
  await f.daemon.tick();

  await f.clock.advance(f.clock.now() + 5 * minute);
  await f.daemon.tick();
  assert.deepEqual(batches(), [], 'a queued logical member keeps the sealed barrier open past its ordinary deadline');
  const pending = (await f.daemon.handle('status', {})).scheduleQueue;
  assert.deepEqual(pending?.map(entry => entry.task), ['queued-card']);

  await f.clock.advance(f.reset);
  await f.daemon.tick();
  const retries = f.launches.filter(({ row }) => row.task === 'queued-card' && row.addr !== exhausted.addr);
  assert.equal(retries.length, 1);
  await f.daemon.tick();
  // The resumption notice (and WORKER-REAP-2 2x TTL alert after the 30-minute
  // clock jump) start parent turns. Complete them so the barrier result can
  // enter the parent's inbox after the replacement reports.
  launchFor(leader.addr).finish('NOREPLY quota resumption recorded');
  retries[0].finish('DONE queued-card');
  for (let i = 0; i < 6; i++) {
    await f.daemon.tick();
    const [pendingBatch] = batches();
    if (pendingBatch && launchFor(leader.addr).prompts.some(prompt => deliveryId(prompt) === pendingBatch.id)) break;
    if (launchFor(leader.addr).isActive()) launchFor(leader.addr).finish('NOREPLY');
  }
  const [batch, duplicate] = batches();
  assert.ok(batch, 'the barrier must publish after the resumed card completes');
  assert.equal(duplicate, undefined);
  assert.equal(batch.target.addr, leader.addr);
  assert.match(batch.text, /DONE peer-card/);
  assert.match(batch.text, /DONE queued-card/);
  assert.doesNotMatch(batch.text, /FAILED queued-card|STUCK queued-card/);
  assert.equal(launchFor(leader.addr).prompts.filter(prompt => deliveryId(prompt) === batch.id).length, 1);
});
