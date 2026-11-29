import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { formatAccountsText, runAccounts } from '../cli/accounts.mjs';
import { mkdtempSync } from '../fixtures/test-process.mjs';
import { refreshAccounts } from './account-refresh.mjs';
import { accountsPath } from './accounts.mjs';

const now = () => Date.parse('2026-11-29T12:00:00Z');
const key = 'sk-synthetic-usage-fixture';
const reset = '2026-11-29T15:00:00Z';
const deepseek = {
  is_available: false,
  balance_infos: [
    { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
    { currency: 'USD', total_balance: '7.20', granted_balance: '2.10', topped_up_balance: '5.10' },
  ],
  account_id: key,
};
const kimi = { code: 0, data: { available_balance: 0, cash_balance: -2, voucher_balance: 2 } };
const kimiCode = {
  tier: 'Moderato',
  usages: { limit_5h: { used_ratio: 0.125, reset_time: reset }, limit_7d: { used_ratio: 1, reset_time: '2026-12-05T12:00:00Z' } },
};
const json = payload => Response.json(payload);

function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'loom-key-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project'));
  return {
    project,
    now,
    lockDir: join(project, 'locks'),
    env: { HOME: project },
    resolveApiKey: async () => null,
  };
}

test('invariant [egress] API-key refresh only performs GET on the configured provider and never follows redirects', async t => {
  const options = fixture(t);
  const responses = new Map([
    ['https://api.deepseek.com/user/balance', [deepseek, key]],
    ['https://api.moonshot.cn/v1/users/me/balance', [kimi, 'sk-moonshot-fixture']],
    ['https://api.kimi.com/coding/v1/usages', [kimiCode, 'sk-kimi-code-fixture']],
  ]);
  const calls = [];
  const result = await refreshAccounts({
    ...options, executables: {}, accounts: [],
    env: { ...options.env, DEEPSEEK_API_KEY: key, MOONSHOT_API_KEY: 'sk-moonshot-fixture', MOONSHOT_API_REGION: 'cn' },
    providers: ['deepseek', 'kimi-open', 'kimi-code'],
    resolveApiKey: async service => {
      assert.equal(service, 'loom-usage-kimi-code');
      return 'sk-kimi-code-fixture';
    },
    fetchImpl: async (url, request) => {
      calls.push(url);
      const [payload, secret] = responses.get(url);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.equal(new Headers(request.headers).get('authorization'), 'Bearer ' + secret);
      return json(payload);
    },
  });
  assert.deepEqual(calls.sort(), [...responses.keys()].sort());
  assert.deepEqual(Object.values(result.outcomes).map(row => row.status), ['ok', 'ok', 'ok']);
  assert.deepEqual(Object.keys(result.resolvedExecutables), ['codex', 'claude', 'agy', 'opencode']);
});

test('invariant [egress] failure diagnostics never reproduce response bodies or credentials and requests are single-attempt', async t => {
  const options = fixture(t);
  for (const [cli, envName] of [['deepseek', 'DEEPSEEK_API_KEY'], ['kimi-open', 'KIMI_API_KEY'], ['kimi-code', 'KIMI_CODE_API_KEY']]) {
    const refresh = async (fetchImpl, env = {}) => refreshAccounts({
      ...options, providers: [cli], env: { ...options.env, ...env }, fetchImpl,
    });
    let calls = 0;
    const missing = await refresh(async () => { calls++; });
    assert.equal(missing.outcomes[cli].reason, 'no-credentials');
    assert.equal(calls, 0);
    for (const [reason, reply] of [
      ['api-auth-failed', () => new Response(key, { status: 401 })],
      ['api-auth-failed', () => new Response(key, { status: 403 })],
      ['api-http-error', () => new Response(key, { status: 429 })],
      ['invalid-response', () => new Response(key)],
      ['invalid-response', () => json({ message: key })],
      ['api-network-error', () => { throw new Error('Authorization: Bearer ' + key); }],
    ]) {
      const result = await refresh(async () => { calls++; return reply(); }, { [envName]: key });
      assert.equal(result.outcomes[cli].reason, reason);
      assert.deepEqual(result.observations, []);
      assert.ok(!JSON.stringify(result).includes(key));
    }
    assert.equal(calls, 6);
  }
  const timed = await refreshAccounts({
    ...options, providers: ['deepseek'], env: { ...options.env, DEEPSEEK_API_KEY: key }, timeoutMs: 100,
    fetchImpl: async (_url, { signal }) => new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error(key)), { once: true })),
  });
  assert.equal(timed.outcomes.deepseek.status, 'timeout');
  assert.ok(!JSON.stringify(timed).includes(key));
});

test('invariant [persistence] offline accounts preserves exact amounts, Kimi Code windows, and redacted failure diagnostics', async t => {
  const options = fixture(t);
  const stored = () => readFileSync(accountsPath(options.project), 'utf8');
  const args = { project: options.project, cli: 'deepseek,kimi-open,kimi-code' };
  let at = now();
  const deps = {
    ...options,
    now: () => at,
    env: { ...options.env, DEEPSEEK_API_KEY: key, MOONSHOT_API_KEY: key, KIMI_CODE_API_KEY: key },
    request: async () => { throw Object.assign(new Error('offline'), { code: 'ENOENT' }); },
    codexVault: { listAccounts: async () => [] },
    fetchImpl: async url => json(url.includes('deepseek') ? deepseek : url.includes('moonshot') ? kimi : kimiCode),
  };
  const refreshed = await runAccounts({ ...args, refresh: true }, deps);
  assert.deepEqual(refreshed.accounts.slice(0, 4).map(row => row.cli), ['codex', 'claude', 'agy', 'opencode']);
  const [ds, moonshot, code] = refreshed.accounts.slice(4);
  assert.equal(ds.available, false);
  assert.equal(ds.unknownReason, null);
  assert.match(ds.accountMasked, /^sk-\*\*\*[a-f0-9]+$/);
  assert.deepEqual(ds.balances.map(({ currency, total, granted, toppedUp }) => [currency, total, granted, toppedUp]),
    [['CNY', '0.00', '0.00', '0.00'], ['USD', '7.20', '2.10', '5.10']]);
  assert.equal(ds.balances[0].source, 'deepseek-api');
  assert.equal(ds.balances[0].observedAt, new Date(at).toISOString());
  assert.deepEqual(moonshot.balances.map(({ currency, total, cash, voucher }) => [currency, total, cash, voucher]),
    [['USD', '0', '-2', '2']]);
  assert.equal(code.plan, 'Moderato');
  assert.equal(code.versionVerified, false);
  assert.deepEqual(code.windows.map(w => [w.kind, w.usedPercent, w.windowMinutes]),
    [['5h', 12.5, 300], ['weekly', 100, 10080]]);
  assert.equal(code.windows[0].resetsAt, new Date(reset).toISOString());
  const text = formatAccountsText(refreshed, deps);
  assert.match(text, /CNY 0\.00.*USD 7\.20/s);
  assert.match(text, /kimi-code.*12\.5%.*100%/);

  at += 1_000;
  const failed = await runAccounts({ ...args, refresh: true }, {
    ...deps, fetchImpl: async () => new Response('Authorization: Bearer ' + key, { status: 403 }),
  });
  const reread = await runAccounts(args, deps);
  assert.equal(failed.outcomes.deepseek.reason, 'api-auth-failed');
  const prior = reread.accounts.find(row => row.cli === 'deepseek');
  assert.deepEqual(prior.balances, ds.balances);
  assert.equal(prior.diagnostics[0].reason, 'api-auth-failed');
  for (const value of [stored(), text, JSON.stringify(refreshed), JSON.stringify(failed), JSON.stringify(reread), formatAccountsText(failed, deps)]) {
    assert.ok(!value.includes(key));
    assert.ok(!value.includes('Authorization'));
  }

  at += 1_000;
  const recovered = await runAccounts({ ...args, refresh: true }, deps);
  assert.equal(recovered.accounts.filter(row => row.cli === 'deepseek').length, 1);
  assert.equal(recovered.accounts.find(row => row.cli === 'deepseek').diagnostics, undefined);
});

test('zero-only Kimi Code window reports unknown usage and keeps its reset', async t => {
  const options = fixture(t);
  const result = await refreshAccounts({
    ...options, providers: ['kimi-code'], env: { ...options.env, KIMI_CODE_API_KEY: key },
    fetchImpl: async () => json({ plan: key, usages: { limit_5h: { used_ratio: 0, reset_time: reset } } }),
  });
  assert.equal(result.outcomes['kimi-code'].reason, 'usage-unavailable');
  assert.equal(result.observations[0].used_percent, null);
  assert.equal(result.observations[0].resets_at, new Date(reset).toISOString());
  assert.ok(!JSON.stringify(result).includes(key));
});
