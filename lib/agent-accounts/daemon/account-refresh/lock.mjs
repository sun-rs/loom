import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  acquireFileLock,
  DEFAULT_LOCK_POLL_MS,
  DEFAULT_LOCK_STALE_MS,
  FileLockError,
  resolveLockDir,
  sanitizeLockName,
} from '../../lib/accounts/file-lock.mjs';
import { readText } from '../io.mjs';
import { RefreshFailure } from './process.mjs';

export { DEFAULT_LOCK_POLL_MS, DEFAULT_LOCK_STALE_MS, resolveLockDir };

function mapLockError(error) {
  if (error instanceof FileLockError) {
    if (error.code === 'lock-cancelled') {
      return new RefreshFailure('error', 'refresh-cancelled', '刷新已取消');
    }
    if (error.code === 'lock-timeout') {
      return new RefreshFailure('timeout', 'lock-timeout', '等待跨进程刷新锁超时');
    }
  }
  return error;
}

export async function acquireCliRefreshLock(cli, options = {}) {
  const safeCli = sanitizeLockName(cli);
  try {
    const lock = await acquireFileLock(`refresh-${safeCli}`, {
      ...options,
      metadata: { cli: safeCli },
    });
    return {
      lockPath: lock.lockPath,
      lockDir: lock.lockDir,
      cli: safeCli,
      token: lock.token,
      waited: lock.waited,
      waitStartedAt: lock.waitStartedAt,
      release: lock.release,
    };
  } catch (error) {
    throw mapLockError(error);
  }
}

export async function readLastObserved(lockDir, cli, accountRef = null) {
  const safeCli = sanitizeLockName(cli);
  const file = join(lockDir, `observed-${safeCli}.json`);
  try {
    const parsed = JSON.parse(readText(file, '{}'));
    const key = accountRef ?? 'default';
    const value = parsed?.[key];
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export async function writeLastObserved(lockDir, cli, accountRef = null, observedAt = Date.now()) {
  if (!Number.isFinite(observedAt)) return;
  const safeCli = sanitizeLockName(cli);
  const file = join(lockDir, `observed-${safeCli}.json`);
  const tmpFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  let current = {};
  try {
    const parsed = JSON.parse(readText(file, '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
  } catch {
    current = {};
  }
  const key = accountRef ?? 'default';
  current[key] = Math.max(Number.isFinite(current[key]) ? current[key] : -Infinity, observedAt);
  try {
    await writeFile(tmpFile, JSON.stringify(current), { encoding: 'utf8', mode: 0o600 });
    await rename(tmpFile, file);
  } catch {
    await unlink(tmpFile).catch(() => {});
  }
}

export async function withCliRefreshLock(cli, options, fn) {
  const lock = await acquireCliRefreshLock(cli, options);
  try {
    return await fn(lock);
  } finally {
    await lock.release();
  }
}
