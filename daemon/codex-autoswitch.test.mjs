import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from '../fixtures/test-process.mjs';
import { readAccountScheduling, readCodexAutoSwitch, readPolicy } from '../cli/policy.mjs';
import {
  ROOM_MARGIN,
  SPENT_SHARE,
  computeRoomLeft,
  createCodexAutoSwitch,
  isQuotaUsedUp,
  isResetPassed,
  isUsedPast,
  quotaBackAt,
} from './codex-autoswitch.mjs';
import { createSupervisor } from './supervisor.mjs';
import { createCodexVault } from '../lib/accounts/codex-vault/index.mjs';
import { refreshAccounts } from './account-refresh.mjs';

const AUTH_FILE = ['auth', 'json'].join('.');

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig-autoswitch-test`;
}

function makeFakeAuth({ accountId, email, plan = 'pro', refreshToken, expEpochSec = Math.floor(Date.parse('2026-12-15T00:00:00Z') / 1000) }) {
  const idToken = makeJwt({
    sub: `sub_${accountId}`,
    email,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan },
  });
  const accessToken = makeJwt({
    sub: `sub_${accountId}`,
    exp: expEpochSec,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan },
  });
  return JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-11-27T10:00:00.000Z',
    tokens: {
      account_id: accountId,
      id_token: idToken,
      access_token: accessToken,
      refresh_token: refreshToken,
    },
  });
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('policy accounts.codexAutoSwitch defaults to disabled and rejects ~/.codex', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-autoswitch-policy-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'proj');
  const home = join(root, 'home');
  mkdirSync(join(project, '.project'), { recursive: true });
  mkdirSync(home, { recursive: true });

  // Unset in policy => enabled MUST be false, thresholdPercent=85, cooldownMs=300000
  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({}));
  const defaults = readCodexAutoSwitch(project, { env: { HOME: home } });
  assert.equal(defaults.enabled, false);
  assert.equal(readAccountScheduling(project).enabled, false);
  assert.equal(defaults.thresholdPercent, 85);
  assert.equal(defaults.cooldownMs, 300_000);
  assert.equal(defaults.codexHome, join(home, '.loom', 'codex-home'));

  // Reject global ~/.codex in policy validation
  writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({
    accounts: {
      codexAutoSwitch: {
        enabled: true,
        codexHome: join(home, '.codex'),
      },
    },
  }));
  assert.throws(() => readPolicy(project), /codexAutoSwitch|codexHome|\.codex/i);
});

test('default-off invariant: enabled=false or unset produces 0 switches even at 99% or quota-wait', async () => {
  let switchCalls = 0;
  let notifyCalls = 0;
  const now = () => Date.parse('2026-11-27T10:30:00.000Z');
  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: false, thresholdPercent: 85, cooldownMs: 300_000, codexHome: '/tmp/loom-codex-home' }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: '/tmp/loom-codex-home' },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async () => { switchCalls += 1; return { ok: true, switched: true }; },
    notifySuper: () => { notifyCalls += 1; },
    now,
  });

  const resThreshold = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [{ cli: 'codex', account_ref: 'acct_a', used_percent: 99, resets_at: '2026-11-27T15:00:00.000Z' }],
  });
  assert.equal(resThreshold.switched, false);
  assert.equal(resThreshold.action, 'disabled');

  const resQuotaWait = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    incidents: [{ cli: 'codex', account_ref: 'acct_a', status: 'quota-wait', resetsAt: Date.parse('2026-11-27T15:00:00.000Z') }],
  });
  assert.equal(resQuotaWait.switched, false);
  assert.equal(resQuotaWait.action, 'disabled');
  assert.equal(switchCalls, 0);
  assert.equal(notifyCalls, 0);
});

test('C52 production paths never wire automatic Codex mutations', () => {
  const supervisor = readFileSync(new URL('./supervisor.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(supervisor, /(?:create|read)CodexAutoSwitch|codexAutoSwitch\.evaluate/);
  assert.equal([...supervisor.matchAll(/\.switchCodexAccount\(/g)].length, 1);
  const cli = readFileSync(new URL('../cli/accounts.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(cli, /\.(?:switchAccount|addAccount|removeAccount)\(|codex-reset-consume\.mjs/);
});

test('invariant [egress] enabled legacy policy cannot trigger manual Codex mutations', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loom-disabled-switch-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.project'));
  const codexHome = join(home, 'cx');
  writeFileSync(join(home, '.project', 'policy.json'), JSON.stringify({
    accounts: { codexAutoSwitch: { enabled: true, codexHome } }, accountScheduling: { enabled: true },
  }));
  let switches = 0;
  const clock = () => Date.parse('2026-11-29T00:00:00Z');
  const supervisor = createSupervisor(home, { now: clock, report: () => {}, accountOptions: {
    env: { HOME: home }, autoRefresh: { enabled: false, providers: ['codex'] },
    refresh: async () => ({ observations: [
      { cli: 'codex', account_ref: 'alpha', source: 'codex-wham-direct', observed_at: new Date(clock()).toISOString(), used_percent: 99 },
      { cli: 'codex', account_ref: 'beta', source: 'codex-wham-direct', observed_at: new Date(clock()).toISOString(), used_percent: 10 },
    ], outcomes: { codex: { cli: 'codex', status: 'ok' } } }),
    codexAutoSwitchOptions: {
      listVaultAccounts: async () => [{ id: 'alpha', active: true, boundCodexHome: codexHome }, { id: 'beta', active: false }],
      switchCodexAccount: async () => { switches++; return { ok: true }; },
    },
  } });
  t.after(() => supervisor.shutdown());
  await supervisor.accountAutoRefresh.refresh({ providers: ['codex'], force: true, reason: 'timer' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(switches, 0);
});

test('manual Codex info never starts a native fallback', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loom-read-only-info-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const binary = join(home, 'codex');
  const log = join(home, 'called');
  writeFileSync(binary, `#!/bin/sh\n: > '${log}'\n`, { mode: 0o700 });
  const result = await refreshAccounts({ providers: ['codex'], executables: { codex: binary },
    env: { HOME: home }, lockDir: join(home, 'locks'), codexDirectUsage: true, force: true });
  assert.equal(existsSync(log), false);
  assert.equal(result.outcomes.codex.reason, 'dedicated-auth-unavailable');
});

test('invariant [egress] manual Codex info probes only the designated active home', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'loom-only-active-info-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const accounts = ['active', 'archived'].map(accountRef => {
    const configDir = join(home, accountRef);
    mkdirSync(configDir);
    writeFileSync(join(configDir, AUTH_FILE), makeFakeAuth({ accountId: accountRef }), { mode: 0o600 });
    return { cli: 'codex', accountRef, configDir };
  });
  const probed = [];
  await refreshAccounts({ providers: ['codex'], accounts, env: { HOME: home, LOOM_CODEX_HOME: accounts[0].configDir },
    now: () => Date.parse('2026-11-29T00:00:00Z'), force: true, codexDirectUsage: true,
    executables: { codex: join(home, 'absent') }, fetchImpl: async (_, init) => {
      probed.push(init.headers['ChatGPT-Account-Id'] ?? init.headers['chatgpt-account-id']);
      return new Response('{"plan_type":"pro","rate_limit_reset_credits":{"available_count":0}}');
    } });
  assert.deepEqual(probed, ['active']);
});

test('enabled auto-switch selects healthy archived account B (skipping exhausted C) and never changes model (C5)', async () => {
  const switches = [];
  const currentTime = Date.parse('2026-11-27T10:30:00.000Z');
  const codexHome = '/tmp/loom-codex-home-c5';

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_c', alias: 'charlie', active: false, boundCodexHome: null },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async req => {
      switches.push(req);
      return { ok: true, switched: true, fromAccount: 'alpha', toAccount: req.targetAccount };
    },
    notifySuper: () => { throw new Error('should not notify super when healthy candidate exists'); },
    now: () => currentTime,
  });

  const res = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_a', used_percent: 85, resets_at: '2026-11-27T15:00:00.000Z' },
      { cli: 'codex', account_ref: 'acct_c', used_percent: 96, resets_at: '2026-11-27T14:00:00.000Z' },
      { cli: 'codex', account_ref: 'acct_b', used_percent: 12, resets_at: '2026-11-27T16:00:00.000Z' },
    ],
  });

  assert.equal(res.action, 'switched');
  assert.equal(res.switched, true);
  assert.equal(res.cli, 'codex');
  assert.equal(res.model, 'gpt-5.4');
  assert.equal(res.modelChanged, false);
  assert.equal(switches.length, 1);
  assert.equal(switches[0].codexHome, codexHome);
  assert.equal(switches[0].targetAccount, 'acct_b');
  assert.equal('model' in switches[0], false, 'hotswap request must not alter model');
});

test('cooldown debounce suppresses duplicate switches within cooldownMs', async () => {
  let clock = Date.parse('2026-11-27T10:30:00.000Z');
  const switches = [];
  const codexHome = '/tmp/loom-codex-home-cooldown';

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async req => {
      switches.push(req);
      return { ok: true, switched: true, fromAccount: 'alpha', toAccount: req.targetAccount };
    },
    notifySuper: () => {},
    now: () => clock,
  });

  const payload = {
    model: 'gpt-5.4',
    incidents: [{ cli: 'codex', account_ref: 'acct_a', status: 'quota-wait', resetsAt: clock + 3_600_000 }],
  };

  const first = await autoSwitch.evaluate(payload);
  assert.equal(first.switched, true);
  assert.equal(switches.length, 1);

  clock += 60_000; // still within 300_000ms cooldown
  const second = await autoSwitch.evaluate(payload);
  assert.equal(second.switched, false);
  assert.equal(second.action, 'cooldown');
  assert.equal(switches.length, 1);

  clock += 240_000; // cooldown elapsed
  const third = await autoSwitch.evaluate(payload);
  assert.equal(third.switched, true);
  assert.equal(switches.length, 2);
});

test('all accounts exhausted produces 0 switches and notifies Super with earliest resetsAt', async () => {
  const currentTime = Date.parse('2026-11-27T10:30:00.000Z');
  const earliestReset = Date.parse('2026-11-27T12:00:00.000Z');
  const laterReset = Date.parse('2026-11-27T15:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-exhausted';
  let switchCalls = 0;
  const notices = [];

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async () => { switchCalls += 1; return { ok: true, switched: true }; },
    notifySuper: notice => { notices.push(notice); },
    now: () => currentTime,
  });

  const res = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_a', used_percent: 92, resets_at: new Date(laterReset).toISOString() },
      { cli: 'codex', account_ref: 'acct_b', used_percent: 95, resets_at: new Date(earliestReset).toISOString() },
    ],
  });

  assert.equal(res.action, 'exhausted');
  assert.equal(res.switched, false);
  assert.equal(res.notifiedSuper, true);
  assert.equal(res.resetsAt, earliestReset);
  assert.equal(switchCalls, 0);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].resetsAt, earliestReset);
  assert.match(notices[0].text, /2026-11-27T12:00:00\.000Z/);
});

test('E2E 3-module integration: real FileVaultStorage + fake codex app-server stdio child + supervisor default wiring', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-e2e-codex-switch-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'proj');
  const home = join(root, 'home');
  const vaultDir = join(root, 'vault');
  const codexHome = join(root, 'codex-home');
  const lockDir = join(root, 'locks');
  mkdirSync(join(project, '.project'), { recursive: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(join(codexHome, 'sessions'), { recursive: true, mode: 0o700 });
  copyFileSync(new URL('../examples/policy.json', import.meta.url), join(project, '.project', 'policy.json'));

  // Pre-seed config.toml, models_cache.json, and sessions/rollout.jsonl
  writeFileSync(join(codexHome, 'config.toml'), 'cli_auth_credentials_store = "file"\n', { mode: 0o600 });
  const modelsCachePath = join(codexHome, 'models_cache.json');
  writeFileSync(modelsCachePath, JSON.stringify({ models: ['gpt-5.4'] }), { mode: 0o600 });
  const rolloutPath = join(codexHome, 'sessions', 'rollout.jsonl');
  writeFileSync(rolloutPath, '{"type":"session_meta","threadId":"thr-e2e-1"}\n{"type":"event","msg":"hello"}\n');
  const initialRolloutSha = sha256File(rolloutPath);

  // Seed real FileVaultStorage with alpha (active) and beta (inactive)
  const testEnv = { HOME: home, LOOM_CODEX_VAULT_DIR: vaultDir, LOOM_CODEX_HOME: codexHome, LOOM_ACCOUNT_LOCK_DIR: lockDir };
  let loginPayload = '';
  const vault = createCodexVault({
    env: testEnv,
    vaultDir,
    codexHome,
    lockDir,
    runOfficialLogin: async ({ codexHome: staging }) => {
      writeFileSync(join(staging, AUTH_FILE), loginPayload, { mode: 0o600 });
    },
  });
  loginPayload = makeFakeAuth({ accountId: 'acct_e2e_a', email: 'alpha.e2e@example.com', plan: 'pro', refreshToken: 'rt_alpha_v1' });
  await vault.addAccount({ alias: 'alpha', codexHome });
  loginPayload = makeFakeAuth({ accountId: 'acct_e2e_b', email: 'beta.e2e@example.com', plan: 'plus', refreshToken: 'rt_beta_v1' });
  await vault.addAccount({ alias: 'beta', codexHome });

  // Fake codex app-server stdio script
  const fakeAppServerScript = join(root, 'fake-app-server.cjs');
  const fakeCodex = join(root, 'fake-codex');
  writeFileSync(fakeCodex, '#!/bin/sh\nexec "' + process.execPath + '" "' + fakeAppServerScript + '" "$@"\n', { mode: 0o700 });
  testEnv.LOOM_CODEX_BIN = fakeCodex;
  writeFileSync(fakeAppServerScript, `
    const fs = require('node:fs');
    const path = require('node:path');
    const readline = require('node:readline');
    const authPath = path.join(process.env.CODEX_HOME, ${JSON.stringify(AUTH_FILE)});
    const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', line => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ id: msg.id, result: { codexHome: process.env.CODEX_HOME } }) + '\\n');
      } else if (msg.method === 'account/read') {
        if (process.argv[3] !== 'proxy' || msg.params.refreshToken !== false) process.exit(3);
        process.stdout.write(JSON.stringify({ id: msg.id, result: { account: { type: 'chatgpt', accountId: auth.tokens.account_id } } }) + '\\n');
      } else if (msg.method === 'thread/start') {
        process.stdout.write(JSON.stringify({
          id: msg.id,
          result: { threadId: 'thr-e2e-1', accountId: auth.tokens.account_id, refreshToken: auth.tokens.refresh_token, pid: process.pid },
        }) + '\\n');
      } else if (msg.method === 'thread/resume') {
        process.stdout.write(JSON.stringify({
          id: msg.id,
          result: { threadId: msg.params.threadId, resumed: true, accountId: auth.tokens.account_id, refreshToken: auth.tokens.refresh_token, pid: process.pid },
        }) + '\\n');
      }
    });
  `);

  const childHistory = [];
  async function openFakeAppServerSession(_row, _project, resumeId) {
    const child = spawn(process.execPath, [fakeAppServerScript], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout });
    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      const id = Math.floor(Math.random() * 1e9);
      const onLine = line => {
        rl.off('line', onLine);
        resolve(JSON.parse(line).result);
      };
      rl.on('line', onLine);
      child.once('error', reject);
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });

    const info = resumeId
      ? await rpc('thread/resume', { threadId: resumeId })
      : await rpc('thread/start', {});
    let exited = false;
    const exitPromise = new Promise(resolve => child.once('exit', () => { exited = true; resolve(); }));
    const entry = { pid: child.pid, info, exited: () => exited, resumeId: resumeId ?? null };
    childHistory.push(entry);

    return {
      id: info.threadId,
      status: () => ({ value: { kind: 'idle', released: exited, lastEventAt: Date.now() } }),
      model: () => ({ value: 'gpt-5.4' }),
      effort: () => ({ value: 'high' }),
      records: () => [],
      events: () => () => {},
      dispose: async () => {
        if (!exited) {
          child.kill('SIGTERM');
          await exitPromise;
        }
        rl.close();
      },
    };
  }

  // IMPORTANT: Do NOT inject codexSwapAuth or checkResidualDaemon — test default supervisor wiring!
  const supervisor = createSupervisor(project, {
    report: () => {},
    externalNotification: async () => {},
    sessionOptions: {
      open: openFakeAppServerSession,
    },
    accountOptions: {
      autoRefresh: { enabled: false },
      env: testEnv,
      codexVaultDir: vaultDir,
      lockDir,
      codexDaemonOptions: { codexBinary: fakeCodex, isPidAlive: pid => pid === 31337, spawnDaemon: async () => ({ pid: 31337 }) },
    },
  });
  t.after(() => supervisor.shutdown());

  const prevEnv = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevEnv;
  });

  const spawned = await supervisor.handle('spawn', {
    role: 'leader', cli: 'codex', cwd: project, mode: 'headless', prompt: 'e2e test',
  }, undefined, { external: true });
  assert.equal(spawned.session.sessionId, 'thr-e2e-1');
  assert.equal(childHistory.length, 1);
  assert.equal(childHistory[0].info.accountId, 'acct_e2e_a');
  assert.equal(childHistory[0].info.refreshToken, 'rt_alpha_v1');

  // Simulate Codex rotating alpha's refresh_token while running
  writeFileSync(
    join(codexHome, AUTH_FILE),
    makeFakeAuth({ accountId: 'acct_e2e_a', email: 'alpha.e2e@example.com', plan: 'pro', refreshToken: 'rt_alpha_v2_rotated' }),
    { mode: 0o600 },
  );

  // Switch A -> B via supervisor accounts.codexHotswap RPC (default vault wiring!)
  const sw1 = await supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount: 'beta' }, undefined, { external: true });
  assert.equal(sw1.ok, true, JSON.stringify(sw1));
  assert.equal(sw1.switched, true);
  assert.equal(childHistory[0].exited(), true, 'old fake codex app-server must exit before swap');
  assert.equal(existsSync(modelsCachePath), false, 'models_cache.json must be cleared on swap');
  assert.equal(sha256File(rolloutPath), initialRolloutSha, 'sessions/rollout.jsonl must be byte-for-byte unchanged');
  assert.equal(statSync(join(codexHome, AUTH_FILE)).mode & 0o777, 0o600);

  assert.equal(childHistory.length, 2);
  assert.equal(childHistory[1].resumeId, 'thr-e2e-1');
  assert.equal(childHistory[1].info.resumed, true);
  assert.equal(childHistory[1].info.accountId, 'acct_e2e_b');
  assert.equal(childHistory[1].info.refreshToken, 'rt_beta_v1');

  // Verify rotated token was atomically written back into alpha's vault archive
  const archivedAlpha = JSON.parse(readFileSync(join(vaultDir, 'accounts', 'acct_e2e_a', AUTH_FILE), 'utf8'));
  assert.equal(archivedAlpha.tokens.refresh_token, 'rt_alpha_v2_rotated');

  // Switch B -> A and verify alpha recovers rotated refresh_token (zero refresh_token_reused)
  const sw2 = await supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount: 'alpha' }, undefined, { external: true });
  assert.equal(sw2.ok, true, JSON.stringify(sw2));
  assert.equal(childHistory[1].exited(), true);
  assert.equal(childHistory.length, 3);
  assert.equal(childHistory[2].resumeId, 'thr-e2e-1');
  assert.equal(childHistory[2].info.accountId, 'acct_e2e_a');
  assert.equal(childHistory[2].info.refreshToken, 'rt_alpha_v2_rotated');
  assert.equal(sha256File(rolloutPath), initialRolloutSha);
});

test('direct usage read-only refresh wires into active Codex refresh with D2=A, no ~/.codex, and graceful fallback', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-direct-usage-wire-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const activeDir = join(root, 'loom-codex-active');
  const inactiveDir = join(root, 'loom-codex-inactive');
  const globalCodexDir = join(home, '.codex');
  const lockDir = join(root, 'locks');
  mkdirSync(activeDir, { recursive: true, mode: 0o700 });
  mkdirSync(inactiveDir, { recursive: true, mode: 0o700 });
  mkdirSync(globalCodexDir, { recursive: true, mode: 0o700 });

  writeFileSync(
    join(activeDir, AUTH_FILE),
    makeFakeAuth({ accountId: 'acct_direct_1', email: 'direct@example.com', plan: 'pro', refreshToken: 'rt_direct_secret' }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(inactiveDir, AUTH_FILE),
    makeFakeAuth({ accountId: 'acct_direct_2', email: 'inactive@example.com', plan: 'plus', refreshToken: 'rt_inactive_secret' }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(globalCodexDir, AUTH_FILE),
    makeFakeAuth({ accountId: 'acct_global', email: 'global@example.com', plan: 'pro', refreshToken: 'rt_global_secret' }),
    { mode: 0o600 },
  );

  const fetchCalls = [];
  const fakeFetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), method: init.method ?? 'GET' });
    const body = String(url).includes('/wham/usage')
      ? {
          plan_type: 'pro',
          rate_limit: {
            allowed: true,
            limit_reached: false,
            primary_window: { used_percent: 33, limit_window_seconds: 18000, reset_at: 1796000000 },
            secondary_window: { used_percent: 21, limit_window_seconds: 604800, reset_at: 1796500000 },
          },
        }
      : { items: [] };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };

  // 1. Active dedicated Loom CODEX_HOME uses direct GET /wham/usage; inactive is skipped (D2=A)
  const missingCodexBin = join(root, 'missing-codex');
  const res = await refreshAccounts({
    providers: ['codex'],
    executables: { codex: missingCodexBin },
    env: { HOME: home, PATH: '' },
    lockDir,
    fetchImpl: fakeFetch,
    now: () => Date.parse('2026-11-27T10:30:00.000Z'),
    accounts: [
      { cli: 'codex', accountRef: 'acct_direct_1', configDir: activeDir, active: true },
      { cli: 'codex', accountRef: 'acct_direct_2', configDir: inactiveDir, active: false },
    ],
  });

  const outcomes = Object.values(res.outcomes);
  assert.equal(outcomes.find(o => o.accountRef === 'acct_direct_1')?.status, 'ok');
  assert.equal(outcomes.find(o => o.accountRef === 'acct_direct_1')?.source, 'codex-wham-direct');
  assert.equal(outcomes.find(o => o.accountRef === 'acct_direct_2')?.status, 'skipped');
  assert.equal(outcomes.find(o => o.accountRef === 'acct_direct_2')?.reason, 'inactive-codex-archived');
  assert.equal(res.observations.some(o => o.source === 'codex-wham-direct' && o.used_percent === 33), true);
  assert.equal(fetchCalls.every(c => c.method === 'GET' && !c.url.includes('/oauth/token') && !c.url.includes('/consume')), true);
  assert.equal(fetchCalls.length, 2); // usage + reset-credits for active only

  // 2. Expired access token preserves previousSnapshot with access-token-expired when no B-class binary available
  writeFileSync(
    join(activeDir, AUTH_FILE),
    makeFakeAuth({
      accountId: 'acct_direct_1',
      email: 'direct@example.com',
      plan: 'pro',
      refreshToken: 'rt_direct_secret',
      expEpochSec: Math.floor(Date.parse('2026-11-26T00:00:00Z') / 1000),
    }),
    { mode: 0o600 },
  );
  const expiredRes = await refreshAccounts({
    providers: ['codex'],
    executables: { codex: missingCodexBin },
    env: { HOME: home, PATH: '' },
    lockDir,
    fetchImpl: fakeFetch,
    force: true,
    previousCodexSnapshot: { plan: 'pro', windows: [{ bucket: 'primary', usedPercent: 33 }] },
    now: () => Date.parse('2026-11-27T10:30:00.000Z'),
    accounts: [
      { cli: 'codex', accountRef: 'acct_direct_1', configDir: activeDir, active: true },
    ],
  });
  const expiredOutcome = Object.values(expiredRes.outcomes)[0];
  assert.equal(expiredOutcome.reason, 'access-token-expired');
  assert.equal(expiredOutcome.preservedSnapshot?.tokenStatus, 'access-token-expired');
});

// ============================================================================
// Ported Magpie Go unit tests (C39 + C41 Batch 3 @ 3b7a657)
// ============================================================================

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] isResetPassed treats window with resetsAt <= now as renewed and missing resetsAt as not passed', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  assert.equal(isResetPassed({ resetsAt: now - 1000 }, now), true);
  assert.equal(isResetPassed({ resetsAt: now }, now), true);
  assert.equal(isResetPassed({ resetsAt: now + 1000 }, now), false);
  assert.equal(isResetPassed({ resetsAt: null }, now), false);
  assert.equal(isResetPassed({}, now), false);
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] isUsedPast ignores aside, model-specific, and reset-passed windows', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const future = now + 3600_000;
  const past = now - 60_000;

  assert.equal(isUsedPast({
    windows: [
      { usedPercent: 100, aside: true, resetsAt: future },
      { usedPercent: 100, model: 'fable', resetsAt: future },
      { usedPercent: 100, resetsAt: past },
      { usedPercent: 50, resetsAt: future },
    ],
  }, SPENT_SHARE, now), false);

  assert.equal(isUsedPast({
    windows: [{ usedPercent: 98, resetsAt: future }],
  }, SPENT_SHARE, now), true);
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] isQuotaUsedUp checks 100% threshold on blocking windows', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const future = now + 3600_000;
  assert.equal(isQuotaUsedUp({ windows: [{ usedPercent: 99, resetsAt: future }] }, now), false);
  assert.equal(isQuotaUsedUp({ windows: [{ usedPercent: 100, resetsAt: future }] }, now), true);
});

test('[magpie claude_usage_weekly_test.go:BackAt] quotaBackAt returns latest reset time among 100% blocking windows and null if any lacks reset time', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const t1 = now + 3600_000;
  const t2 = now + 7200_000;
  assert.equal(quotaBackAt({
    windows: [
      { usedPercent: 100, resetsAt: t1 },
      { usedPercent: 100, resetsAt: t2 },
      { usedPercent: 50, resetsAt: now + 99_999_000 },
    ],
  }, now), t2);

  // If a blocking 100% window gives neither resetsAt nor resetAfterSeconds -> null
  assert.equal(quotaBackAt({
    windows: [
      { usedPercent: 100, resetsAt: t1 },
      { usedPercent: 100 },
    ],
  }, now), null);
});

test('[magpie account_caps_test.go:BackAt] quotaBackAt supports resetAfterSeconds relative to now and ignores reset-passed or model-specific windows', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  assert.equal(quotaBackAt({
    windows: [
      { usedPercent: 100, resetAfterSeconds: 600 },
      { usedPercent: 100, model: 'gpt-5.4-mini', resetsAt: now + 86_400_000 },
      { usedPercent: 100, resetsAt: now - 1000 },
    ],
  }, now), now + 600_000);
});

test('[magpie switch_next_test.go:TestNextLoginTakesTheMostRoomWhenAllArePast] computeRoomLeft computes minimum remaining share below threshold or cap', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const future = now + 3600_000;
  assert.equal(ROOM_MARGIN, 1);
  assert.equal(computeRoomLeft({
    windows: [
      { name: '5 hours', usedPercent: 20, resetsAt: future },
      { name: '7 days', usedPercent: 60, resetsAt: future },
    ],
  }, 98, now), 38);

  // Lower cap takes precedence
  assert.equal(computeRoomLeft({
    windows: [{ name: '5 hours', usedPercent: 60, resetsAt: future }],
  }, 98, now, { '5 hours': 80 }), 20);
});

test('[magpie switch_next_test.go:TestNextLoginTakesTheMostRoomWhenAllArePast] computeRoomLeft returns negative values when past threshold and ignores unlimited/reset-passed windows', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const future = now + 3600_000;
  assert.equal(computeRoomLeft({
    windows: [
      { usedPercent: 99.5, resetsAt: future },
      { usedPercent: 100, unlimited: true, resetsAt: future },
      { usedPercent: 100, resetsAt: now - 1000 },
    ],
  }, 98, now), -1.5);
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] auto-switch ignores stale 100% window whose resetsAt has already passed (resetPassed)', async () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-reset-passed';
  let switchCalls = 0;

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async () => { switchCalls += 1; return { ok: true, switched: true }; },
    now: () => now,
  });

  const res = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_a', used_percent: 100, resets_at: new Date(now - 60_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_b', used_percent: 10, resets_at: new Date(now + 3600_000).toISOString() },
    ],
  });
  assert.equal(res.switched, false);
  assert.equal(res.action, 'healthy');
  assert.equal(switchCalls, 0);
});

test('[magpie codex_switch_test.go:TestCodexHeldAccountSwitchedUnderTheShare] auto-switch moves off held account even when usedPercent is 40% and skips other held candidates', async () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-held';
  const switches = [];

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_work', alias: 'work', active: true, boundCodexHome: codexHome },
      { id: 'acct_held', alias: 'held-other', active: false, boundCodexHome: null },
      { id: 'acct_spare', alias: 'spare', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async req => {
      switches.push(req);
      return { ok: true, switched: true, fromAccount: 'work', toAccount: req.targetAccount };
    },
    now: () => now,
  });

  const res = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_work', used_percent: 40, held: true, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_held', used_percent: 10, held: true, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_spare', used_percent: 40, held: false, resets_at: new Date(now + 3600_000).toISOString() },
    ],
  });
  assert.equal(res.switched, true);
  assert.equal(switches.length, 1);
  assert.equal(switches[0].targetAccount, 'acct_spare');
  assert.equal(res.modelChanged, false);
});

test('[magpie codex_switch_order_test.go:TestCodexLoginOrderedAndKept] auto-switch stays at 97% under 98% threshold and switches at 98%', async () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-98';
  const switches = [];

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: SPENT_SHARE, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_work', alias: 'work', active: true, boundCodexHome: codexHome },
      { id: 'acct_spare', alias: 'spare', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async req => {
      switches.push(req);
      return { ok: true, switched: true, fromAccount: 'work', toAccount: req.targetAccount };
    },
    now: () => now,
  });

  const at97 = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_work', used_percent: 97, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_spare', used_percent: 10, resets_at: new Date(now + 3600_000).toISOString() },
    ],
  });
  assert.equal(at97.switched, false);
  assert.equal(at97.action, 'healthy');

  const at98 = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_work', used_percent: 98, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_spare', used_percent: 10, resets_at: new Date(now + 3600_000).toISOString() },
    ],
  });
  assert.equal(at98.switched, true);
  assert.equal(switches[0].targetAccount, 'acct_spare');
});

test('[magpie switch_next_test.go:TestNextLoginTakesTheMostRoomWhenAllArePast] auto-switch picks candidate with most roomLeft when multiple healthy candidates exist', async () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-room';
  const switches = [];

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
      { id: 'acct_c', alias: 'charlie', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async req => {
      switches.push(req);
      return { ok: true, switched: true, fromAccount: 'alpha', toAccount: req.targetAccount };
    },
    now: () => now,
  });

  const res = await autoSwitch.evaluate({
    model: 'gpt-5.4',
    observations: [
      { cli: 'codex', account_ref: 'acct_a', used_percent: 95, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_b', used_percent: 70, resets_at: new Date(now + 3600_000).toISOString() },
      { cli: 'codex', account_ref: 'acct_c', used_percent: 15, resets_at: new Date(now + 3600_000).toISOString() },
    ],
  });
  assert.equal(res.switched, true);
  assert.equal(switches[0].targetAccount, 'acct_c');
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] auto-switch stays when active account has unknown usage (no observations)', async () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const codexHome = '/tmp/loom-codex-home-unknown';
  let switchCalls = 0;

  const autoSwitch = createCodexAutoSwitch({
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome }),
    listVaultAccounts: async () => [
      { id: 'acct_a', alias: 'alpha', active: true, boundCodexHome: codexHome },
      { id: 'acct_b', alias: 'beta', active: false, boundCodexHome: null },
    ],
    switchCodexAccount: async () => { switchCalls += 1; return { ok: true, switched: true }; },
    now: () => now,
  });

  const res = await autoSwitch.evaluate({ model: 'gpt-5.4', observations: [] });
  assert.equal(res.switched, false);
  assert.equal(res.action, 'healthy');
  assert.equal(switchCalls, 0);
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] auto-switch rejects shared ~/.codex even when enabled', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-autoswitch-d1b-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeHome = join(root, 'home');
  const sharedCodex = join(fakeHome, '.codex');
  mkdirSync(sharedCodex, { recursive: true, mode: 0o700 });

  const autoSwitch = createCodexAutoSwitch({
    env: { HOME: fakeHome },
    readConfig: () => ({ enabled: true, thresholdPercent: 85, cooldownMs: 300_000, codexHome: sharedCodex }),
    listVaultAccounts: async () => [{ id: 'acct_a', active: true }],
    switchCodexAccount: async () => ({ ok: true, switched: true }),
  });

  await assert.rejects(
    () => autoSwitch.evaluate({ model: 'gpt-5.4' }),
    err => err?.code === 'shared-codex-home-forbidden',
  );
});

test('[magpie codex_switch_test.go:TestCodexSwitchedWhenUsedUp] auto-switch never imports or references reset-card consume endpoint (C39 guard)', () => {
  const src = readFileSync(new URL('./codex-autoswitch.mjs', import.meta.url), 'utf8');
  assert.equal(src.includes('rate-limit-reset-credits/consume'), false);
  assert.equal(src.includes('codex-reset-consume'), false);
  assert.equal(src.includes('/oauth/token'), false);
});
