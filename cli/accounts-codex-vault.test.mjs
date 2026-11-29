import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from '../fixtures/test-process.mjs';
import { refreshAccounts } from '../daemon/account-refresh.mjs';
import { formatCodexVaultText, runCodexVaultCommand } from './accounts.mjs';

const AUTH_FILE = ['auth', 'json'].join('.');

for (const [positionals, valueSets] of [
  [['codex', 'reset-card', 'consume'], [{ confirm: true }]],
  [['switch', 'codex', 'next'], [{ project: '/fixture-project' }, { offline: true }]],
  [['add', 'codex'], [{}]], [['remove', 'codex', 'fixture'], [{}]],
]) {
  test(`account CLI gates ${positionals.join(' ')} before side effects`, async t => {
    const auditDir = realpathSync(mkdtempSync(join(tmpdir(), 'loom-account-cli-audit-')));
    t.after(() => rmSync(auditDir, { recursive: true, force: true }));
    let calls = 0;
    const execute = async () => { calls++; return { ok: true }; };
    const deps = { auditDir, resetInput: { cards: [] }, consumeCodexResetCard: execute, request: execute,
      codexVault: { switchAccount: execute, addAccount: execute, removeAccount: execute } };
    const forbidden = ['leader', 'auditor', 'worker'].map(LOOM_ROLE => ({ LOOM_ROLE })).concat(
      { LOOM_ADDR: 'loom-fixture' }, { OAR_SESSION_ID: 'oar-fixture' }, { LOOM_CAPABILITY: '' },
      { LOOM_ROLE: 'worker', LOOM_EXTERNAL_SUPER: '1' });
    for (const values of valueSets) {
      for (const env of forbidden) {
        await assert.rejects(runCodexVaultCommand(positionals, values, { ...deps, env }), { code: 'forbidden' });
        assert.equal(calls, 0);
      }
    }
    for (const values of valueSets) {
      for (const env of [{}, { LOOM_ROLE: 'super', LOOM_ADDR: 'loom-fixture' }, { LOOM_EXTERNAL_SUPER: '1' }]) {
        const before = calls;
        await runCodexVaultCommand(positionals, values, { ...deps, env });
        assert.equal(calls, before + 1);
      }
    }
  });
}

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig-cli-test`;
}

function makeFakeAuth({ accountId, email, plan = 'pro', refreshToken }) {
  const idToken = makeJwt({
    sub: `sub_${accountId}`,
    email,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan },
  });
  const accessToken = makeJwt({
    sub: `sub_${accountId}`,
    exp: Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000),
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan },
  });
  return JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-11-27T10:00:00.000Z',
    tokens: { account_id: accountId, id_token: idToken, access_token: accessToken, refresh_token: refreshToken },
  });
}

test('invariant [egress] reset CLI previews available cards and submits only the selected card for the live account', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-reset-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, AUTH_FILE), makeFakeAuth({ accountId: 'active', email: 'alice@example.com', refreshToken: 'fixture-secret' }), { mode: 0o600 });
  const expiry = '2026-12-20T00:00:00.000Z';
  const positionals = ['codex', 'reset-card', 'consume'];
  const calls = [];
  const deps = { env: { HOME: root }, auditDir: root, now: () => Date.parse('2026-11-29T00:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push([init.method, url, init.body]);
      return new Response(JSON.stringify(url.endsWith('/usage') ? { rate_limit_reset_credits: { available_count: 2 } } :
        init.method === 'POST' ? { code: 'reset', windows_reset: 1 } : { credits: [
          { id: 'soon', status: 'available', expires_at: '2026-12-10T00:00:00Z' },
          { id: 'later', status: 'available', expires_at: expiry },
        ] }));
    } };
  const values = { 'codex-home': root, card: 'later' };
  await assert.rejects(runCodexVaultCommand([...positionals, 'inactive'], values, deps), { code: 'account-not-active' });
  assert.equal(calls.length, 0);
  const preview = await runCodexVaultCommand([...positionals, 'active'], values, deps);
  assert.equal(preview.result.card.id, 'later');
  assert.deepEqual(preview.result.cards.map(card => card.id), ['soon', 'later']);
  assert.match(formatCodexVaultText(preview.action, preview.result), /later.*2026-12-20/);
  assert.ok(calls.every(([method, url]) => method === 'GET' && !url.includes('/oauth/token')));
  const consumed = await runCodexVaultCommand(positionals, { ...values, confirm: true }, deps);
  assert.equal(consumed.result.code, 'reset');
  assert.deepEqual(calls.filter(([method]) => method === 'POST').map(([, , body]) => JSON.parse(body).credit_id), ['later']);
  const { result: { history } } = await runCodexVaultCommand(['codex', 'reset-card', 'history'], {}, deps);
  assert.deepEqual(history.map(({ cardId, expiresAt, user, callerRole, code }) => [cardId, expiresAt, user, callerRole, code]),
    [['later', expiry, 'a***@example.com', 'operator', 'reset']]);
  assert.doesNotMatch(JSON.stringify(history), /alice@|fixture-secret/);
});

test('invariant [persistence] offline Codex switch refuses a live app-server credential writer', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-switch-writer-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'app-server-daemon'));
  writeFileSync(join(root, 'app-server-daemon', 'app-server.pid'), String(process.pid));
  await assert.rejects(runCodexVaultCommand(['switch', 'codex', 'beta'], { 'codex-home': root, project: root, offline: true },
    { env: { HOME: root } }), { code: 'active-codex-daemon' });
});

test('CLI accounts add/list/switch/remove codex works end-to-end with zero secret leaks', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-codex-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'proj');
  const home = join(root, 'home');
  const vaultDir = join(root, 'vault');
  const codexHome = join(root, 'codex-home');
  const lockDir = join(root, 'locks');
  const binDir = join(root, 'bin');
  mkdirSync(join(project, '.project', 'loomd'), { recursive: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(binDir, { recursive: true });

  // Fake codex binary that handles `codex login` by writing auth into CODEX_HOME
  const fakeCodex = join(binDir, 'codex');
  writeFileSync(fakeCodex, `#!/bin/sh\nexec "${process.execPath}" "$0.cjs" "$@"\n`, { mode: 0o755 });
  writeFileSync(fakeCodex + '.cjs', `
    const fs = require('node:fs');
    const path = require('node:path');
    if (process.argv[2] === 'login') {
      const payload = process.env.TEST_FAKE_LOGIN_PAYLOAD;
      const target = path.join(process.env.CODEX_HOME, ${JSON.stringify(AUTH_FILE)});
      fs.writeFileSync(target, payload, { mode: 0o600 });
      process.exit(0);
    }
    process.exit(2);
  `);

  const entry = fileURLToPath(new URL('./loom.mjs', import.meta.url));
  const baseEnv = {
    HOME: home,
    PATH: '',
    LOOM_CODEX_BIN: fakeCodex,
    LOOM_CODEX_VAULT_DIR: vaultDir,
    LOOM_CODEX_HOME: codexHome,
    LOOM_ACCOUNT_LOCK_DIR: lockDir,
  };
  const run = (args, extraEnv = {}) => spawnSync(process.execPath, [entry, ...args, '--project', project], {
    encoding: 'utf8',
    env: { ...baseEnv, ...extraEnv },
    timeout: 15_000,
  });

  const secrets = ['rt_cli_alpha_secret', 'rt_cli_beta_secret', 'alpha.cli@example.com', 'beta.cli@example.com'];

  // 1. add alpha
  const add1 = run(['accounts', 'add', 'codex', '--alias', 'alpha', '--json'], {
    TEST_FAKE_LOGIN_PAYLOAD: makeFakeAuth({ accountId: 'acct_cli_1', email: 'alpha.cli@example.com', plan: 'pro', refreshToken: 'rt_cli_alpha_secret' }),
  });
  assert.equal(add1.status, 0, add1.stderr || add1.stdout);
  const add1Json = JSON.parse(add1.stdout);
  assert.equal(add1Json.ok, true);
  assert.equal(add1Json.account.alias, 'alpha');
  assert.equal(add1Json.account.active, true);
  for (const s of secrets) assert.equal(add1.stdout.includes(s), false);

  // 2. add beta
  const add2 = run(['accounts', 'add', 'codex', '--alias', 'beta', '--json'], {
    TEST_FAKE_LOGIN_PAYLOAD: makeFakeAuth({ accountId: 'acct_cli_2', email: 'beta.cli@example.com', plan: 'plus', refreshToken: 'rt_cli_beta_secret' }),
  });
  assert.equal(add2.status, 0, add2.stderr || add2.stdout);
  const add2Json = JSON.parse(add2.stdout);
  assert.equal(add2Json.account.active, false);

  // 3. list codex (JSON and text)
  const listJson = run(['accounts', 'list', 'codex', '--json']);
  assert.equal(listJson.status, 0, listJson.stderr || listJson.stdout);
  const listed = JSON.parse(listJson.stdout);
  assert.equal(listed.ok, true);
  assert.equal(listed.accounts.length, 2);
  for (const s of secrets) assert.equal(listJson.stdout.includes(s), false);

  const listText = run(['accounts', 'list', 'codex']);
  assert.equal(listText.status, 0, listText.stderr || listText.stdout);
  assert.match(listText.stdout, /alpha/);
  assert.match(listText.stdout, /beta/);
  assert.match(listText.stdout, /使用中/);
  for (const s of secrets) assert.equal(listText.stdout.includes(s), false);

  // 4. loom accounts overview includes vaulted codex accounts without breaking 4-CLI contract
  const overview = run(['accounts', '--json']);
  assert.equal(overview.status, 0, overview.stderr || overview.stdout);
  const overviewJson = JSON.parse(overview.stdout);
  assert.equal(overviewJson.accounts.filter(a => a.cli === 'codex').length, 2);
  for (const cli of ['codex', 'claude', 'agy', 'opencode']) {
    assert.ok(overviewJson.accounts.some(a => a.cli === cli));
  }
  for (const s of secrets) assert.equal(overview.stdout.includes(s), false);

  // 5. switch codex next
  const sw = run(['accounts', 'switch', 'codex', 'next', '--json']);
  assert.equal(sw.status, 0, sw.stderr || sw.stdout);
  const swJson = JSON.parse(sw.stdout);
  assert.equal(swJson.ok, true);
  assert.equal(swJson.to.alias, 'beta');
  for (const s of secrets) assert.equal(sw.stdout.includes(s), false);

  // 6. remove inactive alpha
  const rem = run(['accounts', 'remove', 'codex', 'alpha', '--json']);
  assert.equal(rem.status, 0, rem.stderr || rem.stdout);
  const remJson = JSON.parse(rem.stdout);
  assert.equal(remJson.ok, true);
  assert.equal(remJson.removed.alias, 'alpha');
  assert.equal(JSON.parse(run(['accounts', 'list', 'codex', '--json']).stdout).accounts.length, 1);
});

test('D2=A: B-class refreshAccounts skips inactive archived codex accounts with 0 CLI calls', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-codex-d2-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const activeDir = join(root, 'active-codex-home');
  const archivedDir = join(root, 'archived-codex-home');
  const lockDir = join(root, 'locks');
  const callLog = join(root, 'calls.log');
  mkdirSync(activeDir, { recursive: true, mode: 0o700 });
  mkdirSync(archivedDir, { recursive: true, mode: 0o700 });

  const codexBin = join(root, 'codex');
  writeFileSync(codexBin, `#!/bin/sh\nexec "${process.execPath}" "$0.cjs" "$@"\n`, { mode: 0o755 });
  writeFileSync(codexBin + '.cjs', `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(callLog)}, (process.env.CODEX_HOME || '') + '\\n');
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      buf += chunk;
      for (const line of buf.split('\\n')) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: 'codex-app-server/0.118.0', capabilities: {} } }) + '\\n');
        } else if (msg.method === 'account/read') {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { requiresOpenaiAuth: false, account: { type: 'chatgpt', email: 'active@example.com', planType: 'pro' } } }) + '\\n');
        } else if (msg.method === 'account/rateLimits/read') {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { rateLimits: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 300 } } } }) + '\\n');
        }
      }
      buf = '';
    });
  `);

  const result = await refreshAccounts({
    providers: ['codex'],
    executables: { codex: codexBin },
    env: { HOME: root, PATH: '' },
    lockDir,
    accounts: [
      { cli: 'codex', accountRef: 'acct_active', configDir: activeDir, active: true },
      { cli: 'codex', accountRef: 'acct_inactive', configDir: archivedDir, active: false },
    ],
  });

  const outcomes = Object.values(result.outcomes);
  const activeOutcome = outcomes.find(o => o.accountRef === 'acct_active');
  const inactiveOutcome = outcomes.find(o => o.accountRef === 'acct_inactive');
  assert.equal(activeOutcome.status, 'ok');
  assert.equal(inactiveOutcome.status, 'skipped');
  assert.equal(inactiveOutcome.reason, 'inactive-codex-archived');

  assert.equal(existsSync(callLog), true);
  const calledHomes = (await import('node:fs')).readFileSync(callLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.deepEqual(calledHomes, [activeDir], 'inactive archived codex account must receive 0 B-class refresh calls');
});

test('loom accounts switch codex uses online accounts.codexHotswap RPC when daemon is live and falls back offline', async t => {
  const { runCodexVaultCommand } = await import('./accounts.mjs');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-codex-switch-rpc-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const codexHome = join(root, 'codex-home');
  mkdirSync(home, { recursive: true });
  mkdirSync(codexHome, { recursive: true });

  // 1. Online mode: calls accounts.codexHotswap RPC when project daemon is reachable
  const rpcCalls = [];
  const online = await runCodexVaultCommand(
    ['switch', 'codex', 'beta'],
    { project: root, 'codex-home': codexHome },
    {
      env: { HOME: home },
      request: async (project, command, args) => {
        rpcCalls.push({ project, command, args });
        return {
          ok: true,
          switched: true,
          codexHome,
          fromAccount: 'alpha',
          toAccount: 'beta',
          resumedSessions: [{ addr: 'leader', sessionId: 'thr-1' }],
        };
      },
      codexVault: {
        switchAccount: async () => { throw new Error('local vault should not be called when online RPC succeeds'); },
      },
    },
  );
  assert.equal(online.action, 'switch');
  assert.equal(online.result.ok, true);
  assert.equal(online.result.mode, 'online-rpc');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].command, 'accounts.codexHotswap');
  assert.equal(rpcCalls[0].args.codexHome, codexHome);
  assert.equal(rpcCalls[0].args.targetAccount, 'beta');

  // 2. Offline fallback when daemon is absent (ENOENT / ECONNREFUSED)
  let localCalls = 0;
  const fallback = await runCodexVaultCommand(
    ['switch', 'codex', 'next'],
    { project: root, 'codex-home': codexHome },
    {
      env: { HOME: home },
      request: async () => {
        const err = new Error('connect ENOENT loomd.sock');
        err.code = 'ENOENT';
        throw err;
      },
      codexVault: {
        switchAccount: async (selector, opts) => {
          localCalls += 1;
          return { ok: true, changed: true, codexHome: opts.codexHome, from: { alias: 'alpha' }, to: { alias: 'beta' }, selector };
        },
      },
    },
  );
  assert.equal(fallback.result.ok, true);
  assert.equal(fallback.result.mode, 'offline-vault');
  assert.equal(localCalls, 1);
  const audit = JSON.parse(readFileSync(join(root, '.project', 'loomd', 'codex-switch-audit.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(audit.mode, 'offline-vault');
  assert.equal(audit.daemonRestarted, false);

  // 3. Explicit --offline skips RPC and goes straight to local vault
  let rpcCalledOnOffline = false;
  const explicitOffline = await runCodexVaultCommand(
    ['switch', 'codex', 'alpha'],
    { project: root, 'codex-home': codexHome, offline: true },
    {
      env: { HOME: home },
      request: async () => { rpcCalledOnOffline = true; return { ok: true }; },
      codexVault: {
        switchAccount: async () => ({ ok: true, changed: true, codexHome, from: { alias: 'beta' }, to: { alias: 'alpha' } }),
      },
    },
  );
  assert.equal(rpcCalledOnOffline, false);
  assert.equal(explicitOffline.result.mode, 'offline-vault');

  // 4. Online daemon-restart mode preserves C38 metadata and formats cleanly
  const daemonRestart = await runCodexVaultCommand(
    ['switch', 'codex', 'beta'],
    { project: root, 'codex-home': codexHome },
    {
      env: { HOME: home },
      request: async () => ({
        ok: true,
        switched: true,
        mode: 'daemon-restart',
        codexHome,
        fromAccount: 'alpha',
        toAccount: 'beta',
        tuiKeptAlive: true,
        daemonRestarted: true,
        reconnectedTuiSessions: [{ addr: 'hc-tui-1' }],
        resumedSessions: [],
      }),
    },
  );
  assert.equal(daemonRestart.result.mode, 'daemon-restart');
  assert.equal(daemonRestart.result.tuiKeptAlive, true);
  assert.equal(daemonRestart.result.daemonRestarted, true);
});
