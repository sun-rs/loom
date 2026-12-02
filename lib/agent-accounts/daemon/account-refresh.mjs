import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { accountVersion, verifiedAccountVersion } from '../adapters/accounts/versions.mjs';
import { apiKeyRegion, apiKeySources } from '../lib/accounts/api-key.mjs';
import { expectsClaudeIdentity, matchesClaudeIdentity } from '../lib/accounts/claude-identity.mjs';
import { parseCodexDirectUsage } from '../lib/accounts/codex-direct-usage.mjs';
import { maskEmail } from '../lib/accounts/view.mjs';
import { readText, writeState } from './io.mjs';
import { refreshAccountSources, refreshAccountDiagnostic } from './accounts.mjs';
import { parseBalance, parseKimiCode } from './account-refresh/balances.mjs';
import { withCliRefreshLock } from './account-refresh/lock.mjs';
import { RefreshFailure, rejectShape } from './account-refresh/process.mjs';
import { readProvider } from './account-refresh/providers.mjs';

const API_PROVIDERS = Object.keys(apiKeySources);
const DEFAULT_TIMEOUT = 50_000;
const BACKOFF_BASE = 15 * 60_000;
const BACKOFF_MAX = 4 * 60 * 60_000;
const C44 = 'billed-usage-detected';
const safeReasons = new Set([
  'account-mismatch', 'invalid-account-directory', 'access-token-expired', 'cli-rpc-failed', 'cli-process-failed',
  'cli-output-limit', 'cli-timeout', 'cli-not-found', 'invalid-cli-executable',
  'unsupported-version-shape', 'not-signed-in', 'usage-unavailable', 'no-credentials',
  'refresh-cancelled', C44, 'api-network-error', 'api-timeout', 'invalid-region',
  'api-auth-failed', 'api-http-error', 'invalid-response', 'lock-timeout', 'probe-failed',
]);
const safeStatuses = new Set(['error', 'not-signed-in', 'unsupported', 'timeout']);
const hash = value => createHash('sha256').update(value).digest('hex');
export const profileRef = profile => typeof profile.accountRef === 'string' && /^[a-z\d][a-z\d_.:-]{0,127}$/i.test(profile.accountRef)
  ? profile.accountRef : undefined;

function failure(error, signal) {
  if (signal?.aborted && error?.reason !== C44) return { status: 'error', reason: 'refresh-cancelled' };
  if (error instanceof RefreshFailure && safeReasons.has(error.reason) && safeStatuses.has(error.status)) {
    return { status: error.status, reason: error.reason };
  }
  return { status: 'error', reason: 'probe-failed' };
}

function verifyIdentity(profile, { identity, email }) {
  const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : null;
  if (profile.expectedIdentity != null && identity !== profile.expectedIdentity ||
      profile.expectedEmail != null && normalizeEmail(email) !== normalizeEmail(profile.expectedEmail)) {
    throw new RefreshFailure('error', 'account-mismatch');
  }
}

function observationsFor(data, profile, ctx, unverified) {
  const { provider } = profile;
  const email = maskEmail(data.email);
  const identity = data.identity ?? (email && !data.email.includes('*') ? data.email.trim().toLowerCase() : null);
  const ref = profileRef(profile) ?? (identity ? hash(JSON.stringify([provider, identity])) : undefined);
  const evidence = {
    cli: provider, source: refreshAccountSources[provider], observed_at: new Date(ctx.startedAt).toISOString(),
    ...(unverified && { cli_version: accountVersion(ctx.version), version_status: 'unverified' }),
    ...(ref && { account_ref: ref }),
    ...(!profileRef(profile) && { generation: 'refresh:' + provider }),
    masked_account: email, plan: data.plan ?? null, active: profile.active ?? data.active ?? null,
    reset_credits: data.resetCredits ?? null, expires_at: data.expiresAt ?? null,
  };
  const windows = data.windows.length || ![email, evidence.active, evidence.expires_at, evidence.reset_credits]
    .some(value => value != null) ? data.windows : [{}];
  return windows.map(window => ({ ...evidence, ...window, plan: window.plan ?? evidence.plan }));
}

function getResponse(response) {
  if (!Number.isInteger(response?.status)) rejectShape();
  if (response.status === 401 || response.status === 403) {
    throw new RefreshFailure('error', 'api-auth-failed');
  }
  if (response.status < 200 || response.status >= 300) throw new RefreshFailure('error', 'api-http-error');
  return response.body;
}

async function readBalance(profile, ctx, transport) {
  const { provider } = profile;
  if (!transport) throw new RefreshFailure('not-signed-in', 'no-credentials');
  const region = provider === 'kimi-open' ? apiKeyRegion(profile.region ?? 'intl') : null;
  if (provider === 'kimi-open' && !region) throw new RefreshFailure('error', 'invalid-region');
  const response = await ctx.invoke(transport, { operation: 'balance', method: 'GET', redirect: 'error', region });
  verifyIdentity(profile, response?.identity ?? {});
  const body = getResponse(response);
  const identity = profileRef(profile) ?? (typeof response?.identity?.identity === 'string'
    ? hash(JSON.stringify([provider, region, response.identity.identity])) : undefined);
  const sample = {
    cli: provider, source: apiKeySources[provider], observed_at: new Date(ctx.startedAt).toISOString(),
    ...(identity && { account_ref: identity, masked_account: 'sk-***' + hash(identity).slice(0, 12) }),
  };
  const parsed = provider === 'kimi-code' ? parseKimiCode(body) : parseBalance(provider, body, region);
  if (!parsed) throw new RefreshFailure('error', 'invalid-response');
  if (provider !== 'kimi-code') return { observations: [{ ...sample, ...parsed, region }] };
  const observations = parsed.windows.map(window => ({ ...sample, ...window }));
  return {
    observations, versionStatus: 'unverified',
    ...(observations.every(window => window.used_percent == null) && { status: 'unsupported', reason: 'usage-unavailable' }),
  };
}

async function readDirect(profile, ctx, transport) {
  if (!transport) throw new RefreshFailure('not-signed-in', 'no-credentials');
  const response = await ctx.invoke(transport, { operation: 'codex-usage', method: 'GET', redirect: 'error' });
  const identity = response?.identity ?? {};
  if ([401, 403].includes(response?.status) || response?.reason === 'access-token-expired') {
    throw new RefreshFailure('error', 'access-token-expired');
  }
  const data = getResponse(response);
  verifyIdentity(profile, identity);
  let details;
  if (data?.rate_limit && data.rate_limit_reset_credits?.available_count !== 0) {
    try {
      const cards = await ctx.invoke(transport, { operation: 'codex-reset-cards', method: 'GET', redirect: 'error' });
      if (cards?.identity) verifyIdentity({ expectedIdentity: identity.identity, expectedEmail: identity.email }, cards.identity);
      details = getResponse(cards);
    } catch (error) {
      if (ctx.callerSignal?.aborted || error?.reason === 'account-mismatch') throw error;
    }
  }
  const observations = parseCodexDirectUsage(data, {
    details, nowMs: ctx.startedAt, email: identity.email, expiresAt: identity.expiresAt,
  });
  if (!observations?.length) rejectShape();
  const ref = profileRef(profile) ?? (typeof identity.identity === 'string'
    ? hash(JSON.stringify(['codex', identity.identity])) : undefined);
  return { observations: observations.map(row => ({ ...row, ...(ref && { account_ref: ref }) })) };
}

export async function probe(profile, { runner, transport, now, timeoutMs = DEFAULT_TIMEOUT, signal }) {
  const { provider } = profile;
  const accountRef = profileRef(profile);
  const source = profile.direct === true && provider === 'codex' ? 'codex-wham-direct' : refreshAccountSources[provider];
  const outcome = { cli: provider, ...(accountRef && { accountRef }), source,
    ...(provider === 'claude' && profile.registered === true && { registered: true }) };
  const controller = new AbortController();
  const probeSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const startedAt = now();
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2_147_483_647) : DEFAULT_TIMEOUT;
  const deadline = performance.now() + timeout;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new RefreshFailure(signal?.aborted ? 'error' : 'timeout',
    signal?.aborted ? 'refresh-cancelled' : API_PROVIDERS.includes(provider) ? 'api-timeout' : 'cli-timeout'));
  probeSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  const verifyClaude = provider === 'claude' && (profile.registered === true || expectsClaudeIdentity(profile)) ? account => {
    if (!matchesClaudeIdentity(profile, account)) throw new RefreshFailure('error', 'account-mismatch');
  } : undefined;
  const ctx = {
    runner, startedAt, expectedHome: profile.expectedHome, verifyClaude,
    callerSignal: signal, version: null,
    invoke: async (adapter, request) => {
      if (probeSignal.aborted) throw new RefreshFailure('error', 'refresh-cancelled');
      return Promise.race([aborted, Promise.resolve().then(() => adapter({
        provider, accountRef, ...request, signal: probeSignal, deadline,
      }))]);
    },
  };
  try {
    if (probeSignal.aborted) return { outcome: { ...outcome, status: 'error', reason: 'refresh-cancelled' }, observations: [] };
    if (provider === 'codex' && profile.active === false) {
      return { outcome: { ...outcome, status: 'skipped', reason: 'inactive-codex-archived' }, observations: [] };
    }
    if (API_PROVIDERS.includes(provider) || source === 'codex-wham-direct') {
      const { observations, ...result } = API_PROVIDERS.includes(provider)
        ? await readBalance(profile, ctx, transport) : await readDirect(profile, ctx, transport);
      return { outcome: { ...outcome, status: 'ok', ...result }, observations };
    }
    if (!runner) throw new RefreshFailure('not-signed-in', 'not-signed-in');
    const data = await readProvider[provider](ctx);
    if (!verifyClaude) verifyIdentity(profile, data);
    const unverified = !verifiedAccountVersion(provider, ctx.version);
    return {
      outcome: { ...outcome, status: 'ok', version: accountVersion(ctx.version), ...(unverified && { versionStatus: 'unverified' }) },
      observations: observationsFor(data, profile, ctx, unverified),
    };
  } catch (error) {
    const result = failure(error, signal);
    if (controller.signal.aborted && !signal?.aborted && result.reason !== C44) {
      Object.assign(result, { status: 'timeout', reason: API_PROVIDERS.includes(provider) ? 'api-timeout' : 'cli-timeout' });
    }
    if (API_PROVIDERS.includes(provider) && result.reason === 'unsupported-version-shape') Object.assign(result, { status: 'error', reason: 'invalid-response' });
    if (API_PROVIDERS.includes(provider) && result.reason === 'probe-failed') result.reason = 'api-network-error';
    return { outcome: { ...outcome, ...result, version: accountVersion(ctx.version) }, observations: [] };
  } finally {
    clearTimeout(timer);
    probeSignal.removeEventListener('abort', onAbort);
  }
}

function readRefreshState(path) {
  const state = JSON.parse(readText(path, '{}'));
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid refresh state');
  return state;
}

const refreshStatePath = (dir, provider) => join(dir, 'refresh-state-' + provider + '.json');

function saveHalt(provider, path, at) {
  const haltedAt = new Date(at).toISOString();
  writeState(path, JSON.stringify({ halted: true, haltedAt }) + '\n');
  return { cli: provider, reason: C44, haltedAt };
}

async function notifyHalt(halt, notify) {
  if (!halt) return;
  try { await notify?.(halt); } catch { /* Adapter cannot undo the halt. */ }
}

export async function recordHalt(provider, lockDir, now, notify) {
  const halt = await withCliRefreshLock(provider, { lockDir, deadline: performance.now() + DEFAULT_TIMEOUT }, () => {
    const path = refreshStatePath(lockDir, provider);
    if (readRefreshState(path).halted !== true) return saveHalt(provider, path, now());
  });
  await notifyHalt(halt, notify);
}

export async function refreshProfile(profile, options, storage) {
  const { provider } = profile;
  const { mode, signal, now, force, onHalted } = options;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT;
  const info = { cli: provider, accountRef: profileRef(profile), source: refreshAccountSources[provider],
    ...(provider === 'claude' && profile.registered === true && { registered: true }) };
  const lockOptions = {
    lockDir: storage.lockDir, deadline: performance.now() + timeoutMs, signal,
  };
  try {
    let halt;
    const result = await withCliRefreshLock(provider, lockOptions, async lock => {
      const statePath = refreshStatePath(storage.lockDir, provider);
      const state = readRefreshState(statePath);
      const skip = (status, reason, extra) => ({ ...info, status, reason, ...extra });
      if (state.halted === true) return skip('halted', C44, { haltedAt: Number.isFinite(Date.parse(state.haltedAt)) ? new Date(state.haltedAt).toISOString() : null });
      const at = now();
      const interval = mode === 'auto' ? 15 * 60_000 : 60_000;
      const label = info.accountRef ?? 'default';
      const attempt = Object.hasOwn(state.attempts ?? {}, label) ? state.attempts[label] : null;
      // A successful probe only refreshes the project that persisted its evidence.
      const latest = Math.max(storage.latest(provider, info.accountRef) ?? -Infinity,
        attempt?.failures > 0 && Number.isFinite(attempt.at) ? attempt.at : -Infinity);
      if (mode === 'auto' && storage.liveStatus(provider)) return skip('skipped', 'live-incident');
      if (mode === 'auto' && !force && Number.isFinite(attempt?.backoffUntil) && at < attempt.backoffUntil) {
        return skip('backoff', 'refresh-backoff', { retryAt: attempt.backoffUntil });
      }
      if ((lock.waited || !force) && latest > at - interval) {
        return skip(mode === 'auto' ? 'fresh' : 'cooldown', 'fresh-after-lock');
      }
      const result = await probe(profile, options);
      const { outcome, observations } = result;
      const doneAt = now();
      if (outcome.reason === C44) {
        halt = saveHalt(provider, statePath, doneAt);
      } else if (outcome.status !== 'skipped' && outcome.reason !== 'refresh-cancelled') {
        const failures = outcome.status === 'ok' ? 0 : Math.min(30, (Number.isSafeInteger(attempt?.failures) && attempt.failures > 0 ? attempt.failures : 0) + 1);
        const backoffUntil = failures ? doneAt + Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** (failures - 1)) : null;
        writeState(statePath, JSON.stringify({
          attempts: { ...state.attempts, [label]: { at: doneAt, failures, backoffUntil } },
        }) + '\n');
      }
      const diag = refreshAccountDiagnostic(provider, outcome, new Date(doneAt).toISOString());
      if ((!signal?.aborted || outcome.reason === C44) && (observations.length || diag)) {
        await storage.persist(observations, diag ? [diag] : [], [], outcome.reason === C44 ? undefined : signal);
      }
      return outcome;
    }).finally(() => notifyHalt(halt, onHalted));
    return result;
  } catch (error) {
    const result = failure(error, signal);
    return { ...info, ...result, ...(result.reason === 'probe-failed' && { reason: 'storage-error' }) };
  }
}
