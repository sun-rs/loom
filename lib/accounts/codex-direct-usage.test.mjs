import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountsView } from './view.mjs';

const NOW_ISO = '2026-11-27T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig-fake-unit-test-only`;
}

function makeFakeAuth({
  expOffsetSec = 3600,
  email = 'secret.user@example.com',
  accountId = 'acct-test-01',
  omitTopAccountId = false,
} = {}) {
  const accessToken = makeJwt({
    sub: 'user-sub-123',
    exp: NOW_SEC + expOffsetSec,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  });
  const idToken = makeJwt({
    sub: 'user-sub-123',
    email,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  });
  const refreshToken = 'rt_fake_secret_refresh_token_do_not_leak';
  return {
    tokens: {
      access_token: accessToken,
      id_token: idToken,
      refresh_token: refreshToken,
      ...(omitTopAccountId ? {} : { account_id: accountId }),
    },
  };
}

function makeUsageFixture(overrides = {}) {
  return {
    plan_type: 'pro',
    rate_limit: {
      allowed: true,
      limit_reached: false,
      primary_window: {
        used_percent: 24.5,
        limit_window_seconds: 18000,
        reset_at: NOW_SEC + 12400,
        reset_after_seconds: 12400,
      },
      secondary_window: {
        used_percent: 58.0,
        limit_window_seconds: 604800,
        reset_at: NOW_SEC + 502400,
        reset_after_seconds: 502400,
      },
    },
    credits: {
      has_credits: true,
      unlimited: false,
      balance: '1234.5',
      overage_limit_reached: false,
    },
    spend_control: { reached: false },
    rate_limit_reached_type: { type: 'rate_limit_reached' },
    rate_limit_reset_credits: { available_count: 3 },
    ...overrides,
  };
}

function makeResetCreditsFixture() {
  return {
    available_count: 99, // deliberately wrong to verify client-side filtering
    credits: [
      {
        id: 'rc_never',
        reset_type: 'all',
        status: 'available',
        granted_at: '2026-10-01T00:00:00Z',
        expires_at: null,
      },
      {
        id: 'rc_later',
        reset_type: 'all',
        status: 'available',
        granted_at: '2026-11-01T00:00:00Z',
        expires_at: '2026-12-15T00:00:00Z',
      },
      {
        id: 'rc_soonest',
        reset_type: 'all',
        status: 'available',
        granted_at: '2026-11-05T00:00:00Z',
        expires_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'rc_expired',
        reset_type: 'all',
        status: 'available',
        granted_at: '2026-09-01T00:00:00Z',
        expires_at: '2026-11-20T00:00:00Z',
      },
      {
        id: 'rc_used',
        reset_type: 'all',
        status: 'redeemed',
        granted_at: '2026-11-01T00:00:00Z',
        expires_at: '2026-12-30T00:00:00Z',
      },
    ],
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    async json() { return typeof body === 'string' ? JSON.parse(body) : body; },
  };
}

test('fetchCodexDirectUsage parses wham/usage and rate-limit-reset-credits with exact headers and sorting', async () => {
  const { fetchCodexDirectUsage, normalizeCodexPlan } = await import('./codex-direct-usage.mjs');
  const auth = makeFakeAuth({ omitTopAccountId: true });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {} });
    if (String(url).endsWith('/wham/usage')) return jsonResponse(makeUsageFixture());
    if (String(url).endsWith('/wham/rate-limit-reset-credits')) return jsonResponse(makeResetCreditsFixture());
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await fetchCodexDirectUsage({ readAuth: () => auth, fetchImpl, now: () => NOW_MS });
  assert.equal(result.ok, true);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.source, 'codex-wham-direct');
  assert.equal(calls.length, 2);

  // Verify strictly GET-only and never consume or oauth
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.doesNotMatch(call.url, /\/consume|\/oauth\/token/i);
    assert.equal(call.headers.Authorization, `Bearer ${auth.tokens.access_token}`);
    assert.equal(call.headers['ChatGPT-Account-Id'], 'acct-test-01');
    assert.equal(call.headers.Accept, 'application/json');
    assert.equal(call.headers.originator, 'codex_cli_rs');
    assert.match(call.headers['User-Agent'], /^codex_cli_rs\//);
  }
  assert.equal(calls[1].headers['OpenAI-Beta'], 'codex-1');

  const snap = result.snapshot;
  assert.equal(snap.cli, 'codex');
  assert.equal(snap.accountMasked, 's***@example.com');
  assert.equal(snap.plan, 'pro');
  assert.equal(snap.planLabel, 'Pro');
  assert.equal(snap.tokenStatus, 'valid');
  assert.equal(snap.spendControlReached, false);
  assert.equal(snap.rateLimitReachedType, 'rate_limit_reached');

  // Windows
  assert.equal(snap.windows.length, 2);
  const w5h = snap.windows.find(w => w.kind === '5h');
  const wWeek = snap.windows.find(w => w.kind === 'weekly');
  assert.equal(w5h.usedPercent, 24.5);
  assert.equal(w5h.remainingPercent, 75.5);
  assert.equal(w5h.windowMinutes, 300);
  assert.equal(w5h.resetsAt, new Date((NOW_SEC + 12400) * 1000).toISOString());
  assert.equal(wWeek.usedPercent, 58);
  assert.equal(wWeek.remainingPercent, 42);
  assert.equal(wWeek.windowMinutes, 10080);

  // Credits balance
  assert.deepEqual(snap.creditsBalance, {
    hasCredits: true,
    unlimited: false,
    balance: 1234.5,
    overageLimitReached: false,
  });

  // Reset cards filtered & sorted ascending (null last)
  assert.equal(snap.resetCredits, 3);
  assert.equal(snap.resetCards.availableCount, 3);
  assert.equal(snap.resetCards.canUse, true);
  assert.equal(snap.resetCards.reason, 'available');
  assert.equal(snap.resetCards.detailsAvailable, true);
  assert.equal(snap.resetCards.nextExpiresAt, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(snap.resetCards.cards.map(c => c.id), ['rc_soonest', 'rc_later', 'rc_never']);
  assert.equal(snap.resetCards.cards[2].expiresAt, null);

  // Plan normalization spot checks
  assert.deepEqual(normalizeCodexPlan('plus'), { plan: 'plus', planLabel: 'Plus' });
  assert.deepEqual(normalizeCodexPlan('team'), { plan: 'team', planLabel: 'Team' });
  assert.deepEqual(normalizeCodexPlan('enterprise_cbp_trial'), { plan: 'enterprise_cbp_trial', planLabel: 'Enterprise' });
  assert.deepEqual(normalizeCodexPlan('unknown'), { plan: null, planLabel: null });
});

test('fetchCodexDirectUsage derives nothing-to-reset when all windows are 0% and no-cards when 0 cards', async () => {
  const { fetchCodexDirectUsage } = await import('./codex-direct-usage.mjs');
  const auth = makeFakeAuth();

  const zeroUsage = makeUsageFixture({
    rate_limit: {
      allowed: true,
      limit_reached: false,
      primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_at: NOW_SEC + 18000 },
      secondary_window: { used_percent: 0, limit_window_seconds: 604800, reset_at: NOW_SEC + 604800 },
    },
    credits: { has_credits: true, unlimited: false, balance: 42.25, overage_limit_reached: false },
  });

  const resNothing = await fetchCodexDirectUsage({
    auth,
    now: () => NOW_MS,
    fetchImpl: async url => String(url).endsWith('/wham/usage')
      ? jsonResponse(zeroUsage)
      : jsonResponse(makeResetCreditsFixture()),
  });
  assert.equal(resNothing.ok, true);
  assert.equal(resNothing.snapshot.creditsBalance.balance, 42.25);
  assert.equal(resNothing.snapshot.resetCards.availableCount, 3);
  assert.equal(resNothing.snapshot.resetCards.canUse, false);
  assert.equal(resNothing.snapshot.resetCards.reason, 'nothing-to-reset');

  const resNoCards = await fetchCodexDirectUsage({
    auth,
    now: () => NOW_MS,
    fetchImpl: async url => String(url).endsWith('/wham/usage')
      ? jsonResponse(makeUsageFixture({ rate_limit_reset_credits: { available_count: 0 } }))
      : jsonResponse({ available_count: 0, credits: [] }),
  });
  assert.equal(resNoCards.ok, true);
  assert.equal(resNoCards.snapshot.resetCredits, 0);
  assert.equal(resNoCards.snapshot.resetCards.availableCount, 0);
  assert.equal(resNoCards.snapshot.resetCards.canUse, false);
  assert.equal(resNoCards.snapshot.resetCards.reason, 'no-cards');
});

test('fetchCodexDirectUsage degrades gracefully when rate-limit-reset-credits returns 404 or throws', async () => {
  const { fetchCodexDirectUsage } = await import('./codex-direct-usage.mjs');
  const auth = makeFakeAuth();

  for (const mode of ['404', 'network-error']) {
    const res = await fetchCodexDirectUsage({
      auth,
      now: () => NOW_MS,
      fetchImpl: async url => {
        if (String(url).endsWith('/wham/usage')) {
          return jsonResponse(makeUsageFixture({ rate_limit_reset_credits: { available_count: 2 } }));
        }
        if (mode === '404') return jsonResponse({ detail: 'Not Found' }, 404);
        throw new Error('ECONNRESET');
      },
    });
    assert.equal(res.ok, true, mode);
    assert.equal(res.snapshot.windows.length, 2, mode);
    assert.equal(res.snapshot.resetCredits, 2, mode);
    assert.equal(res.snapshot.resetCards.availableCount, 2, mode);
    assert.equal(res.snapshot.resetCards.detailsAvailable, false, mode);
    assert.equal(res.snapshot.resetCards.canUse, true, mode);
    assert.equal(res.snapshot.resetCards.reason, 'available', mode);
    assert.deepEqual(res.snapshot.resetCards.cards, [], mode);
  }
});

test('security redline: local JWT exp expired makes 0 HTTP requests and never calls /oauth/token', async () => {
  const { fetchCodexDirectUsage } = await import('./codex-direct-usage.mjs');
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    throw new Error('must not be called');
  };

  for (const expOffsetSec of [-10, 30]) { // already expired or within 60s buffer
    const auth = makeFakeAuth({ expOffsetSec });
    const res = await fetchCodexDirectUsage({ auth, fetchImpl, now: () => NOW_MS });
    assert.deepEqual(res, {
      ok: false,
      reason: 'access-token-expired',
      httpStatus: null,
      snapshot: null,
    });
  }
  assert.equal(fetchCalls, 0);
});

test('security redline: 401/403 returns access-token-expired, preserves last good snapshot, and leaks 0 secrets', async () => {
  const { fetchCodexDirectUsage, refreshCodexDirectUsage } = await import('./codex-direct-usage.mjs');
  const auth = makeFakeAuth({ email: 'private.owner@corp.example' });
  const secrets = [
    auth.tokens.access_token,
    auth.tokens.refresh_token,
    auth.tokens.id_token,
    'private.owner@corp.example',
  ];

  for (const status of [401, 403]) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method ?? 'GET' });
      return jsonResponse({
        error: {
          code: 'token_expired',
          message: `Provided authentication token is expired for private.owner@corp.example (${auth.tokens.access_token})`,
        },
      }, status);
    };

    const direct = await fetchCodexDirectUsage({ auth, fetchImpl, now: () => NOW_MS });
    assert.equal(direct.ok, false);
    assert.equal(direct.reason, 'access-token-expired');
    assert.equal(direct.httpStatus, status);
    assert.equal(direct.snapshot, null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.doesNotMatch(calls[0].url, /\/oauth\/token|\/consume/i);

    const prevSnap = {
      cli: 'codex',
      accountMasked: 'p***@corp.example',
      plan: 'pro',
      windows: [{ id: 'codex/primary', label: '5h', kind: '5h', usedPercent: 30, windowMinutes: 300 }],
    };
    const refreshed = await refreshCodexDirectUsage({
      auth,
      fetchImpl,
      now: () => NOW_MS,
      previousSnapshot: prevSnap,
    });
    assert.equal(refreshed.ok, false);
    assert.equal(refreshed.reason, 'access-token-expired');
    assert.equal(refreshed.httpStatus, status);
    assert.equal(refreshed.snapshot.tokenStatus, 'access-token-expired');
    assert.equal(refreshed.snapshot.windows[0].usedPercent, 30);

    const serialized = JSON.stringify({ direct, refreshed });
    for (const secret of secrets) {
      assert.equal(serialized.includes(secret), false, `must never leak secret on HTTP ${status}`);
    }
  }
});

test('refreshCodexDirectUsage is exposed via providers adapter and flows into buildAccountsView without leaking secrets', async () => {
  const { refreshCodexDirectUsage } = await import('../../daemon/account-refresh/providers.mjs');
  const auth = makeFakeAuth({ email: 'team.lead@example.org' });
  const res = await refreshCodexDirectUsage({
    auth,
    now: () => NOW_MS,
    fetchImpl: async url => String(url).endsWith('/wham/usage')
      ? jsonResponse(makeUsageFixture())
      : jsonResponse(makeResetCreditsFixture()),
  });

  assert.equal(res.ok, true);
  assert.equal(res.snapshot.source, 'codex-wham-direct');
  assert.equal(res.observations.length, 2);

  const view = buildAccountsView({ accounts: [res.snapshot] }, { now: () => NOW_MS, timeZone: 'UTC' });
  const codex = view.accounts.find(a => a.cli === 'codex');
  assert.equal(codex.accountMasked, 't***@example.org');
  assert.equal(codex.resetCredits, 3);
  assert.equal(codex.resetCards.availableCount, 3);
  assert.equal(codex.resetCards.canUse, true);
  assert.equal(codex.creditsBalance.balance, 1234.5);

  const serialized = JSON.stringify({ res, view });
  assert.equal(serialized.includes(auth.tokens.access_token), false);
  assert.equal(serialized.includes(auth.tokens.refresh_token), false);
  assert.equal(serialized.includes(auth.tokens.id_token), false);
  assert.equal(serialized.includes('team.lead@example.org'), false);
});
