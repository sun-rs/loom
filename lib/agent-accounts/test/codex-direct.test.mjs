import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collect, formatView, readSnapshot, refresh } from '../index.mjs';

const now = Date.parse('2026-11-26T15:00:00Z');
const observedAt = new Date(now).toISOString();
const weeklyReset = '2026-12-03T15:00:00.000Z';
const firstExpiry = '2026-12-01T00:00:00.000Z';
const secondExpiry = '2026-12-05T00:00:00.000Z';
const marker = ['sk', 'synthetic-direct-marker'].join('-');
const email = ['codex.fixture', 'example.com'].join('@');
const usage = {
  plan_type: 'pro',
  rate_limit: {
    primary_window: { used_percent: 12, limit_window_seconds: 18000 },
    secondary_window: { used_percent: 34, limit_window_seconds: 604800, reset_at: Date.parse(weeklyReset) / 1000 },
  },
  rate_limit_reset_credits: { available_count: 2 },
  credits: { has_credits: true, balance: 88.5 },
  ignored: marker,
};
const cards = { credits: [
  { id: 'later', status: 'available', expires_at: secondExpiry },
  { id: 'selected-card', status: 'available', expires_at: firstExpiry },
  { id: 'no-expiry', status: 'available' },
  { id: 'already-expired', status: 'available', expires_at: observedAt },
  { id: 'already-used', status: 'used', expires_at: secondExpiry },
] };
const ok = body => ({ status: 200, body, identity: { identity: 'synthetic-account', email } });
const profile = { provider: 'codex', direct: true, accountRef: 'fixture', expectedIdentity: 'synthetic-account' };

function options(t) {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-accounts-direct-'));
  t.after(() => rmSync(storageDir, { recursive: true, force: true }));
  return { storageDir, now, providers: [profile], force: true };
}

test('Codex direct probe parses usage and reset credits through read-only GET operations with sorting', async t => {
  const opts = options(t);
  const requests = [];
  const stored = await refresh({
    ...opts, transport: ({ operation, ...request }) => {
      requests.push(operation);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.ok(!Object.hasOwn(request, 'headers'));
      assert.equal(request.provider, 'codex');
      return ok(operation === 'codex-usage' ? usage : cards);
    },
  });
  assert.deepEqual(requests, ['codex-usage', 'codex-reset-cards']);
  assert.equal(stored.outcomes.codex.status, 'ok');
  const [account] = formatView(stored, opts).accounts;
  assert.equal(account.plan, 'Pro');
  assert.equal(account.accountMasked, 'c***@example.com');
  assert.equal(account.resetCards.availableCount, 3);
  assert.equal(account.resetCards.canUse, true);
  assert.equal(account.resetCards.nextExpiresAt, firstExpiry);
  assert.deepEqual(account.resetCards.cards.map(row => row.id), ['selected-card', 'later', 'no-expiry']);
  assert.equal(account.creditsBalance.balance, 88.5);
  assert.equal(account.tokenStatus, 'valid');
  for (const value of [JSON.stringify(account), readFileSync(join(opts.storageDir, 'accounts.json'), 'utf8')]) {
    assert.ok(!value.includes(email));
    assert.ok(!value.includes(marker));
    assert.ok(!value.includes('synthetic-account'));
  }
});

test('invariant [persistence] Codex card IDs and expiry survive a fresh read of the quota cache', async t => {
  const opts = options(t);
  await refresh({
    ...opts, transport: ({ operation }) => ok(operation === 'codex-usage' ? usage : { credits: [cards.credits[1]] }),
  });
  const [account] = formatView(readSnapshot(opts), opts).accounts;
  assert.deepEqual(account.resetCards.cards.map(({ id, expiresAt }) => [id, expiresAt]), [['selected-card', firstExpiry]]);
  assert.equal(account.resetCards.availableCount, 1);
  assert.deepEqual(account.windows.map(w => w.kind), ['5h', 'weekly']);
  assert.equal(account.windows[1].resetsAt, weeklyReset);
  assert.match(formatView(readSnapshot(opts), { ...opts, format: 'text' }), /selected-card.*2026-12-01/);
});

test('Codex direct probe reports nothing-to-reset at zero usage and skips details at zero cards', async t => {
  const opts = options(t);
  const usageAtZero = { ...usage, rate_limit: { primary_window: { ...usage.rate_limit.primary_window, used_percent: 0 } } };
  for (const count of [2, 0]) {
    let calls = 0;
    const result = await refresh({
      ...opts, now: now + (count ? 1000 : 2000), transport: ({ operation }) => {
        calls++;
        return ok(operation === 'codex-usage'
          ? { ...usageAtZero, rate_limit_reset_credits: { available_count: count } } : cards);
      },
    });
    assert.equal(calls, count ? 2 : 1);
    const value = formatView(result, opts).accounts[0].resetCards;
    assert.equal(value.canUse, false);
    assert.equal(value.reason, count ? 'nothing-to-reset' : 'no-cards');
  }
});

test('Codex direct probe keeps the wire count when reset credit lookup returns 404 or throws', async t => {
  const opts = options(t);
  for (const fail of [() => ({ status: 404, body: marker }), () => { throw new Error(marker); }]) {
    let attempts = 0;
    const stored = await refresh({
      ...opts, transport: ({ operation }) => {
        attempts++;
        return operation === 'codex-usage' ? ok(usage) : fail();
      },
    });
    const { resetCards } = formatView(stored, opts).accounts[0];
    assert.equal(resetCards.availableCount, 2);
    assert.equal(resetCards.detailsAvailable, false);
    assert.deepEqual(resetCards.cards, []);
    assert.equal(attempts, 2);
  }
});

test('invariant [retry] Codex direct 401 and 403 preserve last good snapshot with an expired-login marker', async t => {
  const opts = options(t);
  const saved = await refresh({ ...opts, transport: ({ operation }) => ok(operation === 'codex-usage' ? usage : cards) });
  for (const status of [401, 403]) {
    let calls = 0;
    const expired = await refresh({
      ...opts, now: now + status, transport: () => { calls++; return { status, body: marker }; },
      runner: () => assert.fail('direct usage cannot fall back to the CLI'),
    });
    assert.equal(calls, 1);
    assert.equal(expired.outcomes.codex.reason, 'access-token-expired');
    assert.deepEqual(expired.snapshots, saved.snapshots.map(row => ({ ...row, age_ms: row.age_ms + status })));
    assert.equal(formatView(readSnapshot(opts), opts).accounts[0].tokenStatus, 'access-token-expired');
    assert.doesNotMatch(JSON.stringify(expired), new RegExp(marker));
  }
});

test('Codex direct wire responses can also be collected without a runner or transport', async () => {
  const result = await collect({
    kind: 'probe', profile, payload: { response: ok(usage), cards: ok(cards) },
  }, { now });
  assert.equal(result.outcome.status, 'ok');
  assert.equal(result.observations[0].source, 'codex-wham-direct');
  assert.equal(result.observations[0].reset_cards.nextExpiresAt, firstExpiry);
  assert.equal(result.observations[0].masked_account, 'c***@example.com');
  assert.doesNotMatch(JSON.stringify(result), /account_ref|synthetic-account/);
});
