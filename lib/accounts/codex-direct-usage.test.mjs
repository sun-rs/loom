import test from 'node:test';
import assert from 'node:assert/strict';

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
  const { fetchCodexDirectUsage } = await import('./codex-direct-usage.mjs');
  const { normalizeCodexPlan } = await import('../agent-accounts/lib/accounts/codex-direct-usage.mjs');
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

test('security redline: 401/403 returns access-token-expired and leaks no secrets', async () => {
  const { fetchCodexDirectUsage } = await import('./codex-direct-usage.mjs');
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

    const serialized = JSON.stringify(direct);
    for (const secret of secrets) {
      assert.equal(serialized.includes(secret), false, `must never leak secret on HTTP ${status}`);
    }
  }
});

// ============================================================================
// Ported Magpie @ 3b7a657 Go unit tests (C39 + C41 Batch 1)
// ============================================================================

test('magpie codex_request_test.go:TestCodexUserAgent formats CLI User-Agent and codexOS versions', async () => {
  const { codexUserAgent, codexOS, codexClientHeaders, codexAccountHeaders } = await import('./codex-direct-usage.mjs');

  const ua = codexUserAgent('0.159.0');
  assert.match(ua, /^codex_cli_rs\/0\.159\.0 \([^;]+; [^)]+\) /);

  assert.equal(codexOS({ platform: 'darwin', release: '26.6' }), 'Mac OS 26.6.0');
  assert.equal(codexOS({ platform: 'darwin', release: '26.6.1' }), 'Mac OS 26.6.1');
  assert.equal(codexOS({ platform: 'win32', release: '10.0.26100.4652' }), 'Windows 10.0.26100');
  assert.equal(codexOS({ platform: 'linux', release: '6.8' }), 'Linux 6.8.0');
  assert.equal(codexOS({ platform: 'linux', release: '' }), 'Linux');

  const clientHeaders = codexClientHeaders('0.172.0');
  assert.equal(clientHeaders.originator, 'codex_cli_rs');
  assert.match(clientHeaders['User-Agent'], /^codex_cli_rs\/0\.172\.0 \(/);

  const acctHeaders = codexAccountHeaders('acct-1', { codexVersion: '0.172.0' });
  assert.equal(acctHeaders['chatgpt-account-id'], 'acct-1');
  assert.equal(acctHeaders.originator, 'codex_cli_rs');
  assert.match(acctHeaders['User-Agent'], /^codex_cli_rs\/0\.172\.0 \(/);
});

test('magpie login_until_test.go:TestCodexLoginUntil and TestSIWCLoginUntil extract future subscription end', async () => {
  const { codexUntil, chatgptUntil } = await import('./codex-direct-usage.mjs');

  const futureToken = makeJwt({
    email: 'plus@example.com',
    'https://api.openai.com/auth': {
      chatgpt_plan_type: 'plus',
      chatgpt_subscription_active_until: '2099-11-19T16:12:01+00:00',
    },
  });
  const pastToken = makeJwt({
    email: 'pro@example.com',
    'https://api.openai.com/auth': {
      chatgpt_plan_type: 'pro',
      chatgpt_subscription_active_until: '2020-09-18T04:45:15+00:00',
    },
  });
  const noClaimToken = makeJwt({
    email: 'me@example.com',
    'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' },
  });

  assert.equal(codexUntil({ tokens: { id_token: futureToken } }, NOW_MS), '2099-11-19T16:12:01.000Z');
  assert.equal(codexUntil(JSON.stringify({ tokens: { id_token: futureToken } }), NOW_MS), '2099-11-19T16:12:01.000Z');
  assert.equal(codexUntil({ tokens: { id_token: pastToken } }, NOW_MS), null);
  assert.equal(codexUntil({ tokens: { id_token: noClaimToken } }, NOW_MS), null);
  assert.equal(codexUntil('not-json', NOW_MS), null);

  assert.equal(chatgptUntil(NOW_MS, noClaimToken, futureToken), '2099-11-19T16:12:01.000Z');
  assert.equal(chatgptUntil(NOW_MS, pastToken, futureToken), null);
});

test('magpie codex_expired_test.go:TestSignInExpiredWords matches 401 expired token replies only', async () => {
  const { signInExpired } = await import('./codex-direct-usage.mjs');

  const expiredBody = '{"error":{"message":"Provided authentication token is expired. Please try refreshing it.","type":null,"code":"token_expired","param":null},"status":401}';
  for (const [body, want] of [
    [expiredBody, true],
    ['{"detail":"Your authentication token has expired. Please try signing in again."}', true],
    ['{"error":{"code":"refresh_token_expired"}}', false],
    ['{"error":{"code":"token_revoked"}}', false],
    ['Unauthorized', false],
  ]) {
    assert.equal(signInExpired(401, body), want, body);
  }
  assert.equal(signInExpired(403, expiredBody), false);
});

test('magpie signin_revoked_test.go:TestSignInRevokedWords matches 401 revoked sign-in replies only', async () => {
  const { isSignInRevoked } = await import('./codex-direct-usage.mjs');

  for (const [status, body, want] of [
    [401, '{"error":{"message":"Encountered invalidated oauth token for user, failing request","code":"token_revoked"},"status":401}', true],
    [401, '{"error":"invalid_grant","error_description":"Refresh token has been revoked"}', true],
    [401, '{"error":{"code":"refresh_token_reused"}}', true],
    [401, '{"error":{"code":"token_expired","message":"Provided authentication token is expired."}}', false],
    [401, '{"error":{"message":"Incorrect API key provided"}}', false],
    [403, '{"error":{"code":"token_revoked"}}', false],
    [500, '{"error":{"code":"token_revoked"}}', false],
    [502, 'upstream connect error', false],
    [429, '{"error":{"code":"rate_limit_exceeded"}}', false],
  ]) {
    assert.equal(isSignInRevoked(status, body), want, `${status} ${body}`);
  }
});

test('magpie codex_usage_words_test.go:TestCodexUsageSaysWhy formats Cloudflare, JSON detail, and transport errors', async () => {
  const {
    codexUsageWords,
    codexStatusWords,
    isCloudflareChallenge,
    extractCodexErrorDetail,
    fetchCodexDirectUsage,
  } = await import('./codex-direct-usage.mjs');

  const cloudflareChallengePage = '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head><body><div class="main-wrapper" role="main"><div class="main-content"><noscript>Enable JavaScript and cookies to continue</noscript></div></div></body></html>';

  assert.equal(isCloudflareChallenge(cloudflareChallengePage), true);
  assert.equal(isCloudflareChallenge('{"detail":"Forbidden"}'), false);

  for (const [name, code, body, wantPrefix] of [
    ['cloudflare', 403, cloudflareChallengePage, "ChatGPT's Cloudflare check turned the usage read away (HTTP 403 Forbidden)"],
    ['401 parse', 401, '{"detail":"Could not parse your authentication token. Please try signing in again."}', 'ChatGPT answered the usage read with HTTP 401 Unauthorized: Could not parse your authentication token. Please try signing in again.'],
    ['401 bare', 401, '{"detail":"Unauthorized"}', 'ChatGPT answered the usage read with HTTP 401 Unauthorized: Unauthorized'],
    ['403 detail object', 403, '{"detail":{"code":"deactivated_workspace"}}', 'ChatGPT answered the usage read with HTTP 403 Forbidden: deactivated_workspace'],
    ['429', 429, '{"detail":"Too many requests"}', 'ChatGPT answered the usage read with HTTP 429 Too Many Requests: Too many requests'],
    ['502 empty', 502, '', 'ChatGPT answered the usage read with HTTP 502 Bad Gateway'],
    ['522', 522, cloudflareChallengePage.slice(0, 40), 'ChatGPT answered the usage read with HTTP 522'],
  ]) {
    const got = codexStatusWords(code, body);
    assert.ok(got.startsWith(wantPrefix), `${name}: got "${got}", want prefix "${wantPrefix}"`);
  }

  // Long detail truncation to 200 code points
  const longDetail = 'a'.repeat(250);
  const extracted = extractCodexErrorDetail(JSON.stringify({ detail: `  ${longDetail}\n  ` }));
  assert.equal([...extracted].length, 200);
  assert.ok(extracted.endsWith('…'));

  // codexUsageWords handles status, syntax, and network errors
  assert.match(codexUsageWords({ status: 429, body: '{"detail":"slow down"}' }), /HTTP 429 Too Many Requests: slow down/);
  assert.match(codexUsageWords(new SyntaxError('Unexpected end of JSON input')), /Unexpected end of JSON input/);
  assert.match(codexUsageWords(new Error('connect ECONNREFUSED')), /couldn't reach chatgpt\.com for the usage read: connect ECONNREFUSED/);

  // Real Pro usage shape (single weekly window, 0 reset credits)
  const realCodexUsage = '{"plan_type": "pro", "rate_limit": {"allowed": true, "limit_reached": false, "primary_window": {"used_percent": 0, "limit_window_seconds": 604800, "reset_after_seconds": 155647, "reset_at": 1793774287}, "secondary_window": null}, "credits": {"has_credits": true, "unlimited": false, "overage_limit_reached": false, "balance": "62500.0000000000"}, "spend_control": {"reached": false, "individual_limit": null}, "rate_limit_reached_type": null, "rate_limit_reset_credits": {"available_count": 0, "applicable_available_count": 0}}';
  const auth = makeFakeAuth();
  const realRes = await fetchCodexDirectUsage({
    auth,
    now: () => NOW_MS,
    fetchImpl: async () => jsonResponse(realCodexUsage, 200),
  });
  assert.equal(realRes.ok, true);
  assert.equal(realRes.snapshot.plan, 'pro');
  assert.equal(realRes.snapshot.windows.length, 1);
  assert.equal(realRes.snapshot.windows[0].usedPercent, 0);
  assert.equal(realRes.snapshot.creditsBalance.balance, 62500);
  assert.equal(realRes.snapshot.held, false);

  // Cloudflare 403 in fetchCodexDirectUsage surfaces clear detail without leaking secrets
  const cfRes = await fetchCodexDirectUsage({
    auth,
    now: () => NOW_MS,
    fetchImpl: async () => jsonResponse(cloudflareChallengePage, 403),
  });
  assert.equal(cfRes.ok, false);
  assert.equal(cfRes.httpStatus, 403);
  assert.match(cfRes.detail, /Cloudflare check turned the usage read away/);
});

test('magpie codex_resets_test.go:TestCodexResetsCounted and wire helpers parse read-only reset cards', async () => {
  const {
    fetchCodexResetCredits,
    firstResetCard,
    firstResetCardWhere,
    resetCardExpiresOf,
    isResetCardHeld,
    soonestResetCardExpiry,
    eachResetCard,
  } = await import('./codex-direct-usage.mjs');

  const { formatResetCreditsWords, sortResetCards } = await import('../agent-accounts/lib/accounts/codex-direct-usage.mjs');
  const soon = '2026-10-03T14:30:00Z';
  const later = '2026-11-01T00:00:00Z';

  // Words formatting
  assert.equal(formatResetCreditsWords({ count: 1 }), '1 reset');
  assert.equal(formatResetCreditsWords({ count: 2 }), '2 resets');
  assert.equal(formatResetCreditsWords({ byWindow: true, fiveHour: 2, weekly: 1 }), '2 five-hour resets · 1 weekly reset');

  // Wire helpers
  const wire = {
    available_count: 3,
    credits: [
      { id: 'a', status: 'available', granted_at: '2026-09-01T00:00:00Z', expires_at: later },
      { id: 'b', status: 'redeemed', granted_at: '2026-09-01T00:00:00Z', expires_at: '2026-09-20T00:00:00Z' },
      { id: 'd', status: 'available', granted_at: '2026-09-02T00:00:00Z', expires_at: null },
      { id: 'c', status: 'available', granted_at: '2026-09-02T00:00:00Z', expires_at: soon },
    ],
  };
  assert.deepEqual(firstResetCard(wire), { id: 'c', expiresAt: '2026-10-03T14:30:00.000Z' });
  assert.deepEqual(
    firstResetCardWhere(wire, exp => exp === null),
    { id: 'd', expiresAt: null },
  );
  assert.equal(soonestResetCardExpiry(wire), '2026-10-03T14:30:00.000Z');
  assert.equal(resetCardExpiresOf(wire, 'a'), '2026-11-01T00:00:00.000Z');
  assert.equal(resetCardExpiresOf(wire, 'd'), null);
  assert.equal(isResetCardHeld(wire, 'a'), true);
  assert.equal(isResetCardHeld(wire, 'b'), false);
  assert.equal(isResetCardHeld(wire, 'missing'), false);
  assert.deepEqual(eachResetCard(wire).map(c => c.id), ['c', 'a', 'd']);

  const unsorted = [{ id: 'x', expiresAt: null }, { id: 'y', expiresAt: later }, { id: 'z', expiresAt: soon }];
  sortResetCards(unsorted);
  assert.deepEqual(unsorted.map(c => c.id), ['z', 'y', 'x']);

  // fetchCodexResetCredits: count <= 0 makes 0 HTTP requests
  let asked = 0;
  const fetchNone = async () => { asked += 1; return jsonResponse({}, 200); };
  assert.equal(await fetchCodexResetCredits({ fetchImpl: fetchNone, accessToken: 'tok', accountId: 'acct-1', count: 0 }), null);
  assert.equal(await fetchCodexResetCredits({ fetchImpl: fetchNone, accessToken: 'tok', accountId: 'acct-1', count: -1 }), null);
  assert.equal(asked, 0);

  // details unreadable -> untilUnread: true, count preserved
  const unreadable = await fetchCodexResetCredits({
    fetchImpl: async () => { asked += 1; return jsonResponse('err', 500); },
    accessToken: 'tok',
    accountId: 'acct-1',
    count: 2,
  });
  assert.equal(asked, 1);
  assert.equal(unreadable.count, 2);
  assert.equal(unreadable.until, null);
  assert.equal(unreadable.untilUnread, true);
  assert.equal(unreadable.detailsAvailable, false);

  // each of those left -> sorted, soonest first
  const full = await fetchCodexResetCredits({
    fetchImpl: async () => jsonResponse(wire, 200),
    accessToken: 'tok',
    accountId: 'acct-1',
    count: 3,
  });
  assert.equal(full.count, 3);
  assert.equal(full.until, '2026-10-03T14:30:00.000Z');
  assert.equal(full.untilUnread, false);
  assert.deepEqual(full.each.map(c => c.id), ['c', 'a', 'd']);
});
