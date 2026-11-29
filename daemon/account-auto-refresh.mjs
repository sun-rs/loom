import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { readText, writeState } from './io.mjs';

export const DEFAULT_PROVIDERS = Object.freeze(['codex', 'claude', 'agy', 'opencode']);
export const DEFAULT_STALE_THRESHOLD_MS = 15 * 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 60_000;
export const DEFAULT_BACKOFF_BASE_MS = 15 * 60_000;
export const DEFAULT_BACKOFF_MAX_MS = 4 * 60 * 60_000;
export const LIVE_INCIDENT_STATUSES = Object.freeze(['quota-wait', 'auth-expired']);

const liveStatuses = new Set(LIVE_INCIDENT_STATUSES);

function toEpoch(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function defaultSetTimer(callback, delay) {
  const handle = setTimeout(callback, delay);
  handle?.unref?.();
  return handle;
}

function isActiveLiveStatus(entry, at) {
  if (!entry || !liveStatuses.has(entry.status)) return false;
  if (entry.status === 'auth-expired') return true;
  const resetsAt = toEpoch(entry.resetsAt ?? entry.resets_at);
  return resetsAt == null || at < resetsAt;
}

export function mergeAccountStatus(current, incoming, at = Date.now()) {
  if (!incoming) return current ?? null;
  const currentTime = toEpoch(current?.observedAt ?? current?.observed_at);
  const incomingTime = toEpoch(incoming.observedAt ?? incoming.observed_at);

  if (isActiveLiveStatus(current, at)) {
    if (incoming.status === 'recovered' && (currentTime == null || incomingTime == null || incomingTime >= currentTime)) {
      return { ...incoming };
    }
    if (incoming.status === 'auth-expired' && current.status !== 'auth-expired') {
      return { ...incoming };
    }
    return { ...current };
  }

  if (current && currentTime != null && incomingTime != null && incomingTime < currentTime) {
    return { ...current };
  }
  return { ...incoming };
}

function extractSnapshotInfo(snapshot, cli, at) {
  if (!snapshot || typeof snapshot !== 'object') return { latestObservedAt: null, liveStatus: null };
  let latestObservedAt = null;
  const recordTime = value => {
    const epoch = toEpoch(value);
    if (epoch != null && (latestObservedAt == null || epoch > latestObservedAt)) latestObservedAt = epoch;
  };

  if (Array.isArray(snapshot.snapshots)) {
    for (const row of snapshot.snapshots) {
      if (row?.cli !== cli) continue;
      recordTime(row.observed_at ?? row.observedAt);
    }
  }

  let liveStatus = null;
  if (Array.isArray(snapshot.accounts)) {
    for (const account of snapshot.accounts) {
      if (account?.cli !== cli) continue;
      if (Array.isArray(account.balances)) recordTime(account.observedAt);
      if (account.status === 'auth-expired') liveStatus = 'auth-expired';
      else if (account.status === 'quota-wait' && liveStatus !== 'auth-expired') liveStatus = 'quota-wait';
      for (const window of account.windows ?? []) {
        if (window?.status === 'quota-wait' && liveStatus !== 'auth-expired') {
          const resetsAt = toEpoch(window.resetsAt ?? window.resets_at);
          if (resetsAt == null || at < resetsAt) liveStatus = 'quota-wait';
        }
        if (!window?.status) recordTime(window?.observedAt ?? window?.observed_at);
      }
    }
  }

  return { latestObservedAt, liveStatus };
}

function resultObservedAt(result, cli) {
  let latest = toEpoch(result?.observedAt ?? result?.refreshed_at);
  for (const row of result?.observations ?? []) {
    if (row?.cli && row.cli !== cli) continue;
    const epoch = toEpoch(row?.observed_at ?? row?.observedAt);
    if (epoch != null && (latest == null || epoch > latest)) latest = epoch;
  }
  return latest;
}

export function createAccountAutoRefresh({
  providers = DEFAULT_PROVIDERS,
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  backoffBaseMs = DEFAULT_BACKOFF_BASE_MS,
  backoffMaxMs = DEFAULT_BACKOFF_MAX_MS,
  now = Date.now,
  setTimer = defaultSetTimer,
  clearTimer = clearTimeout,
  readSnapshot,
  refreshProvider,
  onObservations,
  onError = () => {},
  autoStart = false,
  statePath,
  onHalted = () => {},
} = {}) {
  const configuredProviders = [...new Set(providers)].filter(Boolean);
  const threshold = Number.isFinite(staleThresholdMs) && staleThresholdMs > 0 ? staleThresholdMs : DEFAULT_STALE_THRESHOLD_MS;
  const pollMs = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 0;
  const backoffBase = Number.isFinite(backoffBaseMs) && backoffBaseMs > 0 ? backoffBaseMs : DEFAULT_BACKOFF_BASE_MS;
  const backoffMax = Number.isFinite(backoffMaxMs) && backoffMaxMs >= backoffBase ? backoffMaxMs : Math.max(backoffBase, DEFAULT_BACKOFF_MAX_MS);

  const states = new Map();
  function loadPersisted() {
    if (!statePath) return;
    try {
      const saved = JSON.parse(readText(statePath, '{}'));
      for (const [cli, value] of Object.entries(saved)) if (value?.halted === true) states.set(cli, { halted: true, reason: value.reason, haltedAt: value.haltedAt, notifiedSuper: value.notifiedSuper === true });
    } catch {}
  }
  function persist() {
    if (!statePath) return;
    const saved = Object.fromEntries([...states].filter(([, state]) => state.halted).map(([cli, state]) => [cli, { halted: true, reason: state.reason, haltedAt: state.haltedAt, notifiedSuper: state.notifiedSuper === true }]));
    try { mkdirSync(dirname(statePath), { recursive: true }); writeState(statePath, JSON.stringify(saved) + '\n'); } catch {}
  }
  loadPersisted();
  const inFlight = new Map();
  let timer;
  let running = false;
  let closed = false;

  function stateFor(cli) {
    let entry = states.get(cli);
    if (!entry) {
      entry = {
        lastObservedAt: null,
        lastRefreshAt: null,
        consecutiveFailures: 0,
        backoffMs: 0,
        backoffUntil: null,
        lastFailureAt: null,
        lastError: null,
        liveIncident: null,
        halted: false,
        reason: null,
        haltedAt: null,
        notifiedSuper: false,
      };
      states.set(cli, entry);
    }
    return entry;
  }

  function snapshotInfo(cli, at) {
    try {
      return extractSnapshotInfo(readSnapshot?.(), cli, at);
    } catch {
      return { latestObservedAt: null, liveStatus: null };
    }
  }

  function effectiveObservedAt(cli, at) {
    const state = stateFor(cli);
    const { latestObservedAt } = snapshotInfo(cli, at);
    if (state.lastObservedAt == null) return latestObservedAt;
    if (latestObservedAt == null) return state.lastObservedAt;
    return Math.max(state.lastObservedAt, latestObservedAt);
  }

  function activeLiveStatus(cli, at) {
    const state = stateFor(cli);
    const memoryActive = isActiveLiveStatus(state.liveIncident, at) ? state.liveIncident.status : null;
    if (!memoryActive && state.liveIncident) state.liveIncident = null;
    const { liveStatus } = snapshotInfo(cli, at);
    if (memoryActive === 'auth-expired' || liveStatus === 'auth-expired') return 'auth-expired';
    return memoryActive ?? liveStatus ?? null;
  }

  function observePassive(cli, { observedAt, status, resetsAt } = {}) {
    if (!cli) return;
    const state = stateFor(cli);
    const epoch = toEpoch(observedAt ?? now());
    if (epoch != null && (state.lastObservedAt == null || epoch > state.lastObservedAt)) {
      state.lastObservedAt = epoch;
    }
    if (liveStatuses.has(status)) {
      observeLiveIncident(cli, { status, observedAt: epoch ?? now(), resetsAt });
    }
  }

  function observeLiveIncident(cli, { status, observedAt, resetsAt, accountRef } = {}) {
    if (!cli || !liveStatuses.has(status)) return;
    const state = stateFor(cli);
    const at = now();
    const incoming = {
      status,
      observedAt: toEpoch(observedAt) ?? at,
      resetsAt: toEpoch(resetsAt),
      ...(accountRef && { accountRef }),
    };
    state.liveIncident = mergeAccountStatus(state.liveIncident, incoming, at);
  }

  function clearLiveIncident(cli, { observedAt } = {}) {
    if (!cli) return;
    const state = stateFor(cli);
    if (!state.liveIncident) return;
    const at = now();
    const merged = mergeAccountStatus(
      state.liveIncident,
      { status: 'recovered', observedAt: toEpoch(observedAt) ?? at },
      at,
    );
    if (merged?.status === 'recovered') state.liveIncident = null;
  }

  function needsRefresh(cli, at = now()) {
    const latest = effectiveObservedAt(cli, at);
    return latest == null || at - latest >= threshold;
  }

  function recordFailure(state, at, reason) {
    state.consecutiveFailures += 1;
    const delay = Math.min(backoffMax, backoffBase * (2 ** (state.consecutiveFailures - 1)));
    state.backoffMs = delay;
    state.backoffUntil = at + delay;
    state.lastFailureAt = at;
    state.lastRefreshAt = at;
    state.lastError = reason ?? 'error';
  }

  function refreshCli(cli, { force = false, reason = 'auto' } = {}) {
    if (closed) return Promise.resolve({ cli, status: 'closed' });
    const existing = inFlight.get(cli);
    if (existing) return existing.promise;

    const state = stateFor(cli);
    const at = now();
    if (state.halted) return Promise.resolve({ cli, status: 'halted', reason: state.reason, haltedAt: state.haltedAt });
    if (!force && state.backoffUntil != null && at < state.backoffUntil) {
      return Promise.resolve({
        cli,
        status: 'backoff',
        retryAt: state.backoffUntil,
        consecutiveFailures: state.consecutiveFailures,
      });
    }
    if (!force && !needsRefresh(cli, at)) {
      return Promise.resolve({
        cli,
        status: 'fresh',
        lastObservedAt: effectiveObservedAt(cli, at),
      });
    }
    if (typeof refreshProvider !== 'function') {
      return Promise.resolve({ cli, status: 'error', reason: 'no-refresher' });
    }

    const controller = new AbortController();
    const promise = (async () => {
      try {
        const result = await refreshProvider(cli, { signal: controller.signal, force, reason });
        if (closed || controller.signal.aborted) {
          return { cli, status: 'aborted' };
        }
        const doneAt = now();
        const providerOutcome = Object.values(result?.outcomes ?? {}).find(outcome =>
          outcome?.cli === cli && outcome.reason === 'billed-usage-detected') ?? result?.outcomes?.[cli] ?? result;
        const status = providerOutcome?.status ?? (result?.ok === false ? 'error' : 'ok');
        const preservedStatus = activeLiveStatus(cli, doneAt);
        if (providerOutcome?.reason === 'billed-usage-detected') {
          state.halted = true;
          state.reason = 'billed-usage-detected';
          state.haltedAt = new Date(doneAt).toISOString();
          if (!state.notifiedSuper) {
            state.notifiedSuper = true;
            persist();
            onHalted(cli, { cli, reason: state.reason, haltedAt: state.haltedAt });
          } else persist();
        }

        if (status === 'ok' && !state.halted) {
          state.consecutiveFailures = 0;
          state.backoffMs = 0;
          state.backoffUntil = null;
          state.lastError = null;
          state.lastRefreshAt = doneAt;
          const observed = resultObservedAt(result, cli) ?? doneAt;
          if (state.lastObservedAt == null || observed > state.lastObservedAt) {
            state.lastObservedAt = observed;
          }
        } else if (status !== 'cooldown') {
          recordFailure(state, doneAt, providerOutcome?.reason ?? status);
        } else {
          const observed = resultObservedAt(result, cli);
          if (observed != null && (state.lastObservedAt == null || observed > state.lastObservedAt)) {
            state.lastObservedAt = observed;
          }
        }

        if (onObservations) {
          await onObservations(cli, {
            ...result,
            cli,
            status,
            ...(preservedStatus && { preservedStatus }),
          });
        }

        return {
          cli,
          status,
          ...(providerOutcome?.reason && { reason: providerOutcome.reason }),
          ...(providerOutcome?.version !== undefined && { version: providerOutcome.version }),
          ...(providerOutcome?.versionStatus && { versionStatus: providerOutcome.versionStatus }),
          ...(preservedStatus && { preservedStatus }),
          ...(result?.refreshed_at && { refreshed_at: result.refreshed_at }),
          ...(result?.resolvedExecutables && { resolvedExecutables: result.resolvedExecutables }),
          ...(result?.outcomes && { rawOutcomes: result.outcomes }),
        };
      } catch (error) {
        if (closed || controller.signal.aborted) {
          return { cli, status: 'aborted' };
        }
        const doneAt = now();
        recordFailure(state, doneAt, error?.message ?? 'error');
        onError(error, cli);
        return { cli, status: 'error', reason: error?.message ?? 'error' };
      } finally {
        if (inFlight.get(cli)?.controller === controller) {
          inFlight.delete(cli);
        }
      }
    })();

    inFlight.set(cli, { promise, controller });
    return promise;
  }

  async function check({ providers: targetProviders, force = false, reason = 'auto' } = {}) {
    const targets = targetProviders?.length ? [...new Set(targetProviders)] : configuredProviders;
    const entries = await Promise.all(targets.map(async cli => [cli, await refreshCli(cli, { force, reason })]));
    const outcomes = Object.fromEntries(entries);
    const refreshed = entries.filter(([, out]) => out.status === 'ok').map(([cli]) => cli);
    const skipped = entries.filter(([, out]) => out.status === 'fresh' || out.status === 'backoff').map(([cli]) => cli);
    return { outcomes, refreshed, skipped };
  }

  function scheduleNext() {
    if (closed || !running || !(pollMs > 0) || timer !== undefined) return;
    timer = setTimer(() => {
      timer = undefined;
      if (closed || !running) return;
      void check({ reason: 'periodic' })
        .catch(error => onError(error))
        .finally(() => scheduleNext());
    }, pollMs);
  }

  function start() {
    if (closed || running || !(pollMs > 0)) return;
    running = true;
    scheduleNext();
  }

  function stop() {
    running = false;
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  }

  async function close() {
    closed = true;
    stop();
    const pending = [];
    for (const { controller, promise } of inFlight.values()) {
      controller.abort();
      pending.push(promise);
    }
    await Promise.allSettled(pending);
  }

  function getCliState(cli, at = now()) {
    const state = stateFor(cli);
    const lastObservedAt = effectiveObservedAt(cli, at);
    const staleAt = lastObservedAt != null ? lastObservedAt + threshold : null;
    const nextEligibleAt = state.backoffUntil != null
      ? (staleAt != null ? Math.max(state.backoffUntil, staleAt) : state.backoffUntil)
      : staleAt;
    return Object.freeze({
      cli,
      lastObservedAt,
      lastRefreshAt: state.lastRefreshAt,
      nextEligibleAt,
      consecutiveFailures: state.consecutiveFailures,
      backoffMs: state.backoffMs,
      backoffUntil: state.backoffUntil,
      inFlight: inFlight.has(cli),
      lastError: state.lastError,
      liveStatus: activeLiveStatus(cli, at),
    });
  }

  function snapshot() {
    const at = now();
    const allClis = [...new Set([...configuredProviders, ...states.keys()])];
    const providersMap = Object.freeze(Object.fromEntries(allClis.map(cli => [cli, getCliState(cli, at)])));
    return Object.freeze({
      at,
      running,
      closed,
      providers: providersMap,
    });
  }

  function getState(cli) {
    if (cli === undefined) return snapshot();
    return getCliState(cli, now());
  }

  if (autoStart) start();

  return {
    check,
    ensureFresh: (options = {}) => check({ ...options, force: false, reason: options.reason ?? 'query' }),
    refresh: (options = {}) => check({ ...options, force: options.force !== false, reason: options.reason ?? 'manual' }),
    observePassive,
    observeLiveIncident,
    clearLiveIncident,
    needsRefresh,
    getState,
    snapshot,
    start,
    stop,
    close,
  };
}
