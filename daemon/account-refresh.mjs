import { createHmac, randomBytes } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { resolveCliExecutable, resolveClaudeExecutable, resolveNativeExecutable } from './executables.mjs';
import { readLastObserved, withCliRefreshLock, writeLastObserved } from './account-refresh/lock.mjs';
import { configuredApiKeyProviders, readApiKeyUsage } from './account-refresh/api-key.mjs';
import { RefreshFailure } from './account-refresh/process.mjs';
import { readProvider, refreshCodexDirectUsage } from './account-refresh/providers.mjs';
import { verifiedAccountVersion } from '../adapters/accounts/versions.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { FileVaultStorage } from '../lib/accounts/codex-vault/storage.mjs';
import { claudeNetworkEnvKeys } from '../adapters/claude/launch.mjs';
import { apiKeySources } from '../lib/accounts/api-key.mjs';
import { agyLoginEnvironment, configuredAgyAccount } from './worker-environment.mjs';

const sources = {
  codex: 'codex-app-server', claude: 'claude-cli', agy: 'agy-cli', opencode: 'opencode-api',
};
const configKeys = {
  codex: ['CODEX_HOME'],
  claude: ['CLAUDE_CONFIG_DIR'],
  agy: [],
  opencode: [],
};
const baseEnvKeys = [
  'HOME', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
];
baseEnvKeys.push(...claudeNetworkEnvKeys);
const projectKeys = new WeakMap();
const defaultRefreshTimeoutMs = 50_000;
const safeRef = value => typeof value === 'string' && /^[a-z\d][a-z\d_.:-]{0,127}$/i.test(value);
const absolute = value => typeof value === 'string' && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
const emailParts = value => typeof value === 'string' &&
  /^([a-z\d])[a-z\d._+%*-]*@([a-z\d-]+(?:\.[a-z\d-]+)+)$/i.exec(value.trim());

function loginDirectory(path) {
  if (!absolute(path)) return null;
  try {
    const resolved = realpathSync(path);
    if (statSync(resolved).isDirectory()) return resolved;
  } catch { /* An unavailable directory cannot safely select a login. */ }
  return null;
}

function selectAgyAccount(accounts, project) {
  const invalid = { cli: 'agy', invalid: true };
  const profiles = accounts?.filter(row => row?.cli === 'agy');
  try {
    const profile = profiles ? profiles.length === 1 && profiles[0] : project && configuredAgyAccount(project);
    if (!profile || !safeRef(profile.accountRef) || !loginDirectory(profile.configDir)) return invalid;
    return { cli: 'agy', accountRef: profile.accountRef, configDir: agyLoginEnvironment(profile.configDir).ANTIGRAVITY_APP_DATA_DIR,
      active: typeof profile.active === 'boolean' ? profile.active : null };
  } catch {
    return invalid;
  }
}

function selectAccounts(clis, accounts, project) {
  if (accounts == null) return clis.map(cli => cli === 'agy' ? selectAgyAccount(accounts, project) : { cli });
  const profileRows = accounts.filter(row => row?.cli !== 'agy' && clis.includes(row?.cli)).map(row => ({
    cli: row.cli, accountRef: safeRef(row.accountRef) ? row.accountRef : null,
    configDir: loginDirectory(row.configDir), active: typeof row.active === 'boolean' ? row.active : null,
  }));
  const byRef = Map.groupBy(profileRows, row => JSON.stringify([row.cli, row.accountRef]));
  const byDir = Map.groupBy(profileRows, row => JSON.stringify([row.cli, row.configDir]));
  const selected = [...byRef.values()].map(rows => {
    const row = rows[0];
    const otherBindings = byDir.get(JSON.stringify([row.cli, row.configDir]));
    const valid = row.accountRef && row.configDir &&
      rows.every(other => other.configDir === row.configDir && other.active === row.active) &&
      otherBindings.every(other => other.accountRef === row.accountRef);
    return { ...row, invalid: !valid };
  });
  if (clis.includes('agy')) selected.push(selectAgyAccount(accounts, project));
  return selected;
}

function commandEnv(cli, env, profile) {
  // Only paths and basic process settings are inherited. The provider performs
  // its own authentication inside the selected login directory.
  const keys = [...baseEnvKeys, ...configKeys[cli]];
  const childEnv = Object.fromEntries(keys.filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
  if (cli === 'agy') return { ...childEnv, ...agyLoginEnvironment(profile.configDir) };
  for (const key of configKeys[cli]) {
    if (profile.configDir) childEnv[key] = profile.configDir;
    else if (childEnv[key] != null && !absolute(childEnv[key])) {
      throw new RefreshFailure('error', 'invalid-account-directory');
    }
  }
  if (cli === 'claude') {
    // Claude uses USER for its Keychain account and the storage directory for
    // its credential namespace. An explicit profile must use its own namespace.
    if (typeof env.USER === 'string') childEnv.USER = env.USER;
    const storageDir = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    if (!profile.configDir && typeof storageDir === 'string') {
      // Claude treats an empty override as selecting its default namespace.
      if (storageDir && !absolute(storageDir)) {
        throw new RefreshFailure('error', 'invalid-account-directory');
      }
      childEnv.CLAUDE_SECURESTORAGE_CONFIG_DIR = storageDir;
    }
    childEnv.DISABLE_AUTOUPDATER = '1';
    childEnv.LC_ALL = 'C';
  }
  if (cli === 'opencode' && profile.configDir) {
    childEnv.XDG_CONFIG_HOME = join(profile.configDir, 'config');
    childEnv.XDG_DATA_HOME = join(profile.configDir, 'data');
    childEnv.XDG_CACHE_HOME = join(profile.configDir, 'cache');
    childEnv.XDG_STATE_HOME = join(profile.configDir, 'state');
  }
  return childEnv;
}

function makeObservations(data, profile, observedAt, secret, unverified) {
  const { cli } = profile;
  const match = emailParts(data.email);
  const maskedAccount = match ? match[1] + '***@' + match[2] : null;
  const identity = data.identity ? cli + ':' + data.identity :
    match && !data.email.includes('*') ? data.email.trim().toLowerCase() : null;
  const accountRef = profile.accountRef ?? (identity && createHmac('sha256', secret).update(identity).digest('hex'));
  const evidence = {
    cli, source: sources[cli], observed_at: observedAt,
    ...(cli === 'agy' && profile.configDir && {
      storage_ref: createHmac('sha256', secret).update('agy:' + profile.configDir).digest('hex'),
    }),
    ...(unverified && { cli_version: unverified.version, version_status: 'unverified' }),
    ...(accountRef && { account_ref: accountRef }),
    ...(!profile.accountRef && { generation: 'refresh:' + cli }),
    masked_account: maskedAccount, plan: data.plan ?? null,
    active: profile.configDir ? profile.active : data.active ?? null,
    reset_credits: data.resetCredits ?? null, expires_at: data.expiresAt ?? null,
  };
  // An account read can establish metadata even when no quota windows exist.
  const windows = data.windows.length || ![evidence.masked_account, evidence.active, evidence.expires_at,
    evidence.reset_credits].some(value => value != null) ? data.windows : [{}];
  return windows.map(window => {
    const used = Number.isFinite(window.used_percent) ? window.used_percent : null;
    const remaining = used == null ? null : Math.round((100 - used) * 100) / 100;
    return {
      ...evidence, limit_id: null, bucket: null, scope: null, model: null,
      used_percent: null, remaining_percent: remaining, window_minutes: null, resets_at: null, ...window,
    };
  });
}

function resolveRefreshExecutable(cli, executables, env) {
  try {
    const binary = executables && Object.hasOwn(executables, cli) ?
      cli === 'claude' ? resolveClaudeExecutable(executables[cli], { env }) : resolveNativeExecutable(executables[cli]) :
      resolveCliExecutable(cli, { env });
    return { binary };
  } catch (error) {
    return { status: error.code === 'protected-executable' || error.code === 'ccp-required' ? 'rejected' :
      error.code === 'ENOENT' ? 'not-found' : 'invalid-cli-executable' };
  }
}

function toEpochMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function executableResolutionFailure(resolution) {
  if (resolution?.status === 'rejected') {
    return new RefreshFailure('error', 'invalid-cli-executable', '已拒绝受保护或非原生目录的 CLI 路径（禁止通过 CCP 或非原生软链刷新）');
  }
  if (resolution?.status === 'not-found') {
    return new RefreshFailure('error', 'cli-not-found', '未找到可用的原生 CLI 可执行文件，请检查安装路径或配置绝对路径');
  }
  return new RefreshFailure('error', 'invalid-cli-executable', 'CLI 可执行文件路径无效或不可执行（必须为原生绝对路径）');
}

export async function refreshAccounts({
  project, executables, env = process.env, timeoutMs = defaultRefreshTimeoutMs, now = Date.now, providers, accounts,
  lastAttempts = new Map(), minRefreshIntervalMs = 60_000, secret, signal,
  lockDir, lockStaleMs, lockPollMs, readLatestObservedAt, force = false,
  fetchImpl, resolveApiKey, codexDirectUsage, previousCodexSnapshot,
} = {}) {
  const startedAt = Number(now());
  const refreshed_at = new Date(startedAt).toISOString();
  const interval = Number.isFinite(minRefreshIntervalMs) && minRefreshIntervalMs > 0 ? minRefreshIntervalMs : 60_000;
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2_147_483_647) : defaultRefreshTimeoutMs;
  const requested = [...new Set(providers ?? [...Object.keys(executables ?? sources), ...configuredApiKeyProviders(env)])];
  const clis = requested.filter(cli => Object.hasOwn(sources, cli));
  const selected = [
    ...selectAccounts(clis, accounts, project),
    ...requested.filter(cli => Object.hasOwn(apiKeySources, cli)).map(cli => ({ cli })),
  ];
  const manualCodexHome = codexDirectUsage === true && clis.includes('codex')
    ? env.LOOM_CODEX_HOME || env.CODEX_HOME || resolveCodexHome({ env }) : null;
  const manualCodexDir = manualCodexHome && loginDirectory(manualCodexHome);
  const selectedClis = new Set(selected.map(profile => profile.cli).filter(cli => Object.hasOwn(sources, cli)));
  const resolutions = new Map([...selectedClis].map(cli => [cli, resolveRefreshExecutable(cli, executables, env)]));
  const resolvedExecutables = Object.fromEntries(Object.keys(sources).map(cli => {
    const result = resolutions.get(cli);
    return [cli, result?.binary ?? result?.status ?? 'not-selected'];
  }));
  if (!secret) {
    if (!projectKeys.has(lastAttempts)) projectKeys.set(lastAttempts, randomBytes(32));
    secret = projectKeys.get(lastAttempts);
  }

  const billedFailures = new Map();
  const results = await Promise.all(selected.map(async profile => {
    const { cli, accountRef } = profile;
    const apiKeyProvider = Object.hasOwn(apiKeySources, cli);
    const info = { cli, ...(accountRef && { accountRef }) };
    if (cli === 'agy' && profile.invalid) {
      return { outcome: { ...info, status: 'error', reason: 'invalid-account-directory',
        message: '请为 agy 配置唯一且可访问的绝对账号目录（accounts.profiles.configDir）' }, observations: [] };
    }
    // C33 D2=A: Never run B-class refresh on inactive/archived Codex accounts
    // to avoid burning single-use rotating refresh_tokens.
    if (cli === 'codex' && (profile.active === false ||
        (manualCodexHome && accounts != null && profile.configDir !== manualCodexDir))) {
      return {
        outcome: {
          ...info,
          status: 'skipped',
          reason: 'inactive-codex-archived',
          message: '非活跃 Codex 存档账号跳过 B 类刷新，防止消耗单次 refresh_token',
        },
        observations: [],
      };
    }
    const resolution = resolutions.get(cli);
    const binary = resolution?.binary ?? null;
    const attemptKey = JSON.stringify([cli, accountRef ?? null]);
    const last = lastAttempts.get(attemptKey);
    if (!force && last != null && startedAt - last < interval) {
      return {
        outcome: { ...info, status: 'cooldown', reason: 'min-refresh-interval', message: '距离上次刷新时间过短，跳过本次刷新', executable: binary },
        observations: [],
      };
    }
    lastAttempts.set(attemptKey, startedAt);
    const ctx = { cli, configDir: profile.configDir, startedAt, deadline: performance.now() + timeout, version: null, signal };
    try {
      if (profile.invalid) throw new RefreshFailure('error', 'invalid-account-directory', '账号配置目录无效或不可访问');
      // C34 #5 + C37 ② + C33 D2=A: Read-only direct usage for active dedicated Loom CODEX_HOME only.
      // Never touches ~/.codex/auth.json, never refreshes inactive archives, never calls /oauth/token or /consume.
      const candidateCodexHome = cli === 'codex'
        ? (manualCodexHome || profile.configDir || env.CODEX_HOME || env.LOOM_CODEX_HOME || null)
        : null;
      let directCodexHome = null;
      if (cli === 'codex' && profile.active !== false && candidateCodexHome &&
          codexDirectUsage !== false && (typeof fetchImpl === 'function' || codexDirectUsage === true)) {
        try {
          directCodexHome = assertNotSharedCodexHome(candidateCodexHome, { env });
        } catch { /* Never touch global ~/.codex or invalid/unreadable paths. */ }
      }
      if (!apiKeyProvider && !binary && !directCodexHome && !(cli === 'codex' && codexDirectUsage === true)) {
        throw executableResolutionFailure(resolution);
      }
      if (!apiKeyProvider) ctx.env = commandEnv(cli, env, profile);
      return await withCliRefreshLock(
        cli,
        { lockDir, env, staleLockMs: lockStaleMs, pollMs: lockPollMs, deadline: ctx.deadline, signal, now },
        async lock => {
          // A profile already waiting for this provider's lock must honor a halt in this batch.
          const billedFailure = billedFailures.get(cli);
          if (billedFailure) throw billedFailure;
          if (!force) {
            if (typeof readLatestObservedAt === 'function') {
              const externalLatest = toEpochMs(await readLatestObservedAt(cli, profile));
              if (externalLatest != null && Number(now()) - externalLatest < interval) {
                return {
                  outcome: {
                    ...info,
                    status: 'cooldown',
                    reason: 'fresh-after-lock',
                    message: '锁内二次检查命中最新观测，跳过重复刷新',
                    version: ctx.version,
                    executable: binary,
                  },
                  observations: [],
                };
              }
            }
            if (lock.waited) {
              const recorded = await readLastObserved(lock.lockDir, cli, accountRef ?? null);
              const checkAt = Number(now());
              if (recorded != null && (recorded >= lock.waitStartedAt || checkAt - recorded < interval)) {
                return {
                  outcome: {
                    ...info,
                    status: 'cooldown',
                    reason: 'fresh-after-lock',
                    message: '其他进程刚完成刷新，锁内二次检查跳过重复查询',
                    version: ctx.version,
                    executable: binary,
                  },
                  observations: [],
                };
              }
            }
          }
          if (apiKeyProvider) {
            const result = await readApiKeyUsage(cli, {
              env, now, signal, deadline: ctx.deadline, useKeychain: providers != null, resolveApiKey, fetchImpl,
            });
            if (result.outcome.status === 'ok') await writeLastObserved(lock.lockDir, cli, null, Number(now()));
            return result;
          }
          let expiredDirectFallback = null;
          let directLiveAuth;
          if (directCodexHome) {
            try {
              const storage = new FileVaultStorage({ vaultDir: directCodexHome });
              const raw = await storage.readLiveAuth(directCodexHome);
              if (raw) directLiveAuth = JSON.parse(raw.toString('utf8'));
            } catch { /* An unreadable dedicated credential cannot support a direct read. */ }
          }
          if (directCodexHome && directLiveAuth) {
            const direct = await refreshCodexDirectUsage({
              auth: directLiveAuth,
              now,
              active: true,
              accountRef: accountRef ?? null,
              fetchImpl,
              previousSnapshot: previousCodexSnapshot ?? null,
            });
            if (direct.ok) {
              const observedEpoch = Number(now());
              await writeLastObserved(lock.lockDir, cli, accountRef ?? null, observedEpoch);
              return {
                outcome: { ...info, status: 'ok', source: direct.source, tokenStatus: 'valid' },
                observations: direct.observations,
              };
            }
            if (direct.reason === 'access-token-expired') {
              expiredDirectFallback = direct;
            }
            if (codexDirectUsage === true) {
              return { outcome: { ...info, status: 'error', reason: direct.reason, message: direct.message,
                ...(expiredDirectFallback && { tokenStatus: 'access-token-expired' }) }, observations: [] };
            }
            if (!binary) {
              if (expiredDirectFallback) {
                return {
                  outcome: {
                    ...info,
                    status: 'error',
                    reason: 'access-token-expired',
                    tokenStatus: 'access-token-expired',
                    message: expiredDirectFallback.message ?? 'Codex access_token 已过期，保留上次快照',
                    ...(expiredDirectFallback.snapshot && { preservedSnapshot: expiredDirectFallback.snapshot }),
                    executable: binary,
                  },
                  observations: [],
                };
              }
              throw executableResolutionFailure(resolution);
            }
            // Fall through to B-class codex app-server refresh on direct failure/expiry.
          }
          if (cli === 'codex' && codexDirectUsage === true) {
            return { outcome: { ...info, status: 'error', reason: 'dedicated-auth-unavailable' }, observations: [] };
          }
          if (!binary) throw executableResolutionFailure(resolution);
          let data;
          try {
            data = await readProvider[cli](binary, ctx);
          } catch (providerError) {
            if (providerError instanceof RefreshFailure && providerError.reason === 'billed-usage-detected') {
              billedFailures.set(cli, providerError);
              throw providerError;
            }
            if (expiredDirectFallback) {
              return {
                outcome: {
                  ...info,
                  status: 'error',
                  reason: 'access-token-expired',
                  tokenStatus: 'access-token-expired',
                  message: expiredDirectFallback.message ?? 'Codex access_token 已过期，保留上次快照',
                  ...(expiredDirectFallback.snapshot && { preservedSnapshot: expiredDirectFallback.snapshot }),
                  executable: binary,
                },
                observations: [],
              };
            }
            throw providerError;
          }
          const observedEpoch = Number(now());
          const observedAt = new Date(observedEpoch).toISOString();
          await writeLastObserved(lock.lockDir, cli, accountRef ?? null, observedEpoch);
          const unverified = verifiedAccountVersion(cli, ctx.version) ? undefined : { version: ctx.version };
          return {
            outcome: { ...info, status: 'ok', version: ctx.version, ...(unverified && { versionStatus: 'unverified' }) },
            observations: makeObservations(data, profile, observedAt, secret, unverified),
          };
        },
      );
    } catch (error) {
      const { status, reason, detail } = error instanceof RefreshFailure
        ? error
        : { status: 'error', reason: 'unexpected-error', detail: '刷新过程中发生未知异常' };
      return {
        outcome: {
          ...info,
          status,
          ...(reason && { reason }),
          ...(detail && { message: detail }),
          version: ctx.version,
          executable: binary,
        },
        observations: [],
      };
    }
  }));

  const counts = new Map();
  const outcomes = Object.fromEntries(results.map(({ outcome }) => {
    const ordinal = (counts.get(outcome.cli) ?? 0) + 1;
    counts.set(outcome.cli, ordinal);
    return [ordinal === 1 ? outcome.cli : outcome.cli + ':' + ordinal, outcome];
  }));
  return { ok: true, refreshed_at, outcomes, resolvedExecutables,
    observations: results.flatMap(result => result.observations) };
}
