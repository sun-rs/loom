import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { formatView, readSnapshot, refresh } from '../index.mjs';

const clock = () => Date.parse('2026-11-29T12:00:00Z');
const marker = ['sk', 'synthetic-usage-fixture'].join('-');
const reset = '2026-11-29T15:00:00Z';
const deepseek = {
  is_available: false,
  balance_infos: [
    { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
    { currency: 'USD', total_balance: '7.20', granted_balance: '2.10', topped_up_balance: '5.10' },
  ],
  account_id: marker,
};
const kimi = { code: 0, data: { available_balance: 0, cash_balance: -2, voucher_balance: 2 } };
const kimiCode = {
  tier: 'Moderato',
  usages: { limit_5h: { used_ratio: 0.125, reset_time: reset }, limit_7d: { used_ratio: 1, reset_time: '2026-12-05T12:00:00Z' } },
};
const providers = ['deepseek', 'kimi-open', 'kimi-code'];
const payloads = { deepseek, 'kimi-open': kimi, 'kimi-code': kimiCode };
const reply = (body, status = 200) => ({ status, body, identity: { identity: 'fixture-account' } });

function fixture(t) {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-accounts-balances-'));
  t.after(() => rmSync(storageDir, { recursive: true, force: true }));
  return { storageDir, now: clock };
}

test('invariant [egress] API-key refresh only performs GET on the configured provider and never follows redirects', async t => {
  const calls = [];
  const result = await refresh({
    ...fixture(t), providers: ['deepseek', { provider: 'kimi-open', region: 'cn' }, 'kimi-code'],
    transport: async ({ provider, operation, method, redirect, region, ...request }) => {
      calls.push(provider);
      assert.equal(operation, 'balance');
      assert.equal(method, 'GET');
      assert.equal(redirect, 'error');
      assert.equal(region, provider === 'kimi-open' ? 'cn' : null);
      assert.ok(!Object.hasOwn(request, 'headers'));
      return reply(payloads[provider]);
    },
  });
  assert.deepEqual(calls.sort(), providers.toSorted());
  assert.deepEqual(Object.values(result.outcomes).map(row => row.status), ['ok', 'ok', 'ok']);
});

test('invariant [egress] failure diagnostics never reproduce response bodies or credentials and requests are single-attempt', async t => {
  const options = fixture(t);
  for (const cli of providers) {
    const run = (transport, extra) => refresh({ ...options, providers: [cli], force: true, transport, ...extra });
    const missing = await run();
    assert.equal(missing.outcomes[cli].reason, 'no-credentials');
    let calls = 0;
    for (const [reason, handle] of [
      ['api-auth-failed', () => reply(marker, 401)],
      ['api-auth-failed', () => reply(marker, 403)],
      ['api-http-error', () => reply(marker, 429)],
      ['invalid-response', () => reply(marker)],
      ['invalid-response', () => reply({ message: marker })],
      ['api-network-error', () => { throw new Error(marker); }],
    ]) {
      const result = await run(() => { calls++; return handle(); });
      assert.equal(result.outcomes[cli].reason, reason);
      assert.deepEqual(result.snapshots, []);
      assert.ok(!JSON.stringify(result).includes(marker));
    }
    assert.equal(calls, 6);
    let timeoutCalls = 0;
    const timed = await run(({ signal }) => {
      timeoutCalls++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error(marker)), { once: true }));
    }, { timeoutMs: 100 });
    assert.equal(timed.outcomes[cli].status, 'timeout');
    assert.ok(!JSON.stringify(timed).includes(marker));
    assert.equal(timeoutCalls, 1);
  }
});

test('invariant [persistence] offline accounts preserves exact amounts, Kimi Code windows, and redacted failure diagnostics', async t => {
  let at = clock();
  const options = { ...fixture(t), now: () => at, providers, force: true };
  const transport = ({ provider }) => reply(payloads[provider]);
  const refreshed = formatView(await refresh({ ...options, transport }), options);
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
  const text = formatView(refreshed, { ...options, format: 'text' });
  assert.match(text, /CNY 0\.00.*USD 7\.20/s);
  assert.match(text, /kimi-code.*12\.5%.*100%/);

  at += 1_000;
  const failed = await refresh({ ...options, transport: () => reply(marker, 403) });
  const reread = formatView(readSnapshot(options), options);
  assert.equal(failed.outcomes.deepseek.reason, 'api-auth-failed');
  const prior = reread.accounts.find(row => row.cli === 'deepseek');
  assert.deepEqual(prior.balances, ds.balances);
  assert.equal(prior.diagnostics[0].reason, 'api-auth-failed');
  for (const value of [readFileSync(join(options.storageDir, 'accounts.json'), 'utf8'), text,
    JSON.stringify(refreshed), JSON.stringify(failed), JSON.stringify(reread)]) {
    assert.ok(!value.includes(marker));
    assert.ok(!value.includes('Authorization'));
  }

  at += 1_000;
  const recovered = formatView(await refresh({ ...options, transport }), options);
  assert.equal(recovered.accounts.filter(row => row.cli === 'deepseek').length, 1);
  assert.equal(recovered.accounts.find(row => row.cli === 'deepseek').diagnostics, undefined);
});

test('zero-only Kimi Code window reports unknown usage and keeps its reset', async t => {
  const result = await refresh({
    ...fixture(t), providers: ['kimi-code'],
    transport: () => reply({ plan: marker, usages: { limit_5h: { used_ratio: 0, reset_time: reset } } }),
  });
  assert.equal(result.outcomes['kimi-code'].reason, 'usage-unavailable');
  assert.equal(result.snapshots[0].used_percent, null);
  assert.equal(result.snapshots[0].resets_at, new Date(reset).toISOString());
  assert.ok(!JSON.stringify(result).includes(marker));
});
