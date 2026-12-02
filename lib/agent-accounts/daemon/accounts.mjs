import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readText, writeState } from './io.mjs';
import { accountVersion } from '../adapters/accounts/versions.mjs';
import { normalizeResetCards, redactText, REQUIRED_CLIS } from '../lib/accounts/view.mjs';
import { apiKeyFailureStatus, apiKeyRegion, apiKeySources, kimiCodePlan, maskedApiKey, normalizeApiKeyBalances } from '../lib/accounts/api-key.mjs';
export { accountVersion } from '../adapters/accounts/versions.mjs';

export const accountsPath = project => join(project, 'accounts.json');
export const accountStaleMs = 7_200_000;
const passive = new Set(['codex-rollout', 'codex-app-server-push', 'claude-headless',
  'claude-transcript', 'claude-statusline', 'agy-statusline']);
export const refreshAccountSources = Object.freeze({
  codex: 'codex-app-server', claude: 'claude-cli', agy: 'agy-cli', opencode: 'opencode-api',
  ...apiKeySources,
});
const sources = new Set([...passive, ...Object.values(refreshAccountSources), 'codex-wham-direct']);
const identityFields = ['account_ref', 'session_id', 'generation'];
const metadataFields = ['masked_account', 'active', 'reset_credits', 'reset_cards', 'credits_balance', 'token_status', 'expires_at', 'balances', 'available', 'region'];
const hash = value => createHash('sha256').update(value).digest('hex');
const key = (...parts) => JSON.stringify(parts);
const time = value => typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
const iso = value => Number.isFinite(time(value)) && Math.abs(time(value)) <= 8.64e15 ? new Date(time(value)).toISOString() : null;

export const redactAccountText = redactText;
const field = value => typeof value === 'string' && value.trim() ? redactAccountText(value).trim().slice(0, 200) : null;
const masked = value => typeof value === 'string' && /^[^\s@]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(value.trim()) ?
  redactAccountText(value.trim()) : null;
const internalId = value => typeof value === 'string' && value && value.length <= 512 ?
  (/^[a-z\d_.:-]+$/i.test(value) ? value : hash(value)) : null;
const claudeSlotFailure = row => row.cli === 'claude' && row.accountRef && row.accountRef !== 'default' &&
  ['account-mismatch', 'invalid-account-directory', 'not-signed-in', 'usage-unavailable', 'unsupported-version-shape',
    'cli-timeout', 'cli-output-limit', 'cli-process-failed', 'cli-not-found', 'invalid-cli-executable', 'probe-failed'].includes(row.reason);
const namedClaudeRef = (cli, canonicalId) => cli === 'claude' && canonicalId.startsWith('ref:') &&
  canonicalId !== 'ref:default' && !/^ref:[a-f\d]{64}$/i.test(canonicalId) ? canonicalId.slice(4) : null;

function accountViewIdentity(cli, canonicalId, includeCodexId) {
  const accountRef = namedClaudeRef(cli, canonicalId);
  if (accountRef) return { accountRef };
  if (includeCodexId && cli === 'codex' && canonicalId.startsWith('ref:') && canonicalId !== 'ref:default') {
    return { id: canonicalId.slice(4) };
  }
  return {};
}

export function refreshAccountDiagnostic(cli, outcome, observedAt) {
  const unverified = outcome.status === 'ok' && outcome.versionStatus === 'unverified';
  const apiFailure = Object.hasOwn(apiKeySources, cli) && outcome.status && apiKeyFailureStatus(outcome.reason) === outcome.status;
  if (!Object.hasOwn(refreshAccountSources, cli) || !unverified && !apiFailure && !claudeSlotFailure(outcome) && (!['unsupported', 'error'].includes(outcome.status) ||
      !['unsupported-version-shape', 'usage-unavailable', 'billed-usage-detected', 'account-mismatch', 'access-token-expired'].includes(outcome.reason))) return;
  return {
    cli, status: unverified ? 'unverified' : outcome.status, reason: unverified ? 'unverified-version' : outcome.reason, cliVersion: accountVersion(outcome.version),
    source: outcome.source === 'codex-wham-direct' ? outcome.source : refreshAccountSources[cli], observedAt, accountRef: outcome.accountRef ?? outcome.account_ref,
    generation: 'refresh:' + cli,
  };
}
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const sequence = row => integer(row.sequence ?? row.seq ?? row.source_seq);
const identity = row => row.account_ref ?? row.session_id ?? row.generation;
const metadataEvidence = row => ({ source: row.source, observedAt: row.observed_at });
const diagnosticKey = row => key(row.cli, row.accountRef ?? row.sessionId ?? row.generation, row.source);
const incidentKey = row => key(row.cli, row.account_ref, row.session_id, row.status, row.limit_id, row.bucket);
const isStale = (row, now, staleMs) => now - time(row.observed_at) > staleMs || time(row.resets_at) <= now;

function buildCanonicalResolver(rows) {
  const byCli = new Map();
  const ensure = cli => {
    let info = byCli.get(cli);
    if (!info) {
      info = { refs: new Set(), emailToRefs: new Map(), emails: new Set(), activeByKey: new Map() };
      byCli.set(cli, info);
    }
    return info;
  };
  for (const row of rows) {
    if (!row?.cli) continue;
    const info = ensure(row.cli);
    const email = typeof row.masked_account === 'string' && row.masked_account.trim()
      ? row.masked_account.trim().toLowerCase() : null;
    if (row.account_ref) {
      const k = 'ref:' + row.account_ref;
      info.refs.add(k);
      if (email) {
        if (!info.emailToRefs.has(email)) info.emailToRefs.set(email, new Set());
        info.emailToRefs.get(email).add(k);
      }
    } else if (email) {
      info.emails.add(email);
    }
  }
  const identifiedFor = cli => {
    const info = byCli.get(cli);
    if (!info) return new Set();
    const keys = new Set(info.refs);
    for (const email of info.emails) {
      const matchingRefs = info.emailToRefs.get(email);
      if (!matchingRefs || matchingRefs.size !== 1) keys.add('email:' + email);
    }
    return keys;
  };
  const preliminaryKey = row => {
    const info = byCli.get(row.cli);
    if (row.account_ref) return 'ref:' + row.account_ref;
    if (row.cli === 'claude' && [...(info?.refs ?? [])].some(ref => namedClaudeRef(row.cli, ref))) return 'ref:default';
    const email = typeof row.masked_account === 'string' && row.masked_account.trim()
      ? row.masked_account.trim().toLowerCase() : null;
    if (email) {
      const matchingRefs = info?.emailToRefs.get(email);
      if (matchingRefs?.size === 1) return matchingRefs.values().next().value;
      return 'email:' + email;
    }
    return null;
  };
  for (const row of rows) {
    if (!row?.cli || typeof row.active !== 'boolean') continue;
    const k = preliminaryKey(row);
    if (!k) continue;
    const info = ensure(row.cli);
    const prev = info.activeByKey.get(k);
    if (!prev || isNewer(row, prev)) info.activeByKey.set(k, row);
  }
  const activeKeysFor = cli => {
    const info = byCli.get(cli);
    if (!info) return [];
    return [...info.activeByKey.entries()].filter(([, r]) => r.active === true).map(([k]) => k);
  };
  return row => {
    const direct = preliminaryKey(row);
    if (direct) return direct;
    const identified = identifiedFor(row.cli);
    if (identified.size === 1) return identified.values().next().value;
    if (identified.size > 1) {
      const active = activeKeysFor(row.cli);
      if (active.length === 1) return active[0];
    }
    return 'default';
  };
}

function canonicalWindowKey(row, resolveCanonical) {
  return key(row.cli, resolveCanonical(row), row.limit_id, row.bucket);
}

function canonicalAccountKey(row, resolveCanonical) {
  return key(row.cli, resolveCanonical(row));
}

function resolvePolicyAlias(cli, canonicalId, accountMasked, aliases, singleAccountForCli) {
  if (!aliases || typeof aliases !== 'object') return null;
  const candidates = [];
  if (canonicalId?.startsWith('ref:')) {
    const ref = canonicalId.slice(4);
    candidates.push(`${cli}:${ref}`, ref);
  }
  if (accountMasked) {
    candidates.push(`${cli}:${accountMasked}`, `${cli}:${accountMasked.toLowerCase()}`, accountMasked, accountMasked.toLowerCase());
  }
  if (singleAccountForCli) candidates.push(cli);
  for (const candidate of candidates) {
    if (Object.hasOwn(aliases, candidate) && typeof aliases[candidate] === 'string' && aliases[candidate].trim()) {
      return redactAccountText(aliases[candidate]).trim();
    }
  }
  return null;
}

function compactState(state, at, staleMs) {
  const allRows = [...state.snapshots, ...state.refresh_fallbacks, ...state.metadata, ...state.incidents];
  const resolveCanonical = buildCanonicalResolver(allRows);
  const groupDetails = new Map();
  for (const row of [...state.snapshots, ...state.metadata]) {
    const id = canonicalAccountKey(row, resolveCanonical);
    let info = groupDetails.get(id);
    if (!info) {
      info = { account_ref: null, masked_account: null, maskedRow: null, plan: null, planRow: null };
      groupDetails.set(id, info);
    }
    const ck = resolveCanonical(row);
    if (ck.startsWith('ref:')) info.account_ref = ck.slice(4);
    if (row.masked_account != null && isNewer(row, info.maskedRow)) {
      info.masked_account = row.masked_account;
      info.maskedRow = row;
    }
    if (row.plan != null && isNewer(row, info.planRow)) {
      info.plan = row.plan;
      info.planRow = row;
    }
  }
  const enrichRow = row => {
    const info = groupDetails.get(canonicalAccountKey(row, resolveCanonical));
    if (!info) return row;
    const next = { ...row };
    if (!next.account_ref && info.account_ref) next.account_ref = info.account_ref;
    if (next.masked_account == null && info.masked_account != null) next.masked_account = info.masked_account;
    if (next.plan == null && info.plan != null) next.plan = info.plan;
    return next;
  };
  const windows = new Map();
  const fallbacks = new Map();
  for (const raw of state.snapshots) {
    const row = enrichRow(raw);
    const id = canonicalWindowKey(row, resolveCanonical);
    const prev = windows.get(id);
    const replace = primaryWindow(row, prev, at, staleMs);
    const selected = replace ? row : prev;
    const unselected = replace ? prev : row;
    if (unselected?.used_percent != null && passive.has(selected.source) && !passive.has(unselected.source) &&
        sameResetCycle(selected, unselected) && !isStale(unselected, at, staleMs) && isNewer(unselected, fallbacks.get(id))) {
      fallbacks.set(id, unselected);
    }
    if (replace) windows.set(id, row);
  }
  for (const raw of state.refresh_fallbacks) {
    const row = enrichRow(raw);
    const id = canonicalWindowKey(row, resolveCanonical);
    if (isNewer(row, fallbacks.get(id))) fallbacks.set(id, row);
  }
  const values = new Map();
  for (const raw of state.metadata) {
    const row = enrichRow(raw);
    const id = key(canonicalAccountKey(row, resolveCanonical), row.name);
    if (isNewer(row, values.get(id))) values.set(id, row);
  }
  return {
    ...state,
    snapshots: [...windows.values()],
    refresh_fallbacks: [...fallbacks.values()],
    metadata: [...values.values()],
  };
}

export function observation(row, secret) {
  const cli = row?.cli;
  const apiKeyProvider = Object.hasOwn(apiKeySources, cli);
  if (!iso(row?.observed_at) || (apiKeyProvider ? row.source !== apiKeySources[cli] :
    !REQUIRED_CLIS.includes(cli) || !sources.has(row.source))) return;
  const ids = Object.fromEntries(identityFields.flatMap(name => {
    const value = internalId(row[name]);
    return value ? [[name, value]] : [];
  }));
  if (!identity(ids) && secret && typeof row.masked_account === 'string' && row.masked_account.includes('@') &&
      !row.masked_account.includes('***')) {
    ids.account_ref = createHmac('sha256', secret).update(row.masked_account.trim().toLowerCase()).digest('hex');
  }
  const resetsAt = iso(row.resets_at);
  return {
    cli, ...ids, masked_account: apiKeyProvider ? maskedApiKey(row.masked_account) : masked(row.masked_account),
    plan: cli === 'kimi-code' ? kimiCodePlan(row.plan) : field(row.plan),
    limit_id: field(row.limit_id), bucket: field(row.bucket),
    scope: ['account', 'model', 'pool'].includes(row.scope) ? row.scope : null,
    model: field(row.model), used_percent: percent(row.used_percent), window_minutes: integer(row.window_minutes) || null,
    resets_at: resetsAt === '1970-01-01T00:00:00.000Z' ? null : resetsAt,
    source: row.source, observed_at: iso(row.observed_at),
    ...(row.version_status === 'unverified' && { version_status: row.version_status, cli_version: accountVersion(row.cli_version) }),
    active: typeof row.active === 'boolean' ? row.active : null,
    reset_credits: row.cli === 'codex' ? integer(row.reset_credits) : null, expires_at: iso(row.expires_at),
    ...(row.source === 'codex-wham-direct' && row.reset_cards && { reset_cards: normalizeResetCards(row.reset_cards) }),
    ...(row.source === 'codex-wham-direct' && row.credits_balance && {
      credits_balance: {
        balance: Number.isFinite(row.credits_balance.balance) ? row.credits_balance.balance : null,
        hasCredits: row.credits_balance.hasCredits === true, unlimited: row.credits_balance.unlimited === true,
        overageLimitReached: row.credits_balance.overageLimitReached === true,
      },
    }),
    ...(row.source === 'codex-wham-direct' && row.token_status === 'valid' && { token_status: 'valid' }),
    ...(apiKeyProvider && {
      balances: normalizeApiKeyBalances(cli, row.balances),
      available: typeof row.available === 'boolean' ? row.available : null,
      region: apiKeyRegion(row.region),
    }),
    ...(sequence(row) != null && { sequence: sequence(row) }),
    ...((row.replayed === true || row.isReplay === true) && { replayed: true }),
  };
}

export function diagnostic(row) {
  const cli = row?.cli;
  const apiKeyProvider = Object.hasOwn(apiKeySources, cli);
  if (!iso(row?.observedAt) || (apiKeyProvider ? row.source !== apiKeySources[cli] :
    !REQUIRED_CLIS.includes(cli) || !sources.has(row.source))) return;
  const unverified = row.status === 'unverified' && row.reason === 'unverified-version';
  const rejected = ['unsupported', 'error'].includes(row.status) && (row.reason === 'unsupported-version-shape' ||
    ['usage-unavailable', 'billed-usage-detected', 'account-mismatch', 'access-token-expired'].includes(row.reason) &&
    (row.source === refreshAccountSources[row.cli] || row.source === 'codex-wham-direct'));
  const apiFailure = apiKeyProvider && row.status && apiKeyFailureStatus(row.reason) === row.status;
  if (!unverified && !rejected && !apiFailure && !claudeSlotFailure(row)) return;
  const ids = Object.fromEntries(['accountRef', 'sessionId', 'generation'].flatMap(name => {
    const value = internalId(row[name]);
    return value ? [[name, value]] : [];
  }));
  if (!Object.keys(ids).length) return;
  return { cli: row.cli, status: row.status, reason: row.reason, cliVersion: accountVersion(row.cliVersion),
    source: row.source, observedAt: iso(row.observedAt), ...ids };
}

function incident(row) {
  const accountRef = internalId(row?.account_ref);
  if (!accountRef || !REQUIRED_CLIS.includes(row.cli) || !['quota-wait', 'auth-expired', 'recovered'].includes(row.status) ||
      !iso(row.observed_at)) return;
  return { cli: row.cli, account_ref: accountRef, status: row.status,
    session_id: internalId(row.session_id), observed_at: iso(row.observed_at), resets_at: iso(row.resets_at),
    limit_id: field(row.limit_id), bucket: field(row.bucket), ...(iso(row.cleared_at) && { cleared_at: iso(row.cleared_at) }) };
}

function metadata(row) {
  const normalized = observation(row);
  if (!normalized || !metadataFields.includes(row.name) || normalized[row.name] == null) return;
  return { cli: normalized.cli, ...Object.fromEntries(identityFields.filter(name => normalized[name])
    .map(name => [name, normalized[name]])), plan: normalized.plan, source: normalized.source,
  observed_at: normalized.observed_at, name: row.name, [row.name]: normalized[row.name] };
}

const empty = () => ({
  version: 1, snapshots: [], refresh_fallbacks: [], pending_warnings: [], diagnostics: [], incidents: [], metadata: [], warned: [],
});

function load(project) {
  const state = JSON.parse(readText(accountsPath(project), 'null'));
  if (state === null) return empty();
  if (state.version !== 1 || !Array.isArray(state.snapshots) || !Array.isArray(state.pending_warnings) ||
      ['refresh_fallbacks', 'diagnostics', 'incidents', 'metadata', 'warned'].some(name => state[name] !== undefined && !Array.isArray(state[name]))) {
    throw new Error('Invalid accounts snapshot store');
  }
  return { ...empty(),
    identity_key: /^[a-f0-9]{64}$/.test(state.identity_key) ? state.identity_key : undefined,
    pending_warnings: (state.pending_warnings ?? []).map(row => ({
      id: field(row?.id), type: field(row?.type), cli: field(row?.cli), at: Number.isFinite(row?.at) ? row.at : null, text: field(row?.text),
    })).filter(row => row.id),
    warned: (state.warned ?? []).map(field).filter(Boolean),
    snapshots: state.snapshots.map(row => observation(row)).filter(Boolean),
    refresh_fallbacks: (state.refresh_fallbacks ?? []).map(row => observation(row)).filter(Boolean),
    diagnostics: (state.diagnostics ?? []).map(diagnostic).filter(Boolean),
    incidents: (state.incidents ?? []).map(incident).filter(Boolean),
    metadata: (state.metadata ?? []).map(metadata).filter(Boolean) };
}

function isNewer(row, previous) {
  return !previous || row.observed_at > previous.observed_at ||
    row.observed_at === previous.observed_at && row.source === previous.source &&
      (row.sequence ?? -1) > (previous.sequence ?? -1);
}

const sameResetCycle = (a, b) => !a.resets_at || !b.resets_at || a.resets_at === b.resets_at;

function primaryWindow(row, previous, at, staleMs) {
  if (!previous) return true;
  if (row.resets_at && previous.resets_at && row.resets_at < previous.resets_at) return false;
  if (row.used_percent === null && previous.used_percent !== null) return false;
  if (sameResetCycle(row, previous) && row.used_percent !== null && previous.used_percent !== null && !isStale(row, at, staleMs)) {
    const incomingPassive = passive.has(row.source);
    const existingPassive = passive.has(previous.source);
    if (incomingPassive !== existingPassive && !isStale(previous, at, staleMs)) return incomingPassive;
  }
  return isNewer(row, previous);
}

function displayWindow(row, at, staleMs, quota, auth) {
  const model = row.model ?? null;
  const duration = row.window_minutes === 300 ? '5h' : row.window_minutes === 10080 ? '周' :
    row.window_minutes ? row.window_minutes + 'm' : null;
  return {
    id: [row.limit_id, row.bucket].filter(Boolean).map(encodeURIComponent).join('/'),
    label: [model, duration].filter(Boolean).join(' ') || row.bucket || row.limit_id || '额度',
    kind: model || ['model', 'pool'].includes(row.scope) ? 'model' :
      duration === '5h' ? '5h' : duration === '周' ? 'weekly' : 'model',
    model, usedPercent: quota || auth ? null : row.used_percent,
    windowMinutes: quota ? null : row.window_minutes,
    resetsAt: quota ? quota.resets_at : row.resets_at,
    source: quota ? 'runtime-error' : row.source,
    observedAt: quota ? quota.observed_at : row.observed_at,
    stale: quota ? false : isStale(row, at, staleMs),
    ...(quota && { status: quota.status }),
    ...(!quota && row.version_status === 'unverified' && { versionStatus: 'unverified', cliVersion: row.cli_version }),
  };
}

export const publicDiagnostic = ({ accountRef, sessionId, generation, ...row }) => row;
export const publicSnapshot = ({ account_ref, session_id, generation, sequence, replayed, ...row }) => ({
  ...row, remaining_percent: row.used_percent == null ? null : Math.round((100 - row.used_percent) * 100) / 100,
});
const activeIncident = (row, at) => row.status !== 'recovered' && !row.cleared_at &&
  !(row.status === 'quota-wait' && time(row.resets_at) <= at);
const matchesQuota = (row, quota) => (!quota.limit_id || quota.limit_id === row.limit_id) && (!quota.bucket || quota.bucket === row.bucket);

function effectiveSnapshots(state, at, staleMs, resolveCanonical, preferLatestQuota = false) {
  const fallbacks = new Map(state.refresh_fallbacks.map(row => [canonicalWindowKey(row, resolveCanonical), row]));
  return state.snapshots.map(row => {
    const backup = fallbacks.get(canonicalWindowKey(row, resolveCanonical));
    const replace = isStale(row, at, staleMs) || preferLatestQuota && backup?.observed_at > row.observed_at;
    return backup && replace && !isStale(backup, at, staleMs) &&
      sameResetCycle(backup, row) ? backup : row;
  });
}

function recoverQuotaIncidents(state, at, staleMs, resolveCanonical) {
  if (!state.incidents.some(row => row.status === 'quota-wait' && activeIncident(row, at))) return state;
  resolveCanonical ??= buildCanonicalResolver([...state.snapshots, ...state.refresh_fallbacks, ...state.metadata, ...state.incidents]);
  const latest = effectiveSnapshots(state, at, staleMs, resolveCanonical, true);
  const samples = Map.groupBy(latest, row => canonicalAccountKey(row, resolveCanonical));
  const recovered = new Map();
  const incidents = state.incidents.map(row => {
    if (row.status !== 'quota-wait' || !activeIncident(row, at)) return row;
    const windows = (samples.get(canonicalAccountKey(row, resolveCanonical)) ?? []).filter(sample => matchesQuota(sample, row));
    // A scoped incident needs that window. An account-wide incident needs newer evidence for every known window.
    if (!windows.length || windows.some(sample => !Number.isFinite(sample.used_percent) ||
        isStale(sample, at, staleMs) || sample.observed_at <= row.observed_at)) return row;
    for (const sample of windows) recovered.set(canonicalWindowKey(sample, resolveCanonical), sample);
    return { ...row, cleared_at: windows.reduce((latest, sample) => sample.observed_at > latest ? sample.observed_at : latest, '') };
  });
  if (!recovered.size) return state;
  return { ...state, incidents,
    snapshots: state.snapshots.map(row => recovered.get(canonicalWindowKey(row, resolveCanonical)) ?? row),
    refresh_fallbacks: state.refresh_fallbacks.filter(row => !recovered.has(canonicalWindowKey(row, resolveCanonical))) };
}

function projectView(rawState, at, staleMs, { aliases, preferLatestQuota, includeCodexId }) {
  const compacted = compactState(rawState, at, staleMs);
  const resolveCanonical = buildCanonicalResolver([...compacted.snapshots, ...compacted.refresh_fallbacks, ...compacted.metadata, ...compacted.incidents]);
  const state = recoverQuotaIncidents(compacted, at, staleMs, resolveCanonical);
  const { metadata, incidents, diagnostics } = state;
  const snapshots = effectiveSnapshots(state, at, staleMs, resolveCanonical, preferLatestQuota);
  const groups = Map.groupBy([...snapshots, ...metadata], row => canonicalAccountKey(row, resolveCanonical));
  const live = Map.groupBy(incidents.filter(row => activeIncident(row, at)), row => canonicalAccountKey(row, resolveCanonical));
  const resolveDiagKey = row => key(row.cli, resolveCanonical({ cli: row.cli, account_ref: row.accountRef }));
  const rejected = Map.groupBy(diagnostics, resolveDiagKey);
  const slotFailure = (id, observedAt) => (rejected.get(id) ?? [])
    .some(item => claudeSlotFailure(item) && item.observedAt >= observedAt);
  const cliCounts = new Map();
  for (const rows of groups.values()) {
    const cli = rows[0].cli;
    cliCounts.set(cli, (cliCounts.get(cli) ?? 0) + 1);
  }
  for (const [id, rows] of live) {
    if (groups.has(id)) continue;
    const cli = rows[0].cli;
    cliCounts.set(cli, (cliCounts.get(cli) ?? 0) + 1);
  }
  const accounts = [];
  for (const [id, evidence] of groups) {
    const { cli } = evidence[0];
    const canonicalId = resolveCanonical(evidence[0]);
    const latestPlan = evidence.filter(row => row.plan != null)
      .reduce((prior, row) => isNewer(row, prior) ? row : prior, undefined);
    const account = { cli, ...accountViewIdentity(cli, canonicalId, includeCodexId), plan: latestPlan?.plan ?? null,
      accountMasked: null, active: null, resetCredits: null, expiresAt: null, windows: [] };
    for (const [name, fieldName] of [['masked_account', 'accountMasked'], ['active', 'active'],
      ['reset_credits', 'resetCredits'], ['expires_at', 'expiresAt']]) {
      const known = evidence.filter(row => row[name] != null && (!row.name || row.name === name));
      const latest = known.reduce((prior, row) => isNewer(row, prior) ? row : prior, undefined);
      if (latest) {
        account[fieldName] = latest[name];
        if (name === 'reset_credits' || name === 'expires_at') account[fieldName + 'Evidence'] = metadataEvidence(latest);
      }
    }
    const latestCards = evidence.filter(row => row.reset_cards && (!row.name || row.name === 'reset_cards'))
      .reduce((prior, row) => isNewer(row, prior) ? row : prior, undefined);
    if (latestCards && (latestCards.observed_at >= (account.resetCreditsEvidence?.observedAt ?? '') ||
        latestCards.reset_cards.availableCount === account.resetCredits)) {
      account.resetCards = latestCards.reset_cards;
      account.resetCreditsEvidence = metadataEvidence(latestCards);
    }
    const credits = evidence.find(row => row.name === 'credits_balance');
    if (credits) account.creditsBalance = credits.credits_balance;
    const token = evidence.find(row => row.name === 'token_status');
    if (token) account.tokenStatus = token.token_status;
    if (Object.hasOwn(apiKeySources, cli)) {
      const newest = name => evidence.find(row => row.name === name);
      const balance = newest('balances');
      account.balances = balance?.balances.map(row => ({ ...row, ...metadataEvidence(balance) })) ?? [];
      account.available = newest('available')?.available ?? null;
      account.region = newest('region')?.region ?? null;
      const sampled = balance ?? evidence.reduce((prior, row) => isNewer(row, prior) ? row : prior, undefined);
      Object.assign(account, metadataEvidence(sampled));
    }
    const alias = resolvePolicyAlias(cli, canonicalId, account.accountMasked, aliases, cliCounts.get(cli) === 1);
    if (alias) account.alias = alias;
    const active = live.get(id) ?? [];
    const auth = active.find(row => row.status === 'auth-expired');
    if (auth) account.status = auth.status;
    const windows = Map.groupBy(evidence.filter(row => !row.name), row => key(row.limit_id, row.bucket));
    const quotas = active.filter(row => row.status === 'quota-wait').sort((a, b) =>
      Number(Boolean(b.limit_id || b.bucket)) - Number(Boolean(a.limit_id || a.bucket)) ||
      Number(Boolean(b.resets_at)) - Number(Boolean(a.resets_at)) || b.observed_at.localeCompare(a.observed_at));
    if (quotas.length && !auth) account.status = 'quota-wait';
    account.windows = [...windows.values()].map(rows => {
      const row = rows.reduce((previous, item) => primaryWindow(item, previous, at, staleMs) ? item : previous, undefined);
      const window = displayWindow(row, at, staleMs, quotas.find(quota => matchesQuota(row, quota)), auth);
      return slotFailure(id, row.observed_at) ? { ...window, stale: true } : window;
    });
    for (const quota of quotas) {
      if (![...windows.values()].some(rows => matchesQuota(rows[0], quota))) {
        account.windows.push(displayWindow(quota, at, staleMs, quota, auth));
      }
    }
    const rejections = (rejected.get(id) ?? []).filter(item =>
      !evidence.some(row => row.source === item.source && row.observed_at > item.observedAt));
    if (rejections.length) account.diagnostics = rejections.map(publicDiagnostic);
    accounts.push(account);
  }
  for (const [id, rows] of live) {
    if (groups.has(id)) continue;
    const cli = rows[0].cli;
    const canonicalId = resolveCanonical(rows[0]);
    const alias = resolvePolicyAlias(cli, canonicalId, null, aliases, cliCounts.get(cli) === 1);
    const status = rows.some(row => row.status === 'auth-expired') ? 'auth-expired' : 'quota-wait';
    accounts.push({ cli, ...accountViewIdentity(cli, canonicalId, includeCodexId), plan: null, accountMasked: null,
      ...(alias && { alias }), active: null, resetCredits: null,
      expiresAt: null, status, windows: rows.filter(row => row.status === 'quota-wait')
        .map(row => displayWindow(row, at, staleMs, row)),
      ...(rejected.has(id) && { diagnostics: rejected.get(id).map(publicDiagnostic) }) });
  }
  for (const [id, rows] of rejected) {
    if (groups.has(id) || live.has(id) || !rows.some(claudeSlotFailure)) continue;
    accounts.push({ cli: 'claude', accountRef: rows[0].accountRef, windows: [], diagnostics: rows.map(publicDiagnostic) });
  }
  const unmatched = [...rejected].filter(([id]) => !groups.has(id) && !live.has(id)).flatMap(([, rows]) => rows.filter(row => !claudeSlotFailure(row)));
  return { version: 1, snapshots: snapshots.map(row => ({
    ...publicSnapshot(row), stale: isStale(row, at, staleMs) ||
      slotFailure(canonicalAccountKey(row, resolveCanonical), row.observed_at), age_ms: Math.max(0, at - time(row.observed_at)),
  })), accounts, diagnostics: unmatched.map(publicDiagnostic) };
}

const clockFunction = now => typeof now === 'function' ? now : () => now ?? Date.now();

export function readAccounts(project, { now = () => Date.now(), staleMs = accountStaleMs, ...viewOptions } = {}) {
  const clock = clockFunction(now);
  try { return projectView(load(project), clock(), staleMs, viewOptions); }
  catch { return { ...projectView(empty(), clock(), staleMs, viewOptions), snapshotUnavailable: true }; }
}

export function readLatestObservedAt(project, cli, profile = null) {
  try {
    const state = load(project);
    let latest = null;
    const evidence = Object.hasOwn(apiKeySources, cli) ?
      [...state.snapshots, ...state.metadata.filter(row => row.name === 'balances')] : state.snapshots;
    for (const row of evidence) {
      if (row.cli !== cli) continue;
      if (profile?.accountRef && row.account_ref !== profile.accountRef) continue;
      const ms = time(row.observed_at);
      if (Number.isFinite(ms) && (latest == null || ms > latest)) latest = ms;
    }
    return latest;
  } catch {
    return null;
  }
}

export function createAccountStore(project, { now = () => Date.now(), staleMs = accountStaleMs, secret, aliases } = {}) {
  now = clockFunction(now);
  const path = accountsPath(project);
  // A validation failure must not replace the last file with an empty store.
  let pendingState;
  function current() { return pendingState ?? load(project); }
  function save(next) {
    if (pendingState) {
      pendingState = next;
      return;
    }
    commit(next);
  }
  function commit(next) {
    mkdirSync(project, { recursive: true, mode: 0o700 });
    writeState(path, JSON.stringify(next) + '\n');
  }
  function identitySecret() {
    if (secret) return secret;
    const before = current();
    if (typeof before.identity_key === 'string' && /^[a-f0-9]{64}$/.test(before.identity_key)) {
      return Buffer.from(before.identity_key, 'hex');
    }
    const generated = randomBytes(32);
    save({ ...before, identity_key: generated.toString('hex') });
    return generated;
  }
  function observe(rows, options = {}) {
    const input = rows.map(row => {
      const rawEmail = typeof row?.masked_account === 'string' && row.masked_account.includes('@') &&
        !row.masked_account.includes('***');
      return observation(row, !identity(row ?? {}) && rawEmail ? identitySecret() : secret);
    }).filter(Boolean);
    if (!input.length) return;
    const at = now();
    const before = compactState(current(), at, staleMs);
    const resolveCanonical = buildCanonicalResolver([
      ...before.snapshots, ...before.refresh_fallbacks, ...before.metadata, ...before.incidents, ...input,
    ]);
    const windows = new Map(before.snapshots.map(row => [canonicalWindowKey(row, resolveCanonical), row]));
    const fallbacks = new Map(before.refresh_fallbacks.map(row => [canonicalWindowKey(row, resolveCanonical), row]));
    const values = new Map(before.metadata.map(row => [key(canonicalAccountKey(row, resolveCanonical), row.name), row]));
    const diagnostics = new Map(before.diagnostics.map(row => [diagnosticKey(row), row]));
    const warned = new Set(before.warned);
    const pending = [...before.pending_warnings];
    const warningPercent = options.warningPercent ?? 85;
    let changed = before.snapshots.length !== current().snapshots.length || before.metadata.length !== current().metadata.length;
    for (const inputRow of input) {
      const row = { ...inputRow };
      const canonicalId = resolveCanonical(row);
      const acctKey = key(row.cli, canonicalId);
      if (!row.account_ref && canonicalId.startsWith('ref:')) row.account_ref = canonicalId.slice(4);
      if (row.source === refreshAccountSources[row.cli] || row.source === 'codex-wham-direct') {
        for (const ref of new Set([row.account_ref, row.generation, 'refresh:' + row.cli])) {
          if (!ref) continue;
          const id = key(row.cli, ref, row.source);
          const previous = diagnostics.get(id);
          if ((['usage-unavailable', 'account-mismatch', 'access-token-expired'].includes(previous?.reason) ||
              previous && claudeSlotFailure(previous) ||
              Object.hasOwn(apiKeySources, row.cli) && apiKeyFailureStatus(previous?.reason)) &&
              row.observed_at >= previous.observedAt) {
            diagnostics.delete(id);
            changed = true;
          }
        }
      }
      const peerRows = [...windows.values(), ...values.values()].filter(previous =>
        canonicalAccountKey(previous, resolveCanonical) === acctKey);
      if (row.plan == null) {
        const latestPlan = peerRows.filter(previous => previous.plan != null)
          .reduce((prior, item) => isNewer(item, prior) ? item : prior, undefined);
        if (latestPlan) row.plan = latestPlan.plan;
      }
      if (row.masked_account == null) {
        const latestMasked = peerRows.filter(previous => previous.masked_account != null)
          .reduce((prior, item) => isNewer(item, prior) ? item : prior, undefined);
        if (latestMasked) row.masked_account = latestMasked.masked_account;
      }
      for (const name of metadataFields) {
        if (row[name] == null) continue;
        const item = metadata({ ...row, name });
        const id = key(acctKey, name);
        if (isNewer(row, values.get(id))) { values.set(id, item); changed = true; }
      }
      if (!row.bucket && !row.limit_id) continue;
      const id = canonicalWindowKey(row, resolveCanonical);
      const previous = windows.get(id);
      const replace = primaryWindow(row, previous, at, staleMs);
      const selected = replace ? row : previous;
      const unselected = replace ? previous : row;
      if (unselected?.used_percent != null && passive.has(selected.source) && !passive.has(unselected.source) &&
          sameResetCycle(selected, unselected) && !isStale(unselected, at, staleMs) && isNewer(unselected, fallbacks.get(id))) {
        fallbacks.set(id, unselected);
        changed = true;
      }
      if (!replace) continue;
      changed = true;
      windows.set(id, row);
      const fallback = fallbacks.get(id);
      if (fallback && (!passive.has(row.source) || !sameResetCycle(row, fallback) || isStale(fallback, at, staleMs))) {
        fallbacks.delete(id);
      }
      if (row.replayed || row.used_percent === null || row.used_percent < warningPercent ||
          !row.resets_at || isStale(row, at, staleMs)) continue;
      const boundError = before.incidents.some(item => canonicalAccountKey(item, resolveCanonical) === acctKey && activeIncident(item, at) &&
        (item.status === 'auth-expired' || matchesQuota(row, item)));
      if (boundError) continue;
      const ref = row.account_ref ?? (identity(row) ? hash(identity(row)) : 'anon');
      const warningId = ['account-quota-warning', row.cli, ref, row.limit_id, row.bucket, row.resets_at].join(':');
      if (warned.has(warningId) || pending.some(event => event.id === warningId)) continue;
      warned.add(warningId);
      pending.push({ id: warningId, type: 'account-quota-warning', cli: row.cli, at,
        text: [row.cli, row.masked_account, row.plan, row.model ?? row.bucket, row.used_percent + '%', '重置 ' + row.resets_at]
          .filter(Boolean).join(' · ') });
    }
    if (changed) {
      const compacted = compactState({
        ...before,
        snapshots: [...windows.values()],
        refresh_fallbacks: [...fallbacks.values()],
        metadata: [...values.values()],
        diagnostics: [...diagnostics.values()],
        pending_warnings: pending,
        warned: [...warned],
      }, at, staleMs);
      save(recoverQuotaIncidents(compacted, at, staleMs, resolveCanonical));
    }
  }

  const store = {
    record(observations, diagnostics, incidents) {
      const prior = load(project);
      pendingState = prior;
      try {
        observe(observations);
        store.observeDiagnostics(diagnostics);
        store.observeIncidents(incidents);
        if (prior !== pendingState) commit(pendingState);
      } finally {
        pendingState = undefined;
      }
    },
    observe, identitySecret,
    observeDiagnostics(rows) {
      const input = rows.map(diagnostic).filter(Boolean);
      if (!input.length) return;
      const before = current();
      const diagnostics = new Map(before.diagnostics.map(row => [diagnosticKey(row), row]));
      const pending = [...before.pending_warnings];
      const warned = new Set(before.warned);
      let changed = false;
      for (const row of input) {
        const id = diagnosticKey(row);
        if (diagnostics.get(id)?.observedAt >= row.observedAt) continue;
        changed = true;
        diagnostics.set(id, row);
        if (row.reason !== 'unverified-version' && row.reason !== 'unsupported-version-shape') continue;
        const unverified = row.status === 'unverified';
        const type = unverified ? 'account-version-unverified' : 'account-version-unsupported';
        const eventId = type + ':' + hash(key(unverified ? row.cli : id, row.cliVersion));
        if (warned.has(eventId) || pending.some(event => event.id === eventId)) continue;
        warned.add(eventId);
        pending.push({ id: eventId, type, at: now(),
          cli: row.cli, cliVersion: row.cliVersion, reason: row.reason,
          text: [row.cli, row.cliVersion, unverified ? 'unverified version' : '结构不匹配，无法解析'].filter(Boolean).join(' · ') });
      }
      if (changed) save({ ...before, diagnostics: [...diagnostics.values()], pending_warnings: pending, warned: [...warned] });
    },
    observeIncidents(rows) {
      const input = rows.map(incident).filter(Boolean);
      if (!input.length) return;
      const before = current();
      const incidents = new Map(before.incidents.map(row => [incidentKey(row), row]));
      let changed = false;
      for (const row of input) {
        const match = incidentKey(row);
        const prior = incidents.get(match);
        const recoveryKey = incidentKey({ ...row, status: 'recovered', limit_id: null, bucket: null });
        if (row.status === 'recovered') {
          if (incidents.get(recoveryKey)?.observed_at >= row.observed_at) continue;
          incidents.set(recoveryKey, row);
          changed = true;
          for (const [id, other] of incidents) {
            if (other.cli === row.cli && other.account_ref === row.account_ref && other.session_id === row.session_id &&
                other.status !== 'recovered' && !other.cleared_at && other.observed_at < row.observed_at) {
              incidents.set(id, { ...other, cleared_at: row.observed_at });
            }
          }
          continue;
        }
        if (row.cleared_at ? !prior || prior.cleared_at || row.cleared_at <= prior.observed_at :
          incidents.get(recoveryKey)?.observed_at > row.observed_at ||
          prior && (row.observed_at < prior.observed_at || row.observed_at <= (prior.cleared_at ?? '') ||
            row.observed_at === prior.observed_at && (!row.resets_at || prior.resets_at === row.resets_at))) continue;
        incidents.set(match, row.cleared_at ? { ...prior, cleared_at: row.cleared_at } : row);
        changed = true;
      }
      if (changed) save({ ...before, incidents: [...incidents.values()] });
    },
    read: () => readAccounts(project, { now, staleMs, aliases }),
    reconcileQuotaIncidents() {
      const state = current();
      const at = now();
      if (!state.incidents.some(row => row.status === 'quota-wait' && activeIncident(row, at))) return;
      const compacted = compactState(state, at, staleMs);
      const recovered = recoverQuotaIncidents(compacted, at, staleMs);
      if (recovered !== compacted) save(recovered);
    },
    pendingWarnings: () => current().pending_warnings.map(event => ({ ...event })),
    ackWarnings(ids) {
      const before = current();
      const pending = before.pending_warnings.filter(event => !ids.includes(event.id));
      if (pending.length !== before.pending_warnings.length) save({ ...before, pending_warnings: pending,
        warned: [...new Set([...before.warned, ...ids])] });
    },
  };
  return store;
}
