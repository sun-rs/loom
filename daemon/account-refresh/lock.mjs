import { randomUUID } from 'node:crypto';
import { constants, mkdirSync } from 'node:fs';
import { link, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { RefreshFailure } from './process.mjs';

export const DEFAULT_LOCK_STALE_MS = 120_000;
export const DEFAULT_LOCK_POLL_MS = 25;
const CORRUPT_LOCK_GRACE_MS = 5_000;
const RECLAIM_GUARD_STALE_MS = 10_000;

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

async function inspectLock(lockPath, { staleLockMs, now, isPidAlive }) {
  let fh;
  let info;
  let raw;
  try {
    fh = await open(lockPath, constants.O_RDONLY);
    info = await fh.stat();
    raw = await fh.readFile('utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { status: 'missing' };
    return { status: 'active' };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }

  const currentTime = Number(now());
  try {
    const parsed = JSON.parse(raw);
    const hasPid = Number.isInteger(parsed?.pid) && parsed.pid > 0;
    const hasAcquiredAt = Number.isFinite(parsed?.acquiredAt);
    if (hasAcquiredAt && currentTime - parsed.acquiredAt >= staleLockMs) {
      return {
        status: 'stale',
        reason: 'timeout',
        token: typeof parsed?.token === 'string' ? parsed.token : null,
        pid: hasPid ? parsed.pid : null,
        acquiredAt: parsed.acquiredAt,
        ino: info.ino,
        mtimeMs: info.mtimeMs,
      };
    }
    if (hasPid && !isPidAlive(parsed.pid)) {
      return {
        status: 'stale',
        reason: 'dead-pid',
        token: typeof parsed?.token === 'string' ? parsed.token : null,
        pid: parsed.pid,
        acquiredAt: hasAcquiredAt ? parsed.acquiredAt : null,
        ino: info.ino,
        mtimeMs: info.mtimeMs,
      };
    }
    if (hasPid || hasAcquiredAt) {
      return { status: 'active' };
    }
  } catch {
    // Fall through to corrupt-lock grace check below.
  }

  if (Date.now() - info.mtimeMs >= Math.min(staleLockMs, CORRUPT_LOCK_GRACE_MS)) {
    return {
      status: 'stale',
      reason: 'corrupt',
      token: null,
      pid: null,
      acquiredAt: null,
      ino: info.ino,
      mtimeMs: info.mtimeMs,
    };
  }
  return { status: 'active' };
}

function sameLockSnapshot(expected, actual) {
  if (actual?.status !== 'stale') return false;
  if (expected.token && actual.token) return expected.token === actual.token;
  return expected.ino === actual.ino && expected.mtimeMs === actual.mtimeMs;
}

async function createLockFileAtomic(lockPath, tmpPath, payload) {
  let tmpCreated = false;
  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    tmpCreated = true;
    await link(tmpPath, lockPath);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    if (error?.code === 'EPERM' || error?.code === 'ENOTSUP' || error?.code === 'ENOSYS' || error?.code === 'EXDEV') {
      let handle;
      try {
        handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
        await handle.writeFile(payload, 'utf8');
        await handle.close();
        handle = undefined;
        return true;
      } catch (openError) {
        if (handle) await handle.close().catch(() => {});
        if (openError?.code === 'EEXIST') return false;
        throw openError;
      }
    }
    throw error;
  } finally {
    if (tmpCreated) await unlink(tmpPath).catch(() => {});
  }
}

async function tryAcquireReclaimGuard(guardPath, { now, isPidAlive }) {
  const guardToken = randomUUID();
  const guardPayload = JSON.stringify({
    pid: process.pid,
    acquiredAt: Number(now()),
    token: guardToken,
  });
  const tmpGuard = `${guardPath}.${process.pid}.${guardToken}.tmp`;
  if (await createLockFileAtomic(guardPath, tmpGuard, guardPayload)) {
    return async () => {
      try {
        const current = JSON.parse(await readFile(guardPath, 'utf8'));
        if (current?.token !== guardToken || current?.pid !== process.pid) return;
      } catch {
        return;
      }
      await unlink(guardPath).catch(() => {});
    };
  }

  const guardState = await inspectLock(guardPath, {
    staleLockMs: RECLAIM_GUARD_STALE_MS,
    now,
    isPidAlive,
  });
  if (guardState.status !== 'stale') return null;

  const trashGuard = `${guardPath}.stale.${process.pid}.${randomUUID()}.trash`;
  try {
    await rename(guardPath, trashGuard);
  } catch {
    return null;
  }
  const trashed = await inspectLock(trashGuard, {
    staleLockMs: RECLAIM_GUARD_STALE_MS,
    now,
    isPidAlive,
  });
  if (sameLockSnapshot(guardState, trashed)) {
    await unlink(trashGuard).catch(() => {});
  } else {
    await link(trashGuard, guardPath).catch(() => {});
    await unlink(trashGuard).catch(() => {});
    return null;
  }

  const retryTmp = `${guardPath}.${process.pid}.${guardToken}.tmp`;
  if (await createLockFileAtomic(guardPath, retryTmp, guardPayload)) {
    return async () => {
      try {
        const current = JSON.parse(await readFile(guardPath, 'utf8'));
        if (current?.token !== guardToken || current?.pid !== process.pid) return;
      } catch {
        return;
      }
      await unlink(guardPath).catch(() => {});
    };
  }
  return null;
}

async function reclaimStaleLock(lockPath, expected, { staleLockMs, now, isPidAlive }) {
  const guardPath = `${lockPath}.reclaim`;
  const releaseGuard = await tryAcquireReclaimGuard(guardPath, { now, isPidAlive });
  if (!releaseGuard) return false;

  try {
    const current = await inspectLock(lockPath, { staleLockMs, now, isPidAlive });
    if (!sameLockSnapshot(expected, current)) return false;

    const trashPath = `${lockPath}.stale.${process.pid}.${randomUUID()}.trash`;
    try {
      await rename(lockPath, trashPath);
    } catch {
      return false;
    }

    const trashed = await inspectLock(trashPath, { staleLockMs, now, isPidAlive });
    if (sameLockSnapshot(expected, trashed)) {
      await unlink(trashPath).catch(() => {});
      return true;
    }

    await link(trashPath, lockPath).catch(() => {});
    await unlink(trashPath).catch(() => {});
    return false;
  } finally {
    await releaseGuard();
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

    const payload = JSON.stringify({
      pid: process.pid,
      cli: safeCli,
      acquiredAt: Number(now()),
      token,
    });
    const tmpPath = join(dir, `.refresh-${safeCli}.${process.pid}.${randomUUID()}.tmp`);
    const acquired = await createLockFileAtomic(lockPath, tmpPath, payload);
    if (acquired) {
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
    }

    waited = true;
    const inspection = await inspectLock(lockPath, { staleLockMs: staleMs, now, isPidAlive });
    if (inspection.status === 'missing') {
      continue;
    }
    if (inspection.status === 'stale') {
      const reclaimed = await reclaimStaleLock(lockPath, inspection, {
        staleLockMs: staleMs,
        now,
        isPidAlive,
      });
      if (reclaimed) continue;
    }

    const remaining = deadline == null ? pollInterval : Math.max(0, deadline - performance.now());
    if (deadline != null && remaining <= 0) {
      throw new RefreshFailure('timeout', 'lock-timeout', '等待跨进程刷新锁超时');
    }
    await sleep(Math.min(pollInterval, remaining), signal);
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
