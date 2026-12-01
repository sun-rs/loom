import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { acquireFileLock, sanitizeLockName, withFileLock as withLock } from '../agent-accounts/lib/accounts/file-lock.mjs';

export { defaultIsPidAlive, FileLockError } from '../agent-accounts/lib/accounts/file-lock.mjs';

export function resolveLockDir({ lockDir, env = process.env } = {}) {
  if (typeof lockDir === 'string' && lockDir.trim()) return lockDir;
  const envLockDir = env?.LOOM_ACCOUNT_LOCK_DIR;
  if (typeof envLockDir === 'string' && isAbsolute(envLockDir)) return envLockDir;
  const base = [env?.XDG_STATE_HOME, env?.XDG_CONFIG_HOME, env?.HOME]
    .find(value => typeof value === 'string' && isAbsolute(value));
  const candidate = join(base || tmpdir(), '.loom-account-refresh-locks');
  try {
    mkdirSync(candidate, { recursive: true, mode: 0o700 });
    return candidate;
  } catch {
    return join(tmpdir(), 'loom-account-refresh-locks');
  }
}

const lockOptions = options => ({ ...options, lockDir: resolve(resolveLockDir(options)) });

export function withFileLock(lockName, options, fn) {
  return withLock(lockName, lockOptions(options), fn);
}

export async function withOrderedFileLocks(lockNames, options, fn) {
  const uniqueSorted = [...new Set(lockNames.map(sanitizeLockName))].sort();
  const acquired = [];
  try {
    for (const name of uniqueSorted) {
      acquired.push(await acquireFileLock(name, lockOptions(options)));
    }
    return await fn(acquired);
  } finally {
    for (let i = acquired.length - 1; i >= 0; i--) {
      await acquired[i].release().catch(() => {});
    }
  }
}
