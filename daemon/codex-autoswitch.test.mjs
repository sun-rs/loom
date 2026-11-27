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
import { readCodexAutoSwitch, readPolicy } from '../cli/policy.mjs';
import { createCodexAutoSwitch } from './codex-autoswitch.mjs';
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
      if (msg.method === 'thread/start') {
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
