import { isAbsolute, join } from 'node:path';
import * as passive from './adapters/accounts/passive.mjs';
import { parseTranscript } from './adapters/accounts/transcript.mjs';
import { formatAccountsText } from './cli/accounts.mjs';
import {
  accountStaleMs, createAccountStore, diagnostic, observation, publicDiagnostic, publicSnapshot,
  readAccounts, readLatestObservedAt, refreshAccountDiagnostic, refreshAccountSources,
} from './daemon/accounts.mjs';
import { withFileLock } from './lib/accounts/file-lock.mjs';
import { buildAccountsView, REQUIRED_CLIS } from './lib/accounts/view.mjs';
import { probe, profileRef, recordHalt, refreshProfile } from './daemon/account-refresh.mjs';

const parsers = Object.freeze({
  'codex-rollout': passive.parseCodexRolloutLine,
  'codex-app-server-push': passive.parseCodexPushNotification,
  'claude-headless': passive.parseClaudeRateLimitEvent,
  'claude-transcript': passive.parseClaudeTranscriptLine,
  'claude-statusline': passive.parseClaudeStatuslinePayload,
  'agy-statusline': passive.parseAgyStatuslinePayload,
});

function clock(value) {
  const get = typeof value === 'function' ? value : () => value ?? Date.now();
  return () => {
    const at = get();
    if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) throw new TypeError('Invalid observation clock');
    return at;
  };
}

function storageFor(options) {
  const { storageDir, aliases, staleMs = accountStaleMs, preferLatestQuota, includeCodexId } = options;
  const lockDir = options.lockDir ?? (storageDir && join(storageDir, '.locks'));
  if (typeof storageDir !== 'string' || !isAbsolute(storageDir) || typeof lockDir !== 'string' || !isAbsolute(lockDir)) {
    throw new TypeError('Absolute storageDir and lockDir are required');
  }
  const now = clock(options.now);
  const viewOptions = { now, aliases, staleMs };
  return {
    lockDir,
    read: () => readAccounts(storageDir, { ...viewOptions, preferLatestQuota, includeCodexId }),
    latest: (cli, accountRef) => readLatestObservedAt(storageDir, cli, { accountRef }),
    liveStatus: cli => readAccounts(storageDir, viewOptions).accounts
      .some(account => account.cli === cli && ['quota-wait', 'auth-expired'].includes(account.status)),
    persist: (observations, diagnostics, incidents = [], signal) => withFileLock('snapshot', {
      lockDir: join(storageDir, '.locks'), deadline: performance.now() + 10_000, signal,
    }, async () => {
      const store = createAccountStore(storageDir, viewOptions);
      store.record(observations, diagnostics, incidents);
    }),
  };
}

function json(value) {
  if (typeof value !== 'string' && !Buffer.isBuffer(value)) return value;
  try { return JSON.parse(value); }
  catch { return null; }
}

function publicOutcome({ accountRef, registered, ...outcome }) {
  return { ...outcome, ...(registered && accountRef && { accountRef }) };
}

function profileFor(value) {
  const profile = typeof value === 'string' ? { provider: value } : value;
  if (!Object.hasOwn(refreshAccountSources, profile?.provider)) throw new TypeError('Unknown account provider');
  if (profile.provider === 'claude' && profile.registered === true && (!profileRef(profile) || profile.accountRef === 'default')) {
    throw new TypeError('Registered Claude slots require a non-default accountRef');
  }
  return profile;
}

function replayAdapters(payload) {
  const reply = (value, code = 0) => ({ code, stdout: typeof value === 'string' ? value : JSON.stringify(value) ?? '', stderr: '' });
  return {
    runner: request => {
      if (request.operation === 'app-server') return payload;
      if (request.args[0] === '--version') return reply(payload.version);
      if (request.args[0] === 'auth') return payload.authReply ?? reply(payload.auth);
      return payload.usageReply ?? reply(payload.usage);
    },
    transport: request => request.operation === 'codex-reset-cards' ? payload.cards : payload.response,
  };
}

export async function collect(input, options = {}) {
  const { kind, payload, context = {} } = input;
  const now = clock(options.now);
  let observations = [];
  let outcome;
  let incidents = [];
  const diagnostics = [];
  const observedAt = context.observedAt ?? (context.isReplay ? undefined : now());
  const ctx = { ...context, observedAt, observeAccountDiagnostics: batch => diagnostics.push(...batch) };
  if (Object.hasOwn(parsers, kind)) {
    observations = parsers[kind](json(payload), { ...ctx, generation: ctx.generation ?? 'collect:' + kind });
  } else if (kind === 'transcript') {
    observations = parseTranscript(input.provider, payload, ctx);
  } else if (kind === 'probe') {
    const profile = profileFor(input.profile ?? input.provider);
    const result = await probe(profile, { ...replayAdapters(payload ?? {}), now });
    observations = result.observations;
    outcome = result.outcome;
    const item = refreshAccountDiagnostic(profile.provider, outcome, new Date(now()).toISOString());
    if (item) diagnostics.push(item);
  } else if (kind === 'observations') {
    if (!Array.isArray(payload)) throw new TypeError('Observation payload must be an array');
    observations = payload;
  } else if (kind === 'incident') {
    incidents = Array.isArray(payload) ? payload : [payload];
  } else {
    throw new TypeError('Unknown account evidence kind');
  }
  if (options.storageDir !== undefined) {
    const storage = storageFor(options);
    if (outcome?.reason === 'billed-usage-detected') {
      await recordHalt(outcome.cli, storage.lockDir, now, options.onHalted);
    }
    if (observations.length || diagnostics.length || incidents.length) {
      await storage.persist(observations, diagnostics, incidents, outcome?.reason === 'billed-usage-detected' ? undefined : options.signal);
    }
  }
  return {
    observations: observations.map(row => observation(row)).filter(Boolean).map(publicSnapshot),
    diagnostics: diagnostics.map(diagnostic).filter(Boolean).map(publicDiagnostic),
    ...(outcome && { outcome: publicOutcome(outcome) }),
  };
}

export function readSnapshot(options = {}) {
  return storageFor(options).read();
}

export function formatView(snapshot, options = {}) {
  const viewOptions = { ...options, now: clock(options.now) };
  if (options.format === 'text') return formatAccountsText(snapshot, viewOptions);
  if (options.format !== undefined && options.format !== 'json') throw new TypeError('Unknown account view format');
  return buildAccountsView(snapshot, viewOptions);
}

export async function refresh(options = {}) {
  const mode = options.mode ?? 'manual';
  if (!['manual', 'auto'].includes(mode)) throw new TypeError('Invalid refresh mode');
  const profiles = (options.providers ?? REQUIRED_CLIS).map(profileFor);
  const groups = Map.groupBy(profiles, profile => profile.provider);
  const storage = storageFor(options);
  const now = clock(options.now);
  const enabled = mode === 'manual' || options.autoRefresh === true;
  const entries = await Promise.all([...groups].map(async ([cli, profiles]) => {
    const outcomes = [];
    const seen = new Set();
    for (const profile of profiles) {
      if (seen.has(profile.accountRef)) continue;
      seen.add(profile.accountRef);
      const outcome = enabled
        ? await refreshProfile(profile, { ...options, mode, now }, storage)
        : { cli, status: 'disabled', reason: 'auto-refresh-disabled', accountRef: profile.accountRef,
          registered: cli === 'claude' && profile.registered === true };
      outcomes.push(outcome);
    }
    return outcomes;
  }));
  const outcomes = {};
  for (const group of entries) {
    group.forEach((outcome, index) => {
      const key = outcome.registered && outcome.accountRef ? outcome.cli + ':' + outcome.accountRef :
        index ? outcome.cli + ':' + (index + 1) : outcome.cli;
      outcomes[key] = publicOutcome(outcome);
    });
  }
  return { ...storage.read(), refreshed_at: new Date(now()).toISOString(), outcomes };
}
