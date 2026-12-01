import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSupervisor } from '../daemon/supervisor.mjs';
import { refreshAccounts } from '../daemon/account-refresh.mjs';
import { formatCodexVaultText, runCodexVaultCommand } from './accounts.mjs';

const AUTH_FILE = ['auth', 'json'].join('.');

test('Codex mutation CLI requires loomd and rejects offline', async () => {
  const cases = [
    [['add', 'codex'], { 'from-home': '/tmp/fixture-login' }, 'accounts.codexAdd'],
    [['remove', 'codex', 'beta'], {}, 'accounts.codexRemove'],
    [['switch', 'codex', 'beta'], { offline: true }, 'accounts.codexHotswap'],
    [['codex', 'reset-card', 'consume'], { confirm: true, card: 'card-1' }, 'accounts.codexReset'],
  ];
  const calls = [];
  for (const [positionals, values, expected] of cases) {
    await assert.rejects(runCodexVaultCommand(positionals, { ...values, project: '/fixture-project' }, {
      env: { LOOM_ROLE: 'super' },
      request: async (_, command, args) => {
        calls.push(command);
        assert.equal(Boolean(args.offline), Boolean(values.offline));
        throw Object.assign(new Error('socket unavailable'), { code: 'ENOENT' });
      },
      codexVault: new Proxy({}, { get: () => assert.fail('local vault mutation') }),
      resetInput: { cards: [] }, consumeCodexResetCard: () => assert.fail('local reset'),
    }), { code: 'daemon-required' });
    assert.equal(calls.at(-1), expected);
  }
});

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
  const supervisor = createSupervisor(root, { report: () => {}, now: () => Date.parse('2026-11-29T00:00:00Z'),
    accountOptions: { env: { HOME: root }, autoRefresh: { enabled: false }, fetchImpl: async (url, init) => {
      calls.push([init.method, url, init.body]);
      return new Response(JSON.stringify(url.endsWith('/usage') ? { rate_limit_reset_credits: { available_count: 2 } } :
        init.method === 'POST' ? { code: 'reset', windows_reset: 1 } : { credits: [
          { id: 'soon', status: 'available', expires_at: '2026-12-10T00:00:00Z' },
          { id: 'later', status: 'available', expires_at: expiry },
        ] }));
    } } });
  t.after(() => supervisor.shutdown());
  const deps = { request: (_, command, args) => supervisor.handle(command, args, undefined, { external: true }) };
  const values = { project: root, 'codex-home': root, card: 'later' };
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
  const { result: { history } } = await runCodexVaultCommand(['codex', 'reset-card', 'history'], { project: root }, deps);
  assert.deepEqual(history.map(({ cardId, expiresAt, user, callerRole, code }) => [cardId, expiresAt, user, callerRole, code]),
    [['later', expiry, 'a***@example.com', 'operator', 'reset']]);
  assert.doesNotMatch(JSON.stringify(history), /alice@|fixture-secret/);
});

test('invariant [persistence] authenticated CLI imports and removes prepared Codex accounts', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-codex-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexHome = join(root, 'live');
  const sourceHome = join(root, 'prepared');
  const env = { HOME: root, LOOM_CODEX_HOME: codexHome };
  mkdirSync(sourceHome, { mode: 0o700 });
  const supervisor = createSupervisor(root, { report: () => {}, accountOptions: { env, autoRefresh: { enabled: false } } });
  t.after(() => supervisor.shutdown());
  const run = (positionals, values) => runCodexVaultCommand(positionals, { project: root, ...values }, {
    env, request: (_, command, args) => supervisor.handle(command, args, undefined, { external: true }),
  });
  for (const accountId of ['alpha', 'beta']) {
    writeFileSync(join(sourceHome, AUTH_FILE), makeFakeAuth({ accountId, email: accountId + '@example.com',
      refreshToken: 'fixture-secret' }), { mode: 0o600 });
    const added = await run(['add', 'codex'], { 'from-home': sourceHome, alias: accountId });
    assert.equal(added.result.account.alias, accountId);
    assert.equal(added.result.account.active, accountId === 'alpha');
  }
  assert.equal((await run(['list', 'codex'])).result.accounts.length, 2);
  const removed = await run(['remove', 'codex', 'beta']);
  assert.equal(removed.result.removed.alias, 'beta');
  assert.equal((await run(['list', 'codex'])).result.accounts.length, 1);
  const audit = readFileSync(join(root, '.project', 'loomd', 'codex-vault-audit.jsonl'), 'utf8');
  assert.doesNotMatch(audit + JSON.stringify(removed), /fixture-secret|beta@/);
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

test('loom accounts switch codex preserves daemon restart metadata', async () => {
  const result = await runCodexVaultCommand(['switch', 'codex', 'beta'], { project: '/fixture' }, {
    request: async (_, command, args) => {
      assert.equal(command, 'accounts.codexHotswap');
      assert.equal(args.targetAccount, 'beta');
      return { ok: true, mode: 'daemon-restart', daemonRestarted: true, tuiKeptAlive: true };
    },
  });
  assert.equal(result.action, 'switch');
  assert.equal(result.result.mode, 'daemon-restart');
  assert.equal(result.result.tuiKeptAlive, true);
  assert.equal(result.result.daemonRestarted, true);
});

test('invariant [egress] Magpie CLI and RPC expose only custody summaries and safe errors', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-magpie-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'logins.json');
  const refreshToken = 'synthetic-token-unprintable-94';
  const auth = makeFakeAuth({ accountId: 'hidden-id', email: 'masked@example.test', refreshToken });
  writeFileSync(path, JSON.stringify([{ id: 'magpie-fixture', agent: 'codex', auth: JSON.parse(auth) }]), { mode: 0o600 });
  const env = { HOME: root, XDG_STATE_HOME: join(root, 'state') };
  const supervisor = createSupervisor(root, { report: () => {}, accountOptions: { env, autoRefresh: { enabled: false } } });
  t.after(() => supervisor.shutdown());
  const responses = [];
  const run = (action, rest, values) => runCodexVaultCommand(['codex', 'magpie', action, ...rest],
    { project: root, ...values }, { env, request: async (_, command, args) => {
      const result = await supervisor.handle(command, args, undefined, { external: true });
      responses.push(result);
      return result;
    } });
  const values = { 'from-logins': path, 'operation-id': randomUUID() };
  const safe = async (promise, code) => assert.rejects(promise, error => {
    responses.push(error.message);
    return error.code === code;
  });
  await safe(run('import', ['magpie-fixture'], values), 'source-pause-required');
  const { action, result } = await run('import', ['magpie-fixture'], { ...values, 'confirm-source-paused': true });
  const stdout = formatCodexVaultText(action, result);
  const op = randomUUID();
  const output = join(root, 'receiver', 'package.json');
  mkdirSync(join(root, 'receiver'), { mode: 0o700 });
  await run('export', [result.accountRef], { 'operation-id': op, output });
  assert.equal((await run('reconcile', [], {})).result.operations[0].phase, 'handback-exported');
  await safe(run('ack', [], { 'operation-id': op }), 'receipt-required');
  await run('ack', [], { 'operation-id': op, 'confirm-received': true });
  const audit = readFileSync(join(root, '.project', 'loomd', 'codex-vault-audit.jsonl'), 'utf8');
  const observed = stdout + JSON.stringify(responses) + audit;
  assert.match(stdout, /active/);
  assert.match(audit, /magpie-import/);
  for (const token of ['masked@example.test', 'hidden-id', ...Object.values(JSON.parse(auth).tokens)]) {
    assert.equal(observed.includes(token), false);
  }
  assert.doesNotMatch(observed, /(?:access|id|refresh)_token/);
});
