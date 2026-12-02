import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { defaultIsPidAlive, FileLockError, withOrderedFileLocks } from '../file-lock.mjs';
import { createMagpieHandoff } from '../codex-magpie-handoff.mjs';
import { redactText } from '../../agent-accounts/lib/accounts/view.mjs';
import { parseCodexAuth } from './auth-parser.mjs';
import {
  assertNotSharedCodexHome,
  clearCodexModelsCache,
  ensureCodexHomeConfig,
  guardCodexAppServerDaemon,
  resolveCodexHome,
} from './codex-home.mjs';
import { CodexVaultError } from './errors.mjs';
import { ensureSecureDir, FileVaultStorage, VaultStorage } from './storage.mjs';
export * from './magpie-port.mjs';

export {
  CodexVaultError,
  FileVaultStorage,
  VaultStorage,
  assertNotSharedCodexHome,
  clearCodexModelsCache,
  ensureCodexHomeConfig,
  guardCodexAppServerDaemon,
  parseCodexAuth,
  resolveCodexHome,
};
export {
  CODEX_DAEMON_RESTART_CMD,
  parsePidFile,
  isManagedDaemon,
  isCodexClient,
  findCodexDaemon,
  countCodexClients,
  stopCodexDaemon,
  restartCodexDaemon,
  keepCodexDaemonCurrent,
  cleanStaleCodexDaemonFiles,
} from './codex-daemon.mjs';

const SAFE_ALIAS_PATTERN = /^[a-z0-9\u4e00-\u9fff][a-z0-9\u4e00-\u9fff_.-]{0,63}$/i;

function resolveUserHome(env = process.env) {
  const envHome = env?.HOME;
  if (typeof envHome === 'string' && envHome.trim() && isAbsolute(envHome)) {
    return resolve(envHome);
  }
  return resolve(homedir());
}

export function resolveVaultDir({ vaultDir, env = process.env } = {}) {
  const candidate = typeof vaultDir === 'string' && vaultDir.trim()
    ? vaultDir.trim()
    : typeof env?.LOOM_CODEX_VAULT_DIR === 'string' && env.LOOM_CODEX_VAULT_DIR.trim()
      ? env.LOOM_CODEX_VAULT_DIR.trim()
      : join(resolveUserHome(env), '.loom', 'accounts', 'codex');
  if (!isAbsolute(candidate) || /[\x00-\x1f\x7f]/.test(candidate)) {
    throw new CodexVaultError('invalid-arguments', 'LOOM_CODEX_VAULT_DIR 必须为合法绝对路径');
  }
  return resolve(candidate);
}

function emptyIndex() {
  return { version: 1, accounts: [] };
}

function sanitizeAlias(alias) {
  if (alias === undefined || alias === null || alias === '') return null;
  if (typeof alias !== 'string') {
    throw new CodexVaultError('invalid-arguments', '账号别名必须为字符串');
  }
  const trimmed = redactText(alias).trim();
  if (!trimmed || !SAFE_ALIAS_PATTERN.test(trimmed)) {
    throw new CodexVaultError('invalid-arguments', '账号别名仅允许字母、数字、中文及 ._- 字符（1-64位）');
  }
  return trimmed;
}

function publicAccountRecord(entry) {
  return {
    id: entry.id,
    alias: entry.alias ?? null,
    accountMasked: entry.accountMasked ?? null,
    plan: entry.plan ?? null,
    generation: entry.generation ?? 1,
    authSha256: entry.authSha256 ?? null,
    lastRefresh: entry.lastRefresh ?? null,
    addedAt: entry.addedAt ?? null,
    updatedAt: entry.updatedAt ?? null,
    boundCodexHome: entry.boundCodexHome ?? null,
    active: Boolean(entry.active),
  };
}

function lockNamesFor(vaultDir, codexHome) {
  const vaultHash = createHash('sha256').update(vaultDir).digest('hex').slice(0, 12);
  const names = [`codex-vault-${vaultHash}`, 'refresh-codex'];
  if (codexHome) {
    const homeHash = createHash('sha256').update(codexHome).digest('hex').slice(0, 12);
    names.push(`codex-home-${homeHash}`);
  }
  return names;
}

async function defaultRunOfficialLogin({ codexHome, binary, env = process.env }) {
  if (!binary || !isAbsolute(binary)) {
    throw new CodexVaultError('invalid-arguments', '未提供原生 codex 可执行文件绝对路径');
  }
  const childEnv = {
    ...env,
    CODEX_HOME: codexHome,
  };
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(binary, ['login'], {
      env: childEnv,
      stdio: 'inherit',
    });
    child.once('error', error => rejectPromise(new CodexVaultError('login-failed', `启动 codex login 失败：${error.message}`)));
    child.once('close', code => {
      if (code === 0) resolvePromise();
      else rejectPromise(new CodexVaultError('login-failed', `codex login 退出异常（退出码 ${code ?? 'unknown'}）`));
    });
  });
}

function matchAccountSelector(accounts, selector) {
  if (typeof selector !== 'string' || !selector.trim()) {
    throw new CodexVaultError('invalid-arguments', '请指定目标账号（alias、id、打码前缀或 next）');
  }
  const query = selector.trim().toLowerCase();
  const exact = accounts.filter(acc =>
    (acc.alias && acc.alias.toLowerCase() === query) ||
    acc.id.toLowerCase() === query ||
    (acc.accountMasked && acc.accountMasked.toLowerCase() === query),
  );
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new CodexVaultError('ambiguous-account', `账号选择器 "${selector}" 匹配到多个账号，请使用更精确的别名或 ID`);
  }
  const prefix = accounts.filter(acc =>
    acc.id.toLowerCase().startsWith(query) ||
    (acc.alias && acc.alias.toLowerCase().startsWith(query)) ||
    (acc.accountMasked && acc.accountMasked.toLowerCase().startsWith(query)),
  );
  if (prefix.length === 1) return prefix[0];
  if (prefix.length > 1) {
    throw new CodexVaultError('ambiguous-account', `账号前缀 "${selector}" 匹配到多个账号，请提供更长前缀`);
  }
  throw new CodexVaultError('account-not-found', `未找到匹配的 Codex 存档账号：${selector}`);
}

export function createCodexVault({
  vaultDir,
  codexHome,
  lockDir,
  env = process.env,
  now = Date.now,
  storage,
  isPidAlive = defaultIsPidAlive,
  checkActiveSessions = async () => ({ active: false, count: 0 }),
  runOfficialLogin = defaultRunOfficialLogin,
  codexBinary,
  lockStaleMs,
  lockPollMs,
} = {}) {
  const resolvedVaultDir = resolveVaultDir({ vaultDir, env });
  const defaultCodexHome = resolveCodexHome({ codexHome, env });
  const backend = storage ?? new FileVaultStorage({ vaultDir: resolvedVaultDir });
  const nowIso = () => new Date(Number(now())).toISOString();

  async function withLocks(targetCodexHome, fn) {
    const names = lockNamesFor(resolvedVaultDir, targetCodexHome);
    try {
      return await withOrderedFileLocks(names, {
        lockDir,
        env,
        staleLockMs: lockStaleMs,
        pollMs: lockPollMs,
        now,
        isPidAlive,
      }, fn);
    } catch (error) {
      if (error instanceof FileLockError) {
        throw new CodexVaultError(error.code, error.message);
      }
      throw error;
    }
  }

  async function loadIndex() {
    const doc = await backend.readIndex();
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.accounts)) {
      return emptyIndex();
    }
    return {
      version: 1,
      accounts: doc.accounts.map(publicAccountRecord),
    };
  }

  async function saveIndex(index, options) {
    const clean = {
      version: 1,
      accounts: index.accounts.map(publicAccountRecord),
    };
    await backend.writeIndexAtomic(clean, options);
  }

  const guardHome = home => assertNotSharedCodexHome(home, { env });
  const magpie = createMagpieHandoff({
    backend, withLocks, home: defaultCodexHome, nowIso, loadIndex, saveIndex, recoverBeforeMutation, guardHome,
    checkDrained: async (checker, isTarget) => {
      const home = guardHome(defaultCodexHome);
      const { livePids } = await guardCodexAppServerDaemon(home, { isPidAlive, cleanStale: false });
      const status = await (checker ?? checkActiveSessions)(home);
      const live = await backend.readLiveAuth(home);
      if (livePids.length || status === true || status?.active || status?.count > 0 ||
          live && isTarget(parseCodexAuth(live).accountId)) {
        throw new CodexVaultError('account-not-drained', 'Switch away and drain the managed Codex home first');
      }
    },
  });

  /**
   * Idempotent crash recovery: never rolls back to an older generation / stale refresh_token.
   */
  async function recoverJournalUnlocked() {
    const journal = await backend.readJournal();
    if (!journal) return { recovered: false };
    if (journal.phase === 'verify-daemon') return { recovered: false, pending: true, journal };

    const index = await loadIndex();
    const targetHome = typeof journal.codexHome === 'string' && isAbsolute(journal.codexHome)
      ? journal.codexHome
      : defaultCodexHome;
    const liveBytes = await backend.readLiveAuth(targetHome);
    const liveParsed = liveBytes ? parseCodexAuth(liveBytes) : null;
    const timestamp = nowIso();

    if (journal.phase === 'write-back') {
      if (liveBytes && liveParsed && liveParsed.accountId === journal.fromAccountId) {
        const fromEntry = index.accounts.find(a => a.id === journal.fromAccountId);
        if (fromEntry) {
          await backend.writeAccountAuthAtomic(fromEntry.id, liveBytes);
          if (liveParsed.authSha256 !== fromEntry.authSha256) {
            fromEntry.generation = (fromEntry.generation || 1) + 1;
            fromEntry.authSha256 = liveParsed.authSha256;
            fromEntry.lastRefresh = liveParsed.lastRefresh ?? fromEntry.lastRefresh;
            fromEntry.plan = liveParsed.plan ?? fromEntry.plan;
            fromEntry.accountMasked = liveParsed.emailMasked ?? fromEntry.accountMasked;
            fromEntry.updatedAt = timestamp;
          }
          fromEntry.active = true;
          fromEntry.boundCodexHome = targetHome;
          await saveIndex(index);
        }
      }
      await backend.removeJournal();
      return { recovered: true, phase: 'write-back' };
    }

    if (journal.phase === 'swap-in') {
      if (liveBytes && liveParsed) {
        const matched = index.accounts.find(a => a.id === liveParsed.accountId);
        if (matched) {
          if (liveParsed.authSha256 !== matched.authSha256) {
            await backend.writeAccountAuthAtomic(matched.id, liveBytes);
            matched.generation = (matched.generation || 1) + 1;
            matched.authSha256 = liveParsed.authSha256;
            matched.lastRefresh = liveParsed.lastRefresh ?? matched.lastRefresh;
            matched.updatedAt = timestamp;
          }
          for (const acc of index.accounts) {
            if (acc.id === matched.id) {
              acc.active = true;
              acc.boundCodexHome = targetHome;
            } else if (acc.boundCodexHome === targetHome) {
              acc.active = false;
              acc.boundCodexHome = null;
            }
          }
          await saveIndex(index);
          if (journal.switchId && matched.id === journal.toAccountId) {
            await clearCodexModelsCache(targetHome);
            const pending = { ...journal, phase: 'verify-daemon' };
            await backend.writeJournalAtomic(pending);
            return { recovered: true, pending: true, journal: pending };
          }
        }
      }
      await backend.removeJournal();
      return { recovered: true, phase: 'swap-in' };
    }

    await backend.removeJournal();
    return { recovered: true, phase: 'unknown' };
  }

  async function recoverJournal() {
    return withLocks(defaultCodexHome, async () => {
      await magpie.requireReconciled();
      const { journal: _journal, ...result } = await recoverJournalUnlocked();
      return result;
    });
  }

  async function confirmDaemonSwitch(switchId, accountId) {
    return withLocks(defaultCodexHome, async () => {
      const journal = await backend.readJournal();
      if (journal?.phase !== 'verify-daemon' || journal.switchId !== switchId || journal.toAccountId !== accountId) {
        throw new CodexVaultError('account-verification-failed', 'Codex switch verification does not match the journal');
      }
      const live = await backend.readLiveAuth(journal.codexHome);
      if (!live || parseCodexAuth(live).accountId !== accountId) {
        throw new CodexVaultError('account-verification-failed', 'The live Codex account changed during verification');
      }
      await backend.removeJournal();
    });
  }

  async function recoverBeforeMutation() {
    const recovered = await recoverJournalUnlocked();
    if (recovered.pending) throw new CodexVaultError('switch-awaiting-verification', 'Verify the pending Codex switch first');
  }

  async function listAccounts({ includeEmail = false } = {}) {
    const index = await loadIndex();
    const rows = await magpie.readRows();
    const accounts = index.accounts.filter(account => !magpie.blocked(rows, account.id)).map(publicAccountRecord);
    if (!includeEmail) return accounts;
    return Promise.all(accounts.map(async account => {
      try {
        const auth = await backend.readAccountAuth(account.id);
        if (auth) {
          const { accountId, accountEmail } = parseCodexAuth(auth, { includeEmail });
          if (accountId === account.id && accountEmail) return { ...account, accountEmail };
        }
      } catch { /* Keep the inventory row when its archive cannot provide an email. */ }
      return account;
    }));
  }

  async function checkSessionsGuard(targetHome, customChecker) {
    const checker = customChecker ?? checkActiveSessions;
    const status = await checker(targetHome);
    if (status === true || status?.active === true) {
      const reason = typeof status?.reason === 'string' && status.reason.trim()
        ? status.reason.trim()
        : '目标 CODEX_HOME 存在活跃 Codex TUI 或未排空会话，请先退出或等待回合结束后再切号';
      throw new CodexVaultError('active-codex-session', reason, {
        count: Number.isInteger(status?.count) ? status.count : 1,
      });
    }
  }

  async function addAccount({
    alias,
    sourceHome,
    codexHome: targetCodexHomeOpt,
    runOfficialLogin: customLogin,
    checkActiveSessions: customCheckSessions,
  } = {}) {
    const cleanAlias = sanitizeAlias(alias);
    const targetHome = assertNotSharedCodexHome(
      resolveCodexHome({ codexHome: targetCodexHomeOpt ?? defaultCodexHome, env }),
      { env },
    );

    let stagedBytes;
    if (sourceHome !== undefined) {
      const source = assertNotSharedCodexHome(sourceHome, { env });
      const realTarget = await realpath(targetHome).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (source === targetHome || await realpath(source) === realTarget) {
        throw new CodexVaultError('invalid-arguments', 'Use a separate prepared Codex login home');
      }
      const { livePids } = await guardCodexAppServerDaemon(source, { isPidAlive });
      if (livePids.length) throw new CodexVaultError('active-codex-daemon', 'Stop the source app-server before importing');
      stagedBytes = await backend.readLiveAuth(source);
    } else {
      await backend.init();
      const stagingDir = await mkdtemp(join(resolvedVaultDir, '.staging-'));
      try {
        await ensureSecureDir(stagingDir);
        await ensureCodexHomeConfig(stagingDir);
        await (customLogin ?? runOfficialLogin)({ codexHome: stagingDir, binary: codexBinary, env });
        stagedBytes = await backend.readLiveAuth(stagingDir);
      } finally {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const parsed = parseCodexAuth(stagedBytes);

    return withLocks(targetHome, async () => {
      await backend.init();
      await magpie.requireReconciled();
      await magpie.assertAddable(parsed, stagedBytes);
      await recoverBeforeMutation();
      await ensureCodexHomeConfig(targetHome);

      const index = await loadIndex();
      if (cleanAlias && index.accounts.some(a => a.alias && a.alias.toLowerCase() === cleanAlias.toLowerCase() && a.id !== parsed.accountId)) {
        throw new CodexVaultError('alias-conflict', `别名 "${cleanAlias}" 已被其他 Codex 账号占用`);
      }

      const existing = index.accounts.find(a => a.id === parsed.accountId);
      if (existing && existing.active && existing.boundCodexHome) {
        throw new CodexVaultError(
          'account-active-conflict',
          '该 Codex 账号当前正绑定于活跃 CODEX_HOME，禁止直接覆盖存档以免引发 refresh_token_reused',
        );
      }

      const timestamp = nowIso();
      await backend.writeAccountAuthAtomic(parsed.accountId, stagedBytes);

      let record;
      if (existing) {
        existing.alias = cleanAlias ?? existing.alias;
        existing.accountMasked = parsed.emailMasked ?? existing.accountMasked;
        existing.plan = parsed.plan ?? existing.plan;
        existing.generation = (existing.generation || 1) + 1;
        existing.authSha256 = parsed.authSha256;
        existing.lastRefresh = parsed.lastRefresh ?? existing.lastRefresh;
        existing.updatedAt = timestamp;
        record = existing;
      } else {
        record = publicAccountRecord({
          id: parsed.accountId,
          alias: cleanAlias,
          accountMasked: parsed.emailMasked,
          plan: parsed.plan,
          generation: 1,
          authSha256: parsed.authSha256,
          lastRefresh: parsed.lastRefresh,
          addedAt: timestamp,
          updatedAt: timestamp,
          boundCodexHome: null,
          active: false,
        });
        index.accounts.push(record);
      }

      const hasBoundForHome = index.accounts.some(a => a.active && a.boundCodexHome === targetHome);
      const liveBytes = await backend.readLiveAuth(targetHome);
      let activated = false;

      if (!hasBoundForHome && !liveBytes) {
        const { livePids } = await guardCodexAppServerDaemon(targetHome, { isPidAlive });
        if (sourceHome !== undefined && livePids.length) throw new CodexVaultError('active-codex-daemon', 'Stop the target app-server before importing');
        await checkSessionsGuard(targetHome, customCheckSessions);
        await backend.writeLiveAuthAtomic(targetHome, stagedBytes);
        await clearCodexModelsCache(targetHome);
        record.active = true;
        record.boundCodexHome = targetHome;
        record.updatedAt = timestamp;
        activated = true;
      }

      await saveIndex(index);
      return {
        ok: true,
        activated,
        codexHome: targetHome,
        account: publicAccountRecord(record),
      };
    });
  }

  async function switchAccount(targetSelector, {
    codexHome: targetCodexHomeOpt,
    checkActiveSessions: customCheckSessions,
    requireStoppedDaemon = false,
    requireDaemonVerification = false,
  } = {}) {
    const targetHome = assertNotSharedCodexHome(
      resolveCodexHome({ codexHome: targetCodexHomeOpt ?? defaultCodexHome, env }),
      { env },
    );

    return withLocks(targetHome, async () => {
      await backend.init();
      const { livePids } = await guardCodexAppServerDaemon(targetHome, { isPidAlive });
      if (requireStoppedDaemon && livePids.length) {
        throw new CodexVaultError('active-codex-daemon', 'Codex app-server must stop before swapping credentials');
      }
      await magpie.requireReconciled();
      const pending = (await recoverJournalUnlocked()).journal;

      // C37 ① / C35 guards before touching credentials
      await ensureCodexHomeConfig(targetHome);
      await checkSessionsGuard(targetHome, customCheckSessions);

      const index = await loadIndex();
      if (!index.accounts.length) {
        throw new CodexVaultError('account-not-found', 'Codex 存档库为空，请先运行 loom accounts add codex 添加账号');
      }

      const custody = await magpie.readRows();
      const currentBound = index.accounts.find(a => a.active && a.boundCodexHome === targetHome) ?? null;

      let target;
      if (String(targetSelector ?? '').trim().toLowerCase() === 'next') {
        const currentIdx = currentBound ? index.accounts.findIndex(a => a.id === currentBound.id) : -1;
        const ordered = currentIdx >= 0
          ? [...index.accounts.slice(currentIdx + 1), ...index.accounts.slice(0, currentIdx)]
          : index.accounts;
        const eligible = ordered.filter(a => !magpie.blocked(custody, a.id));
        if (!eligible.length) {
          throw new CodexVaultError('no-switch-target', '没有可切换的其他非活跃 Codex 存档账号');
        }
        target = eligible.find(a => !a.boundCodexHome || a.boundCodexHome === targetHome) ?? eligible[0];
      } else {
        target = matchAccountSelector(index.accounts, targetSelector);
      }

      if (magpie.blocked(custody, target.id)) magpie.unavailable();
      if (pending && (!requireDaemonVerification || pending.toAccountId !== target.id || pending.codexHome !== targetHome)) {
        throw new CodexVaultError('switch-awaiting-verification', 'Retry the pending Codex switch with its original target');
      }

      // Single-binding exclusivity (C32 #2)
      if (target.boundCodexHome && target.boundCodexHome !== targetHome) {
        throw new CodexVaultError(
          'account-already-bound',
          `账号 "${target.alias ?? target.id}" 已绑定到另一个 CODEX_HOME，同一账号不可同时绑定多个实例`,
        );
      }

      // Inspect live auth.json
      const liveBytes = await backend.readLiveAuth(targetHome);
      let fromEntry = currentBound;
      if (pending && (!liveBytes || parseCodexAuth(liveBytes).accountId !== target.id)) {
        throw new CodexVaultError('switch-awaiting-verification', 'The pending Codex login differs from the current live account');
      }
      if (liveBytes) {
        const liveParsed = parseCodexAuth(liveBytes);
        const owner = index.accounts.find(a => a.id === liveParsed.accountId);
        if (!owner) {
          throw new CodexVaultError(
            'untracked-active-auth',
            '当前 CODEX_HOME 存在未存档的活跃凭据，拒绝覆盖以防丢失有效 refresh_token',
          );
        }
        if (magpie.blocked(custody, owner.id)) magpie.unavailable();
        fromEntry = owner;

        // No-op if already active on the requested account, but still sync write-back if rotated
        if (owner.id === target.id) {
          const timestamp = nowIso();
          if (liveParsed.authSha256 !== owner.authSha256) {
            await backend.writeAccountAuthAtomic(owner.id, liveBytes);
            owner.generation = (owner.generation || 1) + 1;
            owner.authSha256 = liveParsed.authSha256;
            owner.lastRefresh = liveParsed.lastRefresh ?? owner.lastRefresh;
            owner.plan = liveParsed.plan ?? owner.plan;
            owner.accountMasked = liveParsed.emailMasked ?? owner.accountMasked;
            owner.updatedAt = timestamp;
          }
          owner.active = true;
          owner.boundCodexHome = targetHome;
          await saveIndex(index);
          const switchId = pending?.switchId ?? (requireDaemonVerification ? randomUUID() : null);
          if (switchId && !pending) await backend.writeJournalAtomic({ version: 1, phase: 'verify-daemon',
            codexHome: targetHome, switchId, fromAccountId: owner.id, toAccountId: target.id, startedAt: timestamp });
          return {
            ok: true,
            changed: false,
            codexHome: targetHome,
            from: publicAccountRecord(owner),
            to: publicAccountRecord(owner),
            ...(switchId && { switchId }),
          };
        }

        // Phase 1: Write-back live auth.json to A before swap
        const timestamp = nowIso();
        await backend.writeJournalAtomic({
          version: 1,
          phase: 'write-back',
          codexHome: targetHome,
          fromAccountId: owner.id,
          toAccountId: target.id,
          startedAt: timestamp,
        });
        await backend.writeAccountAuthAtomic(owner.id, liveBytes);
        if (liveParsed.authSha256 !== owner.authSha256) {
          owner.generation = (owner.generation || 1) + 1;
          owner.authSha256 = liveParsed.authSha256;
          owner.lastRefresh = liveParsed.lastRefresh ?? owner.lastRefresh;
          owner.plan = liveParsed.plan ?? owner.plan;
          owner.accountMasked = liveParsed.emailMasked ?? owner.accountMasked;
          owner.updatedAt = timestamp;
        }
        await saveIndex(index);
      }

      // Phase 2: Swap-in target B
      const targetBytes = await backend.readAccountAuth(target.id);
      if (!targetBytes) {
        throw new CodexVaultError('account-not-found', `目标账号 "${target.alias ?? target.id}" 的存档凭据文件缺失`);
      }

      const swapTimestamp = nowIso();
      const switchId = requireDaemonVerification ? randomUUID() : null;
      const journal = {
        version: 1,
        phase: 'swap-in',
        codexHome: targetHome,
        fromAccountId: fromEntry?.id ?? null,
        toAccountId: target.id,
        startedAt: swapTimestamp,
        ...(switchId && { switchId }),
      };
      await backend.writeJournalAtomic(journal);

      await backend.writeLiveAuthAtomic(targetHome, targetBytes);
      await clearCodexModelsCache(targetHome);

      for (const acc of index.accounts) {
        if (acc.id === target.id) {
          acc.active = true;
          acc.boundCodexHome = targetHome;
          acc.updatedAt = swapTimestamp;
        } else if (acc.boundCodexHome === targetHome || (fromEntry && acc.id === fromEntry.id)) {
          acc.active = false;
          acc.boundCodexHome = null;
        }
      }
      await saveIndex(index);
      if (switchId) await backend.writeJournalAtomic({ ...journal, phase: 'verify-daemon' });
      else await backend.removeJournal();

      return {
        ok: true,
        changed: true,
        codexHome: targetHome,
        from: fromEntry ? publicAccountRecord(fromEntry) : null,
        to: publicAccountRecord(target),
        ...(switchId && { switchId }),
      };
    });
  }

  async function removeAccount(targetSelector, {
    codexHome: targetCodexHomeOpt,
    checkActiveSessions: customCheckSessions,
  } = {}) {
    const fallbackHome = resolveCodexHome({ codexHome: targetCodexHomeOpt ?? defaultCodexHome, env });
    return withLocks(fallbackHome, async () => {
      await backend.init();
      await magpie.requireReconciled();
      await recoverBeforeMutation();

      const index = await loadIndex();
      const target = matchAccountSelector(index.accounts, targetSelector);
      const custody = await magpie.readRows();
      if (magpie.isManaged(custody, target.id)) magpie.unavailable();

      if (target.active && target.boundCodexHome) {
        const boundHome = assertNotSharedCodexHome(target.boundCodexHome, { env });
        const { livePids } = await guardCodexAppServerDaemon(boundHome, { isPidAlive });
        if (livePids.length) throw new CodexVaultError('active-codex-daemon', 'Stop the app-server before removing the live Codex login');
        await checkSessionsGuard(boundHome, customCheckSessions);

        const liveBytes = await backend.readLiveAuth(boundHome);
        if (liveBytes) {
          const liveParsed = parseCodexAuth(liveBytes);
          if (liveParsed.accountId === target.id) {
            await backend.removeLiveAuth(boundHome);
            await clearCodexModelsCache(boundHome);
          }
        }
      }

      await backend.removeAccountAuth(target.id);
      index.accounts = index.accounts.filter(a => a.id !== target.id);
      await saveIndex(index);

      return {
        ok: true,
        removed: publicAccountRecord(target),
      };
    });
  }

  return {
    vaultDir: resolvedVaultDir,
    codexHome: defaultCodexHome,
    storage: backend,
    recoverJournal,
    confirmDaemonSwitch,
    listAccounts,
    addAccount,
    switchAccount,
    removeAccount,
    importMagpie: magpie.importMagpie,
    reconcileMagpie: magpie.reconcileMagpie,
    exportMagpieHandback: magpie.exportMagpieHandback,
    confirmMagpieHandback: magpie.confirmMagpieHandback,
  };
}
