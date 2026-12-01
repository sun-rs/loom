/**
 * Read-only direct fetcher for Codex official subscription usage and rate-limit reset credits.
 *
 * Strictly read-only:
 * - Only issues GET requests to /backend-api/wham/usage and /backend-api/wham/rate-limit-reset-credits.
 * - Never calls reset-credit consume endpoints (C39 / C41).
 * - Never calls /oauth/token or refreshes rotating refresh_token (C33 D2=A / C41).
 * - Never writes back auth.json and never exposes tokens or raw emails in outputs or errors.
 *
 * Functions ported 1:1 from MIT-licensed yetone/magpie @ 3b7a657 and farion1231/cc-switch
 * (see repository root SOURCES.md).
 */

import http from 'node:http';
import os from 'node:os';
import { codexGoesOnCredits, deriveResetCards, isCodexHeld, normalizeCodexPlan, parseCodexCreditsBalance,
  parseCodexWindow, parseResetCardExpiry, sortResetCards } from '../agent-accounts/lib/accounts/codex-direct-usage.mjs';
import { maskEmail, redactText } from '../agent-accounts/lib/accounts/view.mjs';

export const CODEX_DIRECT_SOURCE = 'codex-wham-direct';
export const CODEX_DEFAULT_BASE_URL = 'https://chatgpt.com/backend-api';
const CODEX_USAGE_PATH = '/wham/usage';
export const CODEX_RESET_CREDITS_PATH = '/wham/rate-limit-reset-credits';
const DEFAULT_EXP_BUFFER_SEC = 60;
const DEFAULT_USAGE_TIMEOUT_MS = 15_000;
const DEFAULT_RESET_TIMEOUT_MS = 8_000;
const DEFAULT_CODEX_VERSION = '0.172.0';

// Ported from magpie internal/provider/codex_expired.go@3b7a657:expiredWords
const EXPIRED_TOKEN_PATTERN = /\btoken_expired\b|authentication token (is|has) expired|please try refreshing it/i;

// Ported from magpie internal/provider/signin_revoked.go@3b7a657:revokedWords
const REVOKED_TOKEN_PATTERN = /\btoken_revoked\b|\btoken_invalidated\b|\brefresh_token_(reused|invalidated|expired)\b|\binvalid_grant\b|invalidated oauth token|(token|sign-in) (has been|was) revoked/i;

const VERSION_RE = /\d+(\.\d+)*/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toIso(value) {
  if (value == null) return null;
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function parseJsonInput(raw) {
  if (isObject(raw)) return raw;
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'string' ? raw : '';
  if (!text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
 * Ported from magpie internal/provider/codex_access_only.go@3b7a657:accessTokenRunOut
 */
function isAccessTokenExpired(token, { nowMs = Date.now(), bufferSec = DEFAULT_EXP_BUFFER_SEC } = {}) {
  const effectiveBuffer = Number.isFinite(bufferSec) && bufferSec >= 0 ? bufferSec : DEFAULT_EXP_BUFFER_SEC;
  const exp = decodeJwtPayload(token)?.exp;
  return Number.isFinite(exp) && exp > 0 && nowMs + effectiveBuffer * 1000 >= Math.trunc(exp) * 1000;
}

// Ported from magpie internal/provider/codex_expired.go@3b7a657:SignInExpired
export function signInExpired(status, bodyText = '') {
  return status === 401 && EXPIRED_TOKEN_PATTERN.test(String(bodyText ?? ''));
}

/**
 * Detect 401/403 token expiration replies from ChatGPT backend.
 * Ported from magpie internal/provider/codex_expired.go@3b7a657:SignInExpired
 */
function isSignInExpiredResponse(status, bodyText = '') {
  if (status === 401 || status === 403) return true;
  return signInExpired(status, bodyText);
}

// Ported from magpie internal/provider/signin_revoked.go@3b7a657:SignInRevoked
export function isSignInRevoked(status, bodyText = '') {
  return status === 401 && REVOKED_TOKEN_PATTERN.test(String(bodyText ?? ''));
}
// Ported from magpie internal/provider/codex_usage_words.go@3b7a657:cloudflareChallenge
export function isCloudflareChallenge(body) {
  const b = (Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? '')).toLowerCase();
  return b.includes('<html') && (
    b.includes('just a moment') ||
    b.includes('challenge-platform') ||
    b.includes('cf_chl') ||
    b.includes('cf-chl') ||
    b.includes('attention required')
  );
}
// Ported from magpie internal/provider/codex_usage_words.go@3b7a657:codexSaid
export function extractCodexErrorDetail(body) {
  const v = parseJsonInput(body);
  if (!v) return '';
  let said = '';
  for (const raw of [v.detail, v.error]) {
    if (raw == null || said !== '') continue;
    if (typeof raw === 'string') {
      said = raw;
      continue;
    }
    if (isObject(raw)) {
      said = typeof raw.message === 'string' && raw.message ? raw.message : (typeof raw.code === 'string' ? raw.code : '');
    }
  }
  said = said.trim().split(/\s+/).filter(Boolean).join(' ');
  const runes = [...said];
  if (runes.length > 200) {
    said = `${runes.slice(0, 199).join('')}…`;
  }
  return said;
}
// Ported from magpie internal/provider/codex_usage_words.go@3b7a657:codexStatusWords
export function codexStatusWords(status, body = '') {
  const statusText = http.STATUS_CODES[status] ?? '';
  const statusLabel = `HTTP ${status} ${statusText}`.trim();
  if (isCloudflareChallenge(body)) {
    return `ChatGPT's Cloudflare check turned the usage read away (${statusLabel}): chatgpt.com wants a browser check from this network; a proxy or VPN address is the usual cause`;
  }
  const said = extractCodexErrorDetail(body);
  return `ChatGPT answered the usage read with ${statusLabel}${said ? `: ${said}` : ''}`;
}

// Ported from magpie internal/provider/codex_usage_words.go@3b7a657:codexUsageWords
export function codexUsageWords(err) {
  if (err == null) return '';
  if (isObject(err) && typeof err.status === 'number' && Number.isFinite(err.status)) {
    return codexStatusWords(err.status, err.body ?? '');
  }
  if (err instanceof SyntaxError || (isObject(err) && err.code === 'INVALID_USAGE_JSON')) {
    return `ChatGPT's usage reply isn't one Loom reads: ${err.message ?? String(err)}`;
  }
  const message = err instanceof Error ? err.message : String(err);
  return `couldn't reach chatgpt.com for the usage read: ${message}`;
}
/**
 * Read-only credential extraction from an in-memory Codex auth object.
 * Never mutates input and never returns refresh_token or raw email.
 * Ported from magpie internal/provider/account.go@3b7a657:codexTokenAsKept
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

// Ported from magpie internal/provider/codex_request.go@3b7a657:codexOS
export function codexOS({ platform = process.platform, release = os.release() } = {}) {
  const three = v => {
    let out = v;
    while ((out.match(/\./g) ?? []).length < 2) {
      out += '.0';
    }
    return out;
  };
  const matched = String(release ?? '').match(VERSION_RE)?.[0] ?? '';
  if (platform === 'darwin') {
    return matched ? `Mac OS ${three(matched)}` : 'Mac OS';
  }
  if (platform === 'win32' || platform === 'windows') {
    if (!matched) return 'Windows';
    const parts = matched.split('.');
    return `Windows ${parts.length > 3 ? parts.slice(0, 3).join('.') : matched}`;
  }
  return matched ? `Linux ${three(matched)}` : 'Linux';
}

/**
 * Build Codex CLI-compatible User-Agent string without spawning subprocesses.
 * Ported from magpie internal/provider/codex_request.go@3b7a657:codexUserAgent
 */
export function codexUserAgent(version = DEFAULT_CODEX_VERSION, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const archMap = { arm64: 'arm64', x64: 'x86_64', amd64: 'x86_64' };
  const rawArch = opts.arch ?? process.arch;
  const arch = archMap[rawArch] ?? rawArch;
  const osName = codexOS({ platform, release: opts.release ?? os.release() });
  const term = platform === 'darwin'
    ? 'Apple_Terminal/455'
    : (platform === 'win32' || platform === 'windows')
      ? 'WindowsTerminal'
      : 'xterm-256color';
  return `codex_cli_rs/${version} (${osName}; ${arch}) ${term}`;
}

// Ported from magpie internal/provider/codex_request.go@3b7a657:codexClientHeaders
export function codexClientHeaders(codexVersion = DEFAULT_CODEX_VERSION, opts = {}) {
  return {
    originator: 'codex_cli_rs',
    'User-Agent': codexUserAgent(codexVersion, opts),
  };
}

// Ported from magpie internal/provider/codex_request.go@3b7a657:codexAccountHeaders
export function codexAccountHeaders(accountId, { codexVersion = DEFAULT_CODEX_VERSION } = {}) {
  const headers = codexClientHeaders(codexVersion);
  if (accountId) {
    return { 'chatgpt-account-id': accountId, ...headers };
  }
  return headers;
}

/**
 * Build required read-only headers for /wham/usage and /wham/rate-limit-reset-credits.
 * Ported from magpie internal/provider/codex_request.go@3b7a657:codexAccountHeaders
 */
export function buildCodexDirectHeaders(
  accessToken,
  accountId,
  { includeBeta = false, codexVersion = DEFAULT_CODEX_VERSION } = {},
) {
  const client = codexClientHeaders(codexVersion);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'User-Agent': client['User-Agent'],
    originator: client.originator,
  };
  if (accountId) headers['ChatGPT-Account-Id'] = accountId;
  if (includeBeta) headers['OpenAI-Beta'] = 'codex-1';
  return headers;
}

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:chatgptUntil
export function chatgptUntil(nowMs, ...tokens) {
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  for (const tok of tokens) {
    const claims = decodeJwtPayload(tok);
    const s = claims?.['https://api.openai.com/auth']?.chatgpt_subscription_active_until;
    if (typeof s !== 'string' || !s.trim()) continue;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms) || ms <= now) return null;
    return new Date(ms).toISOString();
  }
  return null;
}

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexUntil
export function codexUntil(auth, nowMs = Date.now()) {
  const parsed = parseJsonInput(auth);
  if (!parsed) return null;
  const tokens = isObject(parsed.tokens) ? parsed.tokens : parsed;
  if (typeof tokens.id_token !== 'string' || !tokens.id_token) return null;
  return chatgptUntil(nowMs, tokens.id_token);
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.firstWhere
export function firstResetCardWhere(wire, ok = () => true) {
  if (!isObject(wire) || !Array.isArray(wire.credits)) return null;
  let bestId = '';
  let bestAt = null;
  let bestMs = Infinity;
  for (const c of wire.credits) {
    if (!isObject(c) || c.status !== 'available' || typeof c.id !== 'string' || !c.id) continue;
    const at = parseResetCardExpiry(c.expires_at);
    if (!ok(at)) continue;
    const ms = at == null ? Infinity : Date.parse(at);
    if (!bestId || (at != null && (bestAt == null || ms < bestMs))) {
      bestId = c.id;
      bestAt = at;
      bestMs = ms;
    }
  }
  return bestId ? { id: bestId, expiresAt: bestAt } : null;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.first
export function firstResetCard(wire) {
  return firstResetCardWhere(wire, () => true);
}
// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.expiresOf
export function resetCardExpiresOf(wire, creditId) {
  if (!isObject(wire) || !Array.isArray(wire.credits) || !creditId) return null;
  for (const c of wire.credits) {
    if (isObject(c) && c.id === creditId) return parseResetCardExpiry(c.expires_at);
  }
  return null;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.held
export function isResetCardHeld(wire, creditId) {
  if (!isObject(wire) || !Array.isArray(wire.credits) || !creditId) return false;
  return wire.credits.some(c => isObject(c) && c.id === creditId && c.status === 'available');
}
// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.soonest
export function soonestResetCardExpiry(wire) {
  return firstResetCard(wire)?.expiresAt ?? null;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.each
export function eachResetCard(wire) {
  if (!isObject(wire) || !Array.isArray(wire.credits)) return [];
  const out = [];
  for (const c of wire.credits) {
    if (!isObject(c) || c.status !== 'available' || typeof c.id !== 'string' || !c.id) continue;
    out.push({
      id: c.id,
      resetType: typeof c.reset_type === 'string' ? c.reset_type : null,
      status: 'available',
      grantedAt: toIso(c.granted_at),
      expiresAt: parseResetCardExpiry(c.expires_at),
    });
  }
  return sortResetCards(out);
}
/**
 * Best-effort read-only GET /wham/rate-limit-reset-credits.
 * Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResets
 */
export async function fetchCodexResetCredits({
  fetchImpl = globalThis.fetch,
  baseUrl = CODEX_DEFAULT_BASE_URL,
  accessToken,
  accountId = null,
  count = 0,
  timeoutMs = DEFAULT_RESET_TIMEOUT_MS,
  codexVersion = DEFAULT_CODEX_VERSION,
  secrets = [],
} = {}) {
  if (!Number.isFinite(count) || count <= 0) return null;
  const normalizedBase = String(baseUrl ?? CODEX_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const resetUrl = normalizedBase + CODEX_RESET_CREDITS_PATH;
  const resetHeaders = buildCodexDirectHeaders(accessToken, accountId, { includeBeta: true, codexVersion });
  const resetRes = await fetchGetJson(fetchImpl, resetUrl, resetHeaders, {
    timeoutMs,
    maxRetries: 0,
    secrets,
  });
  if (!resetRes.ok || !isObject(resetRes.data) || !Array.isArray(resetRes.data.credits)) {
    return {
      count,
      until: null,
      untilUnread: true,
      detailsAvailable: false,
      each: [],
      payload: null,
    };
  }
  const each = eachResetCard(resetRes.data);
  return {
    count,
    until: soonestResetCardExpiry(resetRes.data),
    untilUnread: false,
    detailsAvailable: true,
    each: each.length === count ? each : [],
    payload: resetRes.data,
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
        redirect: 'error',
        headers,
        signal: controller.signal,
      });
      const status = response.status;
      if (status === 401 || status === 403) {
        const bodyText = await response.text().catch(() => '');
        return {
          ok: false,
          status,
          bodyText,
          expired: isSignInExpiredResponse(status, bodyText),
          revoked: isSignInRevoked(status, bodyText),
          data: null,
          error: sanitizeErrorText(codexStatusWords(status, bodyText), secrets),
        };
      }
      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        if (status >= 500 && attempt < retries) continue;
        return {
          ok: false,
          status,
          bodyText,
          expired: false,
          revoked: false,
          data: null,
          error: sanitizeErrorText(codexStatusWords(status, bodyText), secrets),
        };
      }
      const rawText = await response.text();
      const data = JSON.parse(rawText);
      return { ok: true, status, bodyText: rawText, expired: false, revoked: false, data };
    } catch (error) {
      lastError = error;
      if (attempt < retries) continue;
      return {
        ok: false,
        status: null,
        bodyText: '',
        expired: false,
        revoked: false,
        data: null,
        error: sanitizeErrorText(codexUsageWords(error), secrets),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    ok: false,
    status: null,
    bodyText: '',
    expired: false,
    revoked: false,
    data: null,
    error: sanitizeErrorText(codexUsageWords(lastError ?? new Error('network-error')), secrets),
  };
}

/**
 * Directly fetch Codex official read-only usage and reset credits using in-memory auth.
 * Never refreshes tokens, never calls /oauth/token, never calls consume.
 * Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexWindowsLeft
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

  const usageHeaders = buildCodexDirectHeaders(accessToken, accountId, { includeBeta: false, codexVersion });
  const usageRes = await fetchGetJson(fetchImpl, usageUrl, usageHeaders, { timeoutMs, maxRetries, secrets });

  if (usageRes.expired || usageRes.status === 401 || usageRes.status === 403) {
    return {
      ok: false,
      reason: 'access-token-expired',
      httpStatus: usageRes.status,
      snapshot: null,
      ...(usageRes.revoked && { revoked: true }),
      ...(usageRes.error && { detail: usageRes.error }),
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
  const goesOnCredits = codexGoesOnCredits(data);
  const fallbackAvailableCount = Number.isSafeInteger(data.rate_limit_reset_credits?.available_count) &&
    data.rate_limit_reset_credits.available_count >= 0
    ? data.rate_limit_reset_credits.available_count
    : null;

  // Best-effort read-only GET for reset card details; skipped when usage explicitly reports 0 cards
  const shouldFetchResetDetails = fallbackAvailableCount === null || fallbackAvailableCount > 0;
  const resetLookup = shouldFetchResetDetails
    ? await fetchCodexResetCredits({
      fetchImpl,
      baseUrl: normalizedBase,
      accessToken,
      accountId,
      count: fallbackAvailableCount ?? 1,
      timeoutMs: resetTimeoutMs,
      codexVersion,
      secrets,
    })
    : null;
  const detailsAvailable = Boolean(resetLookup?.detailsAvailable);
  const hasResetInfo = detailsAvailable || fallbackAvailableCount !== null;
  const resetCards = hasResetInfo
    ? deriveResetCards({
      detailsPayload: detailsAvailable ? resetLookup.payload : null,
      detailsAvailable,
      fallbackAvailableCount,
      windows,
      nowMs,
    })
    : null;

  const subscriptionUntil = codexUntil(rawAuth, nowMs);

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
    ...(subscriptionUntil && { subscriptionUntil }),
    goesOnCredits,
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
