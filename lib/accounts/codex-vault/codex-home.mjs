import { randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { defaultIsPidAlive } from '../file-lock.mjs';
import { CodexVaultError } from './errors.mjs';

const DEFAULT_CONFIG_TOML = [
  '# Managed by Loom Codex Vault (C35/C37/C38 guard)',
  'cli_auth_credentials_store = "file"',
  '',
  '[features]',
  'secret_auth_storage = false',
  'memories = false',
  '',
].join('\n');

function resolveUserHome(env = process.env) {
  const envHome = env?.HOME;
  if (typeof envHome === 'string' && envHome.trim() && isAbsolute(envHome)) {
    return resolve(envHome);
  }
  return resolve(homedir());
}

export function codexUserHomes(env = process.env) {
  return [...new Set([resolveUserHome(env), resolve(userInfo().homedir)])];
}

function canonicalHome(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    // A directory about to be created can still have a symlinked parent.
    return join(canonicalHome(dirname(targetPath)), basename(targetPath));
  }
}

export function resolveCodexHome({ codexHome, env = process.env } = {}) {
  const candidate = typeof codexHome === 'string' && codexHome.trim()
    ? codexHome.trim()
    : typeof env?.LOOM_CODEX_HOME === 'string' && env.LOOM_CODEX_HOME.trim()
      ? env.LOOM_CODEX_HOME.trim()
      : join(resolveUserHome(env), '.loom', 'codex-home');
  if (!isAbsolute(candidate) || /[\x00-\x1f\x7f]/.test(candidate)) {
    throw new CodexVaultError('invalid-arguments', 'CODEX_HOME 必须为合法绝对路径');
  }
  return resolve(candidate);
}

/**
 * D1=B: Strictly forbid using ~/.codex as target CODEX_HOME.
 */
export function assertNotSharedCodexHome(codexHome, { env = process.env } = {}) {
  if (typeof codexHome !== 'string' || !isAbsolute(codexHome)) {
    throw new CodexVaultError('invalid-arguments', 'CODEX_HOME 必须为合法绝对路径');
  }
  const resolvedTarget = resolve(codexHome);
  const sharedHomes = codexUserHomes(env).map(home => join(home, '.codex'));

  const isSameOrInside = (base, candidate) => {
    const rel = relative(base, candidate);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };

  const realTarget = canonicalHome(resolvedTarget);
  if (sharedHomes.some(home => isSameOrInside(home, resolvedTarget) || isSameOrInside(canonicalHome(home), realTarget))) {
    throw new CodexVaultError(
      'shared-codex-home-forbidden',
      '禁止使用共享的 ~/.codex 作为切号目标，请使用 Loom 专用 CODEX_HOME（默认 ~/.loom/codex-home）',
    );
  }
  return resolvedTarget;
}

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse relevant credential-store & feature settings from Codex config.toml.
 * Adapted from cc-switch codex_config.rs (CodexAuthStoreMode) and
 * magpie codex_store.go (readCodexStoreSetting) semantics.
 */
export function parseCodexConfigToml(text) {
  const result = {
    cliAuthCredentialsStore: null,
    secretAuthStorage: null,
    memories: null,
    hasFeaturesSection: false,
  };
  let section = '';
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      if (section === 'features') result.hasFeaturesSection = true;
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const value = parseTomlScalar(line.slice(eqIndex + 1));
    if (section === '' && key === 'cli_auth_credentials_store') {
      result.cliAuthCredentialsStore = value;
    } else if ((section === 'features' && key === 'secret_auth_storage') ||
      (section === '' && key === 'features.secret_auth_storage')) {
      result.secretAuthStorage = value;
    } else if ((section === 'features' && key === 'memories') ||
      (section === '' && key === 'features.memories')) {
      result.memories = value;
    }
  }
  return result;
}

async function writeTextAtomic(filePath, content, mode = 0o600) {
  const dir = dirname(filePath);
  const tmpPath = join(dir, `.tmp.${process.pid}.${randomUUID()}`);
  let fh;
  try {
    fh = await open(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
    await fh.writeFile(content, 'utf8');
    await fh.sync();
    await fh.close();
    fh = undefined;
    await chmod(tmpPath, mode);
    await rename(tmpPath, filePath);
  } catch (error) {
    if (fh) await fh.close().catch(() => {});
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/**
 * C35 / C37 ①: Ensure CODEX_HOME/config.toml enforces
 * cli_auth_credentials_store = "file" and [features].secret_auth_storage = false
 * (plus memories = false on initialization).
 */
export async function ensureCodexHomeConfig(codexHome) {
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const configPath = join(codexHome, 'config.toml');

  let existing = null;
  try {
    const info = await lstat(configPath);
    if (info.isSymbolicLink()) {
      throw new CodexVaultError('unsafe-symlink', 'CODEX_HOME/config.toml 不能为符号链接');
    }
    existing = await readFile(configPath, 'utf8');
  } catch (error) {
    if (error instanceof CodexVaultError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }

  if (existing === null) {
    await writeTextAtomic(configPath, DEFAULT_CONFIG_TOML, 0o600);
    return { initialized: true, storeMode: 'file', secretAuthStorage: false };
  }

  const parsed = parseCodexConfigToml(existing);
  if (parsed.cliAuthCredentialsStore !== null && parsed.cliAuthCredentialsStore !== 'file') {
    throw new CodexVaultError(
      'unsupported-codex-credential-store',
      `检测到不支持的 cli_auth_credentials_store = ${JSON.stringify(parsed.cliAuthCredentialsStore)}，Loom 专用 CODEX_HOME 必须为 "file"`,
    );
  }
  if (parsed.secretAuthStorage !== null && parsed.secretAuthStorage !== false) {
    throw new CodexVaultError(
      'unsupported-codex-credential-store',
      '检测到 [features].secret_auth_storage 已启用，Loom 专用 CODEX_HOME 必须设为 false 以防止绕过文件存储',
    );
  }

  // Ensure explicit settings are present if missing in an existing config.toml.
  let updated = existing;
  let changed = false;
  if (parsed.cliAuthCredentialsStore === null) {
    updated = `cli_auth_credentials_store = "file"\n${updated}`;
    changed = true;
  }
  const missingFeatures = [];
  if (parsed.secretAuthStorage === null) missingFeatures.push('secret_auth_storage = false');
  if (parsed.memories === null) missingFeatures.push('memories = false');
  if (missingFeatures.length) {
    const suffix = updated.endsWith('\n') ? '' : '\n';
    if (parsed.hasFeaturesSection) {
      updated = updated.replace(/^\[features\]\s*$/m, `[features]\n${missingFeatures.join('\n')}`);
    } else {
      updated = `${updated}${suffix}\n[features]\n${missingFeatures.join('\n')}\n`;
    }
    changed = true;
  }
  if (changed) {
    await writeTextAtomic(configPath, updated, 0o600);
  }
  return { initialized: false, updated: changed, storeMode: 'file', secretAuthStorage: false };
}

/**
 * C38: Clean stale dead PID/socket files in CODEX_HOME without rejecting
 * a live managed app-server daemon (daemon lifecycle is coordinated by
 * codex-daemon.mjs during account switch).
 */
export async function guardCodexAppServerDaemon(codexHome, { isPidAlive = defaultIsPidAlive, cleanStale = true } = {}) {
  const dirs = [
    join(codexHome, 'app-server-daemon'),
    join(codexHome, 'app-server-control'),
  ];
  const livePids = [];
  const stalePidFiles = [];
  const socketAndLockFiles = [];

  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.name.endsWith('.pid')) {
        let raw;
        try {
          raw = (await readFile(fullPath, 'utf8')).trim();
        } catch (error) {
          if (error?.code === 'ENOENT') continue;
          throw error;
        }
        let pid = null;
        if (/^\d+$/.test(raw)) {
          const parsed = Number.parseInt(raw, 10);
          if (Number.isSafeInteger(parsed) && parsed > 0) pid = parsed;
        } else {
          try {
            const rec = JSON.parse(raw);
            const parsed = Number(rec?.pid);
            if (Number.isSafeInteger(parsed) && parsed > 0) pid = parsed;
          } catch { /* non-JSON stale PID file */ }
        }
        if (pid !== null && isPidAlive(pid)) {
          livePids.push(pid);
        } else {
          stalePidFiles.push(fullPath);
        }
      } else if (entry.name.endsWith('.sock') || entry.name === 'app-server-startup.lock') {
        socketAndLockFiles.push(fullPath);
      }
    }
  }

  const staleFiles = !cleanStale ? [] : livePids.length === 0
    ? [...stalePidFiles, ...socketAndLockFiles]
    : stalePidFiles;

  for (const stalePath of staleFiles) {
    await unlink(stalePath).catch(() => {});
  }
  return { livePids: [...new Set(livePids)], cleanedStaleFiles: staleFiles.length };
}

/**
 * C35 / C37 ①: Clear models_cache.json after switching accounts so Codex
 * re-fetches the model catalog for the new account's plan.
 */
export async function clearCodexModelsCache(codexHome) {
  const cachePath = join(codexHome, 'models_cache.json');
  try {
    const info = await lstat(cachePath);
    if (info.isSymbolicLink()) {
      throw new CodexVaultError('unsafe-symlink', 'models_cache.json 不能为符号链接');
    }
    await unlink(cachePath);
    return { cleared: true };
  } catch (error) {
    if (error instanceof CodexVaultError) throw error;
    if (error?.code === 'ENOENT') return { cleared: false };
    throw error;
  }
}
