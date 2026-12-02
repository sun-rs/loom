import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CommandError } from '../../cli/sessions.mjs';
import { runtimeDirectory } from '../../cli/project.mjs';
import { readAccountAliases, readProjectAccountsConfig } from '../../cli/policy.mjs';
import { readText, writeState } from '../../daemon/io.mjs';
import { activeAccount } from '../accounts/profiles.mjs';
import { collect, formatView, readSnapshot, refresh as refreshModule } from '../agent-accounts/index.mjs';
import { accountVersion, createAccountStore } from '../agent-accounts/daemon/accounts.mjs';
import { withCliRefreshLock } from '../agent-accounts/daemon/account-refresh/lock.mjs';
import { withFileLock } from '../agent-accounts/lib/accounts/file-lock.mjs';
import { resolveLockDir } from '../accounts/file-lock.mjs';
import { createCodexVault } from '../accounts/codex-vault/index.mjs';
import { resolveCodexHome } from '../accounts/codex-vault/codex-home.mjs';
import { configuredApiKeyProviders, probeAdapters } from './probes.mjs';

const defaults = ['codex', 'claude', 'agy', 'opencode'];
const defaultAccountRefreshInterval = 15 * 60_000;
export const accountSettings = readProjectAccountsConfig;
const accountStorage = (project, options = {}) => ({ ...options, storageDir: runtimeDirectory(project) });
export const readProjectAccounts = (project, options = {}) => readSnapshot(accountStorage(project, options));

function existingDirectory(dir) {
  try {
    const canonical = realpathSync(dir);
    if (statSync(canonical).isDirectory()) return canonical;
  } catch { /* The probe should report the missing login. */ }
}

async function retainHalt(storageDir, lockDir, provider, signal) {
  const prior = JSON.parse(readText(join(storageDir, 'account-auto-refresh-state.json'), '{}'))?.[provider];
  if (prior?.halted !== true) return;
  await withCliRefreshLock(provider, { lockDir, deadline: performance.now() + 50_000, signal }, () => {
    const path = join(lockDir, 'refresh-state-' + provider + '.json');
    if (JSON.parse(readText(path, '{}')).halted !== true) {
      writeState(path, JSON.stringify({ halted: true, haltedAt: prior.haltedAt }) + '\n');
    }
  });
}

export async function codexAccountBinding(env = process.env, options = {}) {
  const configDir = resolveCodexHome({ env });
  const vault = createCodexVault({ env, codexHome: configDir, vaultDir: options.codexVaultDir,
    storage: options.codexVaultStorage, lockDir: options.lockDir });
  const active = (await vault.listAccounts()).find(row => row.active && row.boundCodexHome === configDir);
  return { cli: 'codex', accountRef: active?.id ?? 'default', configDir };
}

export async function refreshProjectAccounts(project, options = {}) {
  const { env = process.env, now = Date.now, signal, mode = 'manual', providers, onHalted } = options;
  const storageDir = runtimeDirectory(project);
  const lockDir = resolveLockDir({ lockDir: options.lockDir, env });
  const settings = accountSettings(project);
  const selection = providers ?? [...(options.autoRefresh?.providers ?? (options.executables ? Object.keys(options.executables) : defaults)),
    ...configuredApiKeyProviders(env)];
  const profiles = [];
  for (const provider of new Set(selection)) {
    const active = activeAccount(settings, provider);
    const rows = settings.profiles.filter(row => row.cli === provider);
    if (provider === 'codex' && !rows.length) {
      const binding = await codexAccountBinding(env, options);
      // A missing dedicated login can still be queried through the installed CLI
      // using the explicitly selected native home.
      const configDir = existingDirectory(binding.configDir) ?? existingDirectory(env.CODEX_HOME);
      profiles.push({ provider, accountRef: binding.accountRef, configDir, expectedHome: configDir });
      continue;
    }
    if (!rows.length) profiles.push({ provider, accountRef: defaults.includes(provider) ? 'default' : undefined,
      ...(provider === 'kimi-open' && { region: env.MOONSHOT_API_REGION }) });
    for (const row of rows) {
      const configDir = provider === 'claude' ? row.configDir : existingDirectory(row.configDir);
      profiles.push({ provider, accountRef: row.accountRef, configDir,
        ...(provider === 'claude' && { registered: true, expectedIdentity: row.expectedIdentity, expectedEmail: row.expectedEmail }),
        ...(provider === 'codex' && { expectedHome: configDir }), active: active ? row.accountRef === active.accountRef : provider === 'claude' ? false : null });
    }
  }
  await Promise.all([...new Set(selection)].map(provider => retainHalt(storageDir, lockDir, provider, signal)));
  const { resolvedExecutables, ...adapters } = probeAdapters(profiles, { ...options, env,
    currentClaudeProfile: ref => accountSettings(project).profiles.find(row => row.cli === 'claude' && row.accountRef === ref),
    allowKeychain: mode === 'manual' && Boolean(providers) });
  const probeOptions = {
    ...adapters,
    ...(options.transport && { transport: options.transport }),
    includeCodexId: options.includeCodexId,
    storageDir, lockDir, now, mode, signal, autoRefresh: true, timeoutMs: options.timeoutMs, onHalted,
  };
  let snapshot;
  if (mode === 'auto' && options.force) {
    // At intervals below the module's default freshness window, advance
    // successful subscriptions while retaining each profile's persisted backoff.
    const groups = Map.groupBy(profiles, row => {
      const state = JSON.parse(readText(join(lockDir, 'refresh-state-' + row.provider + '.json'), '{}'));
      return (state.attempts?.[row.accountRef ?? 'default']?.backoffUntil ?? 0) <= now();
    });
    const batches = await Promise.all([...groups].map(([force, providers]) => refreshModule({ ...probeOptions, force, providers })));
    snapshot = { ...readSnapshot(probeOptions), refreshed_at: new Date(now()).toISOString(),
      outcomes: Object.assign({}, ...batches.map(batch => batch.outcomes)) };
  } else {
    snapshot = await refreshModule({ ...probeOptions, providers: profiles, force: options.force ?? mode === 'manual' });
  }
  return { ...snapshot, resolvedExecutables };
}

export function formatAccountResult(snapshot, options) {
  return { ...formatView(snapshot, options),
    ...(snapshot.resolvedExecutables && { resolvedExecutables: snapshot.resolvedExecutables }),
  };
}

export function projectAccounts(project, { now, options, accountBinding, report, notifications }) {
  const storage = accountStorage(project, { now, ...options.store });
  const store = createAccountStore(storage.storageDir, storage);
  const snapshotLock = operation => withFileLock('snapshot', {
    lockDir: join(storage.storageDir, '.locks'), deadline: performance.now() + 10_000,
  }, operation);
  const pending = new Set();
  const inFlight = new Map();
  const incidents = new Map();
  let nextRefresh;
  let autoRun;
  let mutating = false;
  const aborting = new AbortController();
  function track(promise) {
    const safe = promise.catch(() => report('无法更新项目账号证据')).finally(() => pending.delete(safe));
    pending.add(safe);
    return safe;
  }

  function observe(kind, payload) {
    if (!payload?.length) return;
    return track(collect({ kind, payload }, storage));
  }

  function read(aliases = { ...readAccountAliases(project), ...options.aliases }, viewOptions = {}) {
    return readProjectAccounts(project, { ...storage, aliases, ...viewOptions });
  }

  function refresh(settings) {
    if (mutating) throw new CommandError('not-ready', '账号变更期间暂缓刷新');
    const key = JSON.stringify(settings.providers?.slice().sort() ?? null);
    if (inFlight.has(key)) return inFlight.get(key);
    const work = refreshProjectAccounts(project, { ...options, now, ...settings, signal: aborting.signal,
      onHalted: ({ cli, reason, haltedAt }) => notifications.add({
        id: 'account-auto-refresh-halted:' + cli, type: 'account-auto-refresh-halted', project, cli, reason, haltedAt,
        batch: 'account-evidence', text: cli + ' 额度探针已停止',
      }),
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;
  }

  return {
    collectors: {
      accountBinding,
      observeAccounts: batch => observe('observations', batch),
      observeAccountDiagnostics: batch => batch?.length && track(snapshotLock(() => store.observeDiagnostics(batch))),
      observeAccountIncidents: batch => observe('incident', batch),
    },
    read,
    view: () => formatView(read(), { now, aliases: { ...readAccountAliases(project), ...options.aliases } }),
    refresh: async settings => formatAccountResult(await refresh(settings), { now, aliases: { ...readAccountAliases(project), ...options.aliases } }),
    async mutate(operation) {
      mutating = true;
      try {
        await Promise.allSettled([...inFlight.values()]);
        return await operation();
      } finally {
        mutating = false;
      }
    },
    auto(settings) {
      if (mutating || options.autoRefresh?.enabled === false || settings.autoRefresh?.enabled === false || autoRun) return;
      const at = now();
      const interval = settings.autoRefresh?.intervalMs ?? defaultAccountRefreshInterval;
      nextRefresh ??= at + interval;
      if (at < nextRefresh) return;
      nextRefresh = at + interval;
      autoRun = track(refresh({ mode: 'auto', force: interval < defaultAccountRefreshInterval }));
      void autoRun.then(() => { autoRun = undefined; });
    },
    async flush() {
      await Promise.all([...pending].filter(item => item !== autoRun));
      await snapshotLock(() => {
        store.reconcileQuotaIncidents();
        const warnings = store.pendingWarnings();
        if (!warnings.length) return;
        notifications.add(...warnings.map(event => {
          const reason = { 'account-version-unverified': 'unverified-version',
            'account-version-unsupported': 'unsupported-version-shape' }[event.type];
          const cliVersion = reason && accountVersion(event.text?.split(' · ')[1]);
          return { ...event, project, batch: 'account-evidence', ...(reason && { reason }), ...(cliVersion && { cliVersion }) };
        }));
        store.ackWarnings(warnings.map(event => event.id));
      });
    },
    observeHealth(row, snapshot, health, ref) {
      if (!ref || !snapshot) return;
      const prior = incidents.get(row.addr);
      if (['quota-wait', 'auth-expired'].includes(health?.status)) {
        const next = { cli: row.cli, account_ref: ref, session_id: row.addr, status: health.status,
          observed_at: health.since, resets_at: health.retryAt, limit_id: health.limit_id ?? health.limitId, bucket: health.bucket };
        if (JSON.stringify(next) === JSON.stringify(prior)) return;
        incidents.set(row.addr, next);
        observe('incident', [next]);
      } else if (prior && health?.status !== 'silent-hang') {
        incidents.delete(row.addr);
        observe('incident', [{ ...prior, status: 'recovered', observed_at: now() }]);
      }
    },
    clearHealth: addr => incidents.delete(addr),
    async close() {
      aborting.abort();
      await Promise.allSettled([...pending, ...inFlight.values()]);
    },
  };
}
