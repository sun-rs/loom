import { randomUUID } from 'node:crypto';
import { constants, mkdirSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { RefreshFailure } from './process.mjs';

export const DEFAULT_LOCK_STALE_MS = 120_000;
export const DEFAULT_LOCK_POLL_MS = 25;
const CORRUPT_LOCK_GRACE_MS = 5_000;

function sanitizeCli(cli) {
  return String(cli ?? 'unknown').replace(/[^a-z0-9_-]/gi, '_');
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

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

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RefreshFailure('error', 'refresh-cancelled', '刷新已取消'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RefreshFailure('error', 'refresh-cancelled', '刷新已取消'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function isLockStale(lockPath, { staleLockMs, now, isPidAlive }) {
  let raw;
  try {
    raw = await readFile(lockPath, 'utf8');
  } catch (error) {
    return error?.code === 'ENOENT';
  }
  const currentTime = Number(now());
  try {
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed?.acquiredAt) && currentTime - parsed.acquiredAt >= staleLockMs) {
      return true;
    }
    if (Number.isInteger(parsed?.pid) && parsed.pid > 0 && !isPidAlive(parsed.pid)) {
      return true;
    }
    if (!Number.isFinite(parsed?.acquiredAt) && !Number.isInteger(parsed?.pid)) {
      const info = await stat(lockPath).catch(() => null);
      return !info || Date.now() - info.mtimeMs >= Math.min(staleLockMs, CORRUPT_LOCK_GRACE_MS);
    }
    return false;
  } catch {
    const info = await stat(lockPath).catch(() => null);
    return !info || Date.now() - info.mtimeMs >= Math.min(staleLockMs, CORRUPT_LOCK_GRACE_MS);
  }
}

export async function acquireCliRefreshLock(cli, {
  lockDir,
  env = process.env,
  staleLockMs = DEFAULT_LOCK_STALE_MS,
  pollMs = DEFAULT_LOCK_POLL_MS,
  deadline,
  signal,
  now = Date.now,
  isPidAlive = defaultIsPidAlive,
} = {}) {
  const dir = resolveLockDir({ lockDir, env });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const safeCli = sanitizeCli(cli);
  const lockPath = join(dir, `refresh-${safeCli}.lock`);
  const token = randomUUID();
  const staleMs = Number.isFinite(staleLockMs) && staleLockMs > 0 ? staleLockMs : DEFAULT_LOCK_STALE_MS;
  const pollInterval = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : DEFAULT_LOCK_POLL_MS;
  const waitStartedAt = Number(now());
  let waited = false;

  while (true) {
    if (signal?.aborted) {
      throw new RefreshFailure('error', 'refresh-cancelled', '刷新已取消');
    }
    if (deadline != null && performance.now() >= deadline) {
      throw new RefreshFailure('timeout', 'lock-timeout', '等待跨进程刷新锁超时');
    }
    let handle;
    try {
      handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      const payload = JSON.stringify({
        pid: process.pid,
        cli: safeCli,
        acquiredAt: Number(now()),
        token,
      });
      await handle.writeFile(payload, 'utf8');
      await handle.close();
      handle = undefined;
      return {
        lockPath,
        lockDir: dir,
        cli: safeCli,
        token,
        waited,
        waitStartedAt,
        async release() {
          try {
            const current = JSON.parse(await readFile(lockPath, 'utf8'));
            if (current?.token !== token || current?.pid !== process.pid) return;
          } catch {
            return;
          }
          await unlink(lockPath).catch(() => {});
        },
      };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (error?.code !== 'EEXIST') throw error;
      waited = true;
      const stale = await isLockStale(lockPath, { staleLockMs: staleMs, now, isPidAlive });
      if (stale) {
        await unlink(lockPath).catch(() => {});
        continue;
      }
      const remaining = deadline == null ? pollInterval : Math.max(0, deadline - performance.now());
      if (deadline != null && remaining <= 0) {
        throw new RefreshFailure('timeout', 'lock-timeout', '等待跨进程刷新锁超时');
      }
      await sleep(Math.min(pollInterval, remaining), signal);
    }
  }
}

export async function readLastObserved(lockDir, cli, accountRef = null) {
  const safeCli = sanitizeCli(cli);
  const file = join(lockDir, `observed-${safeCli}.json`);
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    const key = accountRef ?? 'default';
    const value = parsed?.[key];
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export async function writeLastObserved(lockDir, cli, accountRef = null, observedAt = Date.now()) {
  if (!Number.isFinite(observedAt)) return;
  const safeCli = sanitizeCli(cli);
  const file = join(lockDir, `observed-${safeCli}.json`);
  const tmpFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  let current = {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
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
