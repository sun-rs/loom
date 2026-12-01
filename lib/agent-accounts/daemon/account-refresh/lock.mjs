import {
  acquireFileLock,
  DEFAULT_LOCK_POLL_MS,
  DEFAULT_LOCK_STALE_MS,
  FileLockError,
  resolveLockDir,
  sanitizeLockName,
} from '../../lib/accounts/file-lock.mjs';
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

export async function withCliRefreshLock(cli, options, fn) {
  const lock = await acquireCliRefreshLock(cli, options);
  try {
    return await fn(lock);
  } finally {
    await lock.release();
  }
}
