/**
 * Read-only direct fetcher for Codex official subscription usage and rate-limit reset credits.
 *
 * Strictly read-only:
 * - Only issues GET requests to /backend-api/wham/usage and /backend-api/wham/rate-limit-reset-credits.
 * - Never calls POST /backend-api/wham/rate-limit-reset-credits/consume.
 * - Never calls /oauth/token or refreshes rotating refresh_token (C33 D2=A).
 * - Never writes back auth.json and never exposes tokens or raw emails in outputs or errors.
 *
 * Portions of header construction, usage/credits/reset-card parsing, and JWT expiry detection are
 * ported from MIT-licensed yetone/magpie and farion1231/cc-switch (see repository root SOURCES.md).
 */

import os from 'node:os';
import { maskEmail, redactText } from './view.mjs';

export const CODEX_DIRECT_SOURCE = 'codex-wham-direct';
export const CODEX_DEFAULT_BASE_URL = 'https://chatgpt.com/backend-api';
export const CODEX_USAGE_PATH = '/wham/usage';
export const CODEX_RESET_CREDITS_PATH = '/wham/rate-limit-reset-credits';
export const DEFAULT_EXP_BUFFER_SEC = 60;
export const DEFAULT_USAGE_TIMEOUT_MS = 15_000;
export const DEFAULT_RESET_TIMEOUT_MS = 8_000;
export const DEFAULT_CODEX_VERSION = '0.172.0';

// Ported from yetone/magpie internal/provider/codex_expired.go:27-33 (MIT)
const EXPIRED_TOKEN_PATTERN = /\btoken_expired\b|authentication token (is|has) expired|please try refreshing it/i;

// Ported from yetone/magpie internal/provider/subscription_usage.go:1331-1339 (MIT)
const CODEX_WORKSPACE_PLANS = new Set([
  'free_workspace', 'team', 'self_serve_business_prolite', 'self_serve_business_usage_based',
  'business', 'ent26', 'enterprise_cbp_automation', 'enterprise_cbp_trial',
  'enterprise_cbp_usage_based', 'enterprise_cbp_view_only', 'enterprise',
  'hc', 'finserv', 'law', 'sci', 'education', 'edu', 'edu_plus', 'edu_pro', 'quorum', 'k12',
]);
const CODEX_RESERVE_PLANS = new Set(['team', 'self_serve_business_prolite']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toIso(value) {
  if (value == null) return null;
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function titleCaseWords(raw) {
  return String(raw ?? '')
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

function sanitizeErrorText(text, secrets = []) {
  let out = redactText(String(text ?? ''));
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.replaceAll(secret, '[redacted]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-jwt]');
  return out.slice(0, 300);
}

/**
 * Decode a JWT payload segment without verifying signatures (pure local inspection).
 */
export function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Local JWT `exp` check with safety buffer (C33 D2=A).
 * Ported from yetone/magpie internal/provider/codex_access_only.go:43-47 (MIT).
 */
export function isAccessTokenExpired(token, { nowMs = Date.now(), bufferSec = DEFAULT_EXP_BUFFER_SEC } = {}) {
  const payload = decodeJwtPayload(token);
  const exp = payload?.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) return false;
  const effectiveBuffer = Number.isFinite(bufferSec) && bufferSec >= 0 ? bufferSec : DEFAULT_EXP_BUFFER_SEC;
  return (nowMs / 1000) + effectiveBuffer >= exp;
}

/**
 * Detect 401/403 token expiration replies from ChatGPT backend.
 * Ported from yetone/magpie internal/provider/codex_expired.go:27-33 (MIT).
 */
export function isSignInExpiredResponse(status, bodyText = '') {
  if (status === 401 || status === 403) return true;
  return status === 401 && EXPIRED_TOKEN_PATTERN.test(String(bodyText ?? ''));
}

/**
 * Read-only credential extraction from an in-memory Codex auth object.
 * Never mutates input and never returns refresh_token or raw email.
 */
export function extractCodexAuthReadOnly(auth) {
  if (!isObject(auth)) {
    return { accessToken: null, accountId: null, accountMasked: null, secrets: [] };
  }
  const tokens = isObject(auth.tokens) ? auth.tokens : auth;
  const accessToken = typeof tokens.access_token === 'string' && tokens.access_token.trim()
    ? tokens.access_token.trim()
    : null;
  const idToken = typeof tokens.id_token === 'string' && tokens.id_token.trim()
    ? tokens.id_token.trim()
    : null;
  const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token.trim()
    ? tokens.refresh_token.trim()
    : null;

  const idClaims = idToken ? decodeJwtPayload(idToken) : null;
  const accessClaims = accessToken ? decodeJwtPayload(accessToken) : null;

  const accountIdCandidate =
    (typeof tokens.account_id === 'string' && tokens.account_id.trim()) ||
    idClaims?.['https://api.openai.com/auth']?.chatgpt_account_id ||
    accessClaims?.['https://api.openai.com/auth']?.chatgpt_account_id ||
    null;
  const accountId = typeof accountIdCandidate === 'string' && accountIdCandidate.trim()
    ? accountIdCandidate.trim()
    : null;

  const rawEmail =
    (typeof idClaims?.email === 'string' && idClaims.email.trim()) ||
    (typeof idClaims?.['https://api.openai.com/profile']?.email === 'string' &&
      idClaims['https://api.openai.com/profile'].email.trim()) ||
    (typeof accessClaims?.email === 'string' && accessClaims.email.trim()) ||
    null;
  const accountMasked = rawEmail ? maskEmail(rawEmail) : null;

  const secrets = [accessToken, idToken, refreshToken, rawEmail].filter(Boolean);
  return { accessToken, accountId, accountMasked, secrets };
}

/**
 * Build Codex CLI-compatible User-Agent string without spawning subprocesses.
 * Ported from yetone/magpie internal/provider/codex_request.go:140-153 (MIT).
 */
export function codexUserAgent(version = DEFAULT_CODEX_VERSION) {
  const platform = process.platform;
  const archMap = { arm64: 'arm64', x64: 'x86_64' };
  const arch = archMap[process.arch] ?? process.arch;
  const release = os.release();
  const osName = platform === 'darwin'
    ? `Mac OS ${release}`
    : platform === 'win32'
      ? `Windows ${release}`
      : `Linux ${release}`;
  const term = platform === 'darwin'
    ? 'Apple_Terminal/455'
    : platform === 'win32'
      ? 'WindowsTerminal'
      : 'xterm-256color';
  return `codex_cli_rs/${version} (${osName}; ${arch}) ${term}`;
}

/**
 * Build required read-only headers for /wham/usage and /wham/rate-limit-reset-credits.
 * Ported from yetone/magpie internal/provider/codex_request.go:68-112 &
 * farion1231/cc-switch src-tauri/src/services/subscription.rs:1023-1031 (MIT).
 */
export function buildCodexDirectHeaders(
  accessToken,
  accountId,
  { includeBeta = false, codexVersion = DEFAULT_CODEX_VERSION } = {},
) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'User-Agent': codexUserAgent(codexVersion),
    originator: 'codex_cli_rs',
  };
  if (accountId) headers['ChatGPT-Account-Id'] = accountId;
  if (includeBeta) headers['OpenAI-Beta'] = 'codex-1';
  return headers;
}

/**
 * Normalize Codex plan_type to canonical slug and display label.
 * Ported from farion1231/cc-switch src-tauri/src/services/subscription.rs:896-930 (MIT).
 */
export function normalizeCodexPlan(planType) {
  if (typeof planType !== 'string') return { plan: null, planLabel: null };
  const plan = planType.trim().toLowerCase();
  if (!plan || plan === 'unknown') return { plan: null, planLabel: null };
  const known = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    prolite: 'Pro 100',
    pro: 'Pro',
    promax: 'Pro 500',
    team: 'Team',
    self_serve_business_usage_based: 'Business',
    self_serve_business_prolite: 'Business Premium',
    edu: 'Edu',
    edu_plus: 'Edu Plus',
    edu_pro: 'Edu Pro',
  };
  if (Object.hasOwn(known, plan)) return { plan, planLabel: known[plan] };
  if (plan === 'business' || plan === 'ent26' || plan.startsWith('enterprise')) {
    return { plan, planLabel: 'Enterprise' };
  }
  return { plan, planLabel: titleCaseWords(plan) };
}

/**
 * Parse paid add-on credits balance (distinct from rate-limit reset cards).
 * Ported from yetone/magpie internal/provider/subscription_usage.go:1257-1264 &
 * farion1231/cc-switch src-tauri/src/services/subscription.rs:934-946 (MIT).
 */
export function parseCodexCreditsBalance(credits) {
  if (!isObject(credits)) return null;
  const hasCredits = Boolean(credits.has_credits);
  const unlimited = Boolean(credits.unlimited);
  const overageLimitReached = Boolean(credits.overage_limit_reached);
  let balance = null;
  if (typeof credits.balance === 'number') {
    if (Number.isFinite(credits.balance)) balance = credits.balance;
  } else if (typeof credits.balance === 'string' && credits.balance.trim()) {
    const parsed = Number.parseFloat(credits.balance.trim());
    if (Number.isFinite(parsed)) balance = parsed;
  }
  return { hasCredits, unlimited, balance, overageLimitReached };
}

function parseCodexWindow(raw, bucket, { observedAt, nowMs }) {
  if (!isObject(raw)) return null;
  const used = typeof raw.used_percent === 'number' && Number.isFinite(raw.used_percent) &&
    raw.used_percent >= 0 && raw.used_percent <= 100
    ? raw.used_percent
    : null;
  const remaining = used == null ? null : Math.round((100 - used) * 100) / 100;
  const limitSecs = typeof raw.limit_window_seconds === 'number' &&
    Number.isFinite(raw.limit_window_seconds) && raw.limit_window_seconds > 0
    ? raw.limit_window_seconds
    : null;
  const windowMinutes = limitSecs == null ? null : Math.round(limitSecs / 60);
  let resetsAt = null;
  if (typeof raw.reset_at === 'number' && Number.isFinite(raw.reset_at) && raw.reset_at > 0) {
    resetsAt = toIso(raw.reset_at * 1000);
  } else if (typeof raw.reset_after_seconds === 'number' &&
    Number.isFinite(raw.reset_after_seconds) && raw.reset_after_seconds > 0) {
    resetsAt = toIso(nowMs + raw.reset_after_seconds * 1000);
  }
  const kind = windowMinutes === 300 ? '5h' : windowMinutes === 10080 ? 'weekly' : 'model';
  const label = kind === '5h' ? '5h' : kind === 'weekly' ? '周' : windowMinutes ? `${windowMinutes}m` : bucket;
  return {
    id: `codex/${bucket}`,
    bucket,
    label,
    kind,
    model: null,
    usedPercent: used,
    remainingPercent: remaining,
    windowMinutes,
    resetsAt,
    source: CODEX_DIRECT_SOURCE,
    observedAt,
  };
}

/**
 * Determine whether the Codex account is held at limit (read-only status).
 * Ported from yetone/magpie internal/provider/subscription_usage.go:1365-1403 (MIT).
 */
function isCodexHeld(data, creditsBalance) {
  if (data?.rate_limit?.allowed !== false) return false;
  if (creditsBalance && (creditsBalance.hasCredits || creditsBalance.unlimited)) return false;
  const spent = data?.spend_control?.reached === true;
  const reachedType = data?.rate_limit_reached_type?.type;
  const otherReason = typeof reachedType === 'string' && reachedType !== 'rate_limit_reached';
  const plan = typeof data?.plan_type === 'string' ? data.plan_type.trim().toLowerCase() : '';
  const workspace = CODEX_WORKSPACE_PLANS.has(plan) && !CODEX_RESERVE_PLANS.has(plan);
  if (workspace && creditsBalance && !creditsBalance.overageLimitReached && !spent && !otherReason) {
    return false;
  }
  return true;
}

/**
 * Derive read-only reset card availability and eligibility without ever calling /consume.
 * Ported from farion1231/cc-switch src-tauri/src/services/subscription.rs:985-1016 &
 * yetone/magpie internal/provider/codex_resets.go:59-224 (MIT).
 */
export function deriveResetCards({
  detailsPayload = null,
  detailsAvailable = false,
  fallbackAvailableCount = null,
  windows = [],
  nowMs = Date.now(),
} = {}) {
  let cards = [];
  let availableCount = 0;

  if (detailsAvailable && isObject(detailsPayload) && Array.isArray(detailsPayload.credits)) {
    const valid = [];
    for (const entry of detailsPayload.credits) {
      if (!isObject(entry) || entry.status !== 'available') continue;
      let expiresAt = null;
      let expiresMs = Infinity;
      if (entry.expires_at != null) {
        const parsed = Date.parse(entry.expires_at);
        if (Number.isFinite(parsed)) {
          if (parsed <= nowMs) continue; // expired
          expiresAt = new Date(parsed).toISOString();
          expiresMs = parsed;
        }
        // Unparseable expires_at is kept as non-expiring (cc-switch convention)
      }
      valid.push({
        sortKey: expiresMs,
        card: {
          id: typeof entry.id === 'string' ? entry.id : null,
          resetType: typeof entry.reset_type === 'string' ? entry.reset_type : null,
          status: 'available',
          grantedAt: toIso(entry.granted_at),
          expiresAt,
        },
      });
    }
    valid.sort((a, b) => a.sortKey - b.sortKey);
    cards = valid.map(item => item.card);
    availableCount = cards.length;
  } else if (Number.isSafeInteger(fallbackAvailableCount) && fallbackAvailableCount >= 0) {
    availableCount = fallbackAvailableCount;
  }

  const hasUsedWindow = windows.some(w => typeof w?.usedPercent === 'number' && w.usedPercent > 0);
  let canUse = false;
  let reason = 'no-cards';
  if (availableCount > 0) {
    if (hasUsedWindow) {
      canUse = true;
      reason = 'available';
    } else {
      canUse = false;
      reason = 'nothing-to-reset';
    }
  }

  return {
    availableCount,
    canUse,
    reason,
    nextExpiresAt: cards[0]?.expiresAt ?? null,
    detailsAvailable: Boolean(detailsAvailable),
    cards,
  };
}

async function fetchGetJson(fetchImpl, url, headers, { timeoutMs, maxRetries = 0, secrets = [] }) {
  const retries = Number.isSafeInteger(maxRetries) ? Math.min(2, Math.max(0, maxRetries)) : 0;
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const status = response.status;
      if (status === 401 || status === 403) {
        const bodyText = await response.text().catch(() => '');
        return { ok: false, status, expired: isSignInExpiredResponse(status, bodyText), data: null };
      }
      if (!response.ok) {
        if (status >= 500 && attempt < retries) continue;
        return { ok: false, status, expired: false, data: null };
      }
      const rawText = await response.text();
      const data = JSON.parse(rawText);
      return { ok: true, status, expired: false, data };
    } catch (error) {
      lastError = error;
      if (attempt < retries) continue;
      return {
        ok: false,
        status: null,
        expired: false,
        data: null,
        error: sanitizeErrorText(error?.message ?? 'network-error', secrets),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    ok: false,
    status: null,
    expired: false,
    data: null,
    error: sanitizeErrorText(lastError?.message ?? 'network-error', secrets),
  };
}

/**
 * Directly fetch Codex official read-only usage and reset credits using in-memory auth.
 * Never refreshes tokens, never calls /oauth/token, never calls /consume.
 */
export async function fetchCodexDirectUsage({
  auth,
  readAuth,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  expBufferSec = DEFAULT_EXP_BUFFER_SEC,
  timeoutMs = DEFAULT_USAGE_TIMEOUT_MS,
  resetTimeoutMs = DEFAULT_RESET_TIMEOUT_MS,
  maxRetries = 0,
  baseUrl = CODEX_DEFAULT_BASE_URL,
  codexVersion = DEFAULT_CODEX_VERSION,
} = {}) {
  const nowMs = typeof now === 'function' ? Number(now()) : Number(now);
  const observedAt = new Date(nowMs).toISOString();

  let rawAuth = auth;
  if (rawAuth === undefined && typeof readAuth === 'function') {
    rawAuth = await readAuth();
  }
  const { accessToken, accountId, accountMasked, secrets } = extractCodexAuthReadOnly(rawAuth);
  if (!accessToken) {
    return { ok: false, reason: 'missing-access-token', httpStatus: null, snapshot: null };
  }

  // Local JWT exp pre-check: 0 HTTP requests if expired or within safety buffer
  if (isAccessTokenExpired(accessToken, { nowMs, bufferSec: expBufferSec })) {
    return { ok: false, reason: 'access-token-expired', httpStatus: null, snapshot: null };
  }

  const normalizedBase = String(baseUrl ?? CODEX_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const usageUrl = normalizedBase + CODEX_USAGE_PATH;
  const resetUrl = normalizedBase + CODEX_RESET_CREDITS_PATH;

  const usageHeaders = buildCodexDirectHeaders(accessToken, accountId, { includeBeta: false, codexVersion });
  const usageRes = await fetchGetJson(fetchImpl, usageUrl, usageHeaders, { timeoutMs, maxRetries, secrets });

  if (usageRes.expired || usageRes.status === 401 || usageRes.status === 403) {
    return {
      ok: false,
      reason: 'access-token-expired',
      httpStatus: usageRes.status,
      snapshot: null,
    };
  }
  if (!usageRes.ok || !isObject(usageRes.data)) {
    return {
      ok: false,
      reason: usageRes.status ? 'http-error' : 'network-error',
      httpStatus: usageRes.status,
      snapshot: null,
      ...(usageRes.error && { detail: usageRes.error }),
    };
  }

  const data = usageRes.data;
  const { plan, planLabel } = normalizeCodexPlan(data.plan_type);
  const windows = [];
  const primary = parseCodexWindow(data.rate_limit?.primary_window, 'primary', { observedAt, nowMs });
  const secondary = parseCodexWindow(data.rate_limit?.secondary_window, 'secondary', { observedAt, nowMs });
  if (primary) windows.push(primary);
  if (secondary) windows.push(secondary);

  const creditsBalance = parseCodexCreditsBalance(data.credits);
  const fallbackAvailableCount = Number.isSafeInteger(data.rate_limit_reset_credits?.available_count) &&
    data.rate_limit_reset_credits.available_count >= 0
    ? data.rate_limit_reset_credits.available_count
    : null;

  // Best-effort read-only GET for reset card details; degrades gracefully on 404/network failure
  const resetHeaders = buildCodexDirectHeaders(accessToken, accountId, { includeBeta: true, codexVersion });
  const resetRes = await fetchGetJson(fetchImpl, resetUrl, resetHeaders, {
    timeoutMs: resetTimeoutMs,
    maxRetries: 0,
    secrets,
  });
  const detailsAvailable = resetRes.ok && isObject(resetRes.data) && Array.isArray(resetRes.data.credits);
  const hasResetInfo = detailsAvailable || fallbackAvailableCount !== null;
  const resetCards = hasResetInfo
    ? deriveResetCards({
      detailsPayload: detailsAvailable ? resetRes.data : null,
      detailsAvailable,
      fallbackAvailableCount,
      windows,
      nowMs,
    })
    : null;

  const snapshot = {
    cli: 'codex',
    accountMasked,
    plan,
    planLabel,
    active: null,
    resetCredits: resetCards ? resetCards.availableCount : null,
    ...(resetCards && {
      resetCreditsEvidence: { source: CODEX_DIRECT_SOURCE, observedAt },
      resetCards,
    }),
    ...(creditsBalance && { creditsBalance }),
    spendControlReached: Boolean(data.spend_control?.reached),
    rateLimitReachedType: typeof data.rate_limit_reached_type?.type === 'string'
      ? data.rate_limit_reached_type.type
      : null,
    rateLimitAllowed: typeof data.rate_limit?.allowed === 'boolean' ? data.rate_limit.allowed : null,
    rateLimitReached: typeof data.rate_limit?.limit_reached === 'boolean' ? data.rate_limit.limit_reached : null,
    held: isCodexHeld(data, creditsBalance),
    tokenStatus: 'valid',
    source: CODEX_DIRECT_SOURCE,
    observedAt,
    windows,
  };

  return {
    ok: true,
    source: CODEX_DIRECT_SOURCE,
    httpStatus: usageRes.status,
    snapshot,
  };
}

/**
 * Explicit refresh entry point for Goal 4 account-refresh integration.
 * Preserves previousSnapshot (annotated with tokenStatus: 'access-token-expired') when token expires.
 */
export async function refreshCodexDirectUsage(options = {}) {
  const { previousSnapshot = null, active = null, accountRef = null } = options;
  const result = await fetchCodexDirectUsage(options);

  if (!result.ok) {
    if (result.reason === 'access-token-expired' && isObject(previousSnapshot)) {
      return {
        ...result,
        tokenStatus: 'access-token-expired',
        snapshot: { ...previousSnapshot, tokenStatus: 'access-token-expired' },
        observations: [],
      };
    }
    return { ...result, observations: [] };
  }

  const snapshot = {
    ...result.snapshot,
    ...(typeof active === 'boolean' && { active }),
  };

  const observations = snapshot.windows.map(win => ({
    cli: 'codex',
    source: CODEX_DIRECT_SOURCE,
    observed_at: snapshot.observedAt,
    ...(accountRef && { account_ref: accountRef }),
    masked_account: snapshot.accountMasked,
    plan: snapshot.planLabel ?? snapshot.plan,
    active: snapshot.active,
    reset_credits: snapshot.resetCredits,
    limit_id: 'codex',
    bucket: win.bucket,
    scope: 'account',
    model: null,
    used_percent: win.usedPercent,
    remaining_percent: win.remainingPercent,
    window_minutes: win.windowMinutes,
    resets_at: win.resetsAt,
  }));

  return {
    ...result,
    tokenStatus: 'valid',
    snapshot,
    observations,
  };
}
