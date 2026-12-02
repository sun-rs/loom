/**
 * Codex background app-server daemon management and restart (C38).
 *
 * Ported / adapted from yetone/magpie `internal/provider/codex_daemon.go`
 * (commit 3b7a657e73025373ab5d6e85a2ea4a6fbc178458, MIT License,
 * Copyright (c) 2026 yetone). See SOURCES.md for exact attribution.
 */
import { spawn } from 'node:child_process';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { defaultIsPidAlive } from '../file-lock.mjs';
import { assertNotSharedCodexHome } from './codex-home.mjs';
import { CodexVaultError } from './errors.mjs';

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:CodexDaemonRestart
export const CODEX_DAEMON_RESTART_CMD = 'codex app-server daemon restart';
export const DAEMON_PID_FILES = Object.freeze(['app-server.pid', 'daemon.pid']);
export const DAEMON_SUBDIRS = Object.freeze(['app-server-daemon', 'app-server-control']);

export async function codexDaemonControlSocket(codexHome) {
  if (!codexHome) return null;
  const path = join(codexHome, 'app-server-control', 'app-server-control.sock');
  const info = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  return info?.isSocket() ? path : null;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:daemonProxyVars
export const DAEMON_PROXY_VARS = Object.freeze([
  'HTTP_PROXY', 'http_proxy',
  'HTTPS_PROXY', 'https_proxy',
  'ALL_PROXY', 'all_proxy',
  'NO_PROXY', 'no_proxy',
]);

const DEFAULT_RECHECK_INTERVAL_MS = 5_000;
const restartingHomes = new Set();

const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const DEFAULT_SIGKILL_GRACE_MS = 1_000;
const DEFAULT_READY_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_INTERVAL_MS = 25;
const CLOCK_SLACK_MS = 1_000;

const defaultSleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));

function defaultSendSignal(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error?.code === 'ESRCH') return;
    throw error;
  }
}

function exeBasenameLower(token) {
  const idx = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  return token.slice(idx + 1).toLowerCase();
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:splitExe
export function splitExe(args) {
  const trimmed = String(args ?? '').trim();
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    if (endQuote > 0) {
      return {
        exe: trimmed.slice(1, endQuote),
        rest: trimmed.slice(endQuote + 1),
      };
    }
  }
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx < 0) return { exe: trimmed, rest: '' };
  return {
    exe: trimmed.slice(0, spaceIdx),
    rest: trimmed.slice(spaceIdx + 1),
  };
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:isManagedDaemon
// Matches `codex [-c k=v...] app-server --managed-daemon ...` and excludes
// helpers (`codex app-server daemon pid-update-loop`) and desktop app servers.
export function isManagedDaemon(args) {
  const raw = String(args ?? '').trim();
  if (!raw) return false;
  const { exe, rest } = splitExe(raw);
  const fields = [exe, ...rest.trim().split(/\s+/).filter(Boolean)];
  const appServerIdx = fields.indexOf('app-server');
  if (appServerIdx < 1) return false;
  const hasCodexExe = fields.slice(0, appServerIdx).some(token => {
    const base = exeBasenameLower(token);
    return base === 'codex' || base === 'codex.exe';
  });
  if (!hasCodexExe) return false;
  return fields.slice(appServerIdx + 1).some(token =>
    token === '--managed-daemon' || token.startsWith('--managed-daemon='));
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:isCodexClient
export function isCodexClient(args) {
  const raw = String(args ?? '');
  const { exe, rest } = splitExe(raw);
  const base = exeBasenameLower(exe);
  if (base !== 'codex' && base !== 'codex.exe') return false;
  if (raw.includes('.app/Contents/') || exe.includes('/extensions/') || exe.includes('\\extensions\\')) {
    return false;
  }
  const fields = rest.trim().split(/\s+/).filter(Boolean);
  if (fields.includes('exec-server') || fields.includes('mcp-server')) return false;
  const appServerIdx = fields.indexOf('app-server');
  if (appServerIdx >= 0) {
    return appServerIdx + 1 < fields.length && fields[appServerIdx + 1] === 'proxy';
  }
  return true;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:parsePIDFile
// Supports bare integer (`"12345"`) and JSON PidRecord (`{"pid": 12345, ...}`).
export function parsePidFile(content) {
  const text = String(content ?? '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const pid = Number.parseInt(text, 10);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  }
  try {
    const parsed = JSON.parse(text);
    const pid = Number(parsed?.pid);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:daemonPIDs
export async function daemonPids(codexHome) {
  const ids = [];
  const daemonDir = join(codexHome, 'app-server-daemon');
  for (const name of DAEMON_PID_FILES) {
    try {
      const raw = await readFile(join(daemonDir, name), 'utf8');
      const pid = parsePidFile(raw);
      if (pid !== null) ids.push(pid);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return ids;
}

/**
 * Scan CODEX_HOME/app-server-daemon and CODEX_HOME/app-server-control for
 * PID files, sockets, and startup locks.
 */
export async function readDaemonPidRecords(codexHome) {
  const pidRecords = [];
  const socketFiles = [];
  const lockFiles = [];
  const seenPidPaths = new Set();

  // Check canonical magpie PID filenames first so preferred order is deterministic.
  const daemonDir = join(codexHome, 'app-server-daemon');
  for (const name of DAEMON_PID_FILES) {
    const fullPath = join(daemonDir, name);
    try {
      const [raw, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
      seenPidPaths.add(fullPath);
      pidRecords.push({
        path: fullPath,
        name,
        pid: parsePidFile(raw),
        mtimeMs: info.mtimeMs,
      });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  for (const sub of DAEMON_SUBDIRS) {
    const dir = join(codexHome, sub);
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
        if (seenPidPaths.has(fullPath)) continue;
        try {
          const [raw, info] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)]);
          seenPidPaths.add(fullPath);
          pidRecords.push({
            path: fullPath,
            name: entry.name,
            pid: parsePidFile(raw),
            mtimeMs: info.mtimeMs,
          });
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      } else if (entry.name.endsWith('.sock')) {
        socketFiles.push(fullPath);
      } else if (entry.name === 'app-server-startup.lock') {
        lockFiles.push(fullPath);
      }
    }
  }

  return { pidRecords, socketFiles, lockFiles };
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:findCodexDaemon
// Discover the live managed app-server daemon strictly scoped to `codexHome`.
// C33 D1=B: never touches ~/.codex and never guesses an unrelated PID when
// processCodexHome is unavailable and the PID is absent from targetHome's PID files.
export async function findCodexDaemon(codexHome, {
  env = process.env,
  processes,
  listProcesses,
  processCodexHome = () => null,
  isPidAlive = defaultIsPidAlive,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const { pidRecords, socketFiles, lockFiles } = await readDaemonPidRecords(targetHome);
  const validRecords = pidRecords.filter(r => r.pid !== null);
  const recordedPids = new Set(validRecords.map(r => r.pid));

  let procList = Array.isArray(processes) ? processes : null;
  if (!procList && typeof listProcesses === 'function') {
    procList = await listProcesses();
  }

  let matchedPid = null;
  let startedAtMs = null;

  if (Array.isArray(procList)) {
    const confirmedForHome = [];
    const pidMatchedForHome = [];
    for (const proc of procList) {
      if (!proc || !Number.isInteger(proc.pid) || proc.pid <= 0) continue;
      if (!isManagedDaemon(proc.args)) continue;
      const procHome = await processCodexHome(proc.pid);
      if (typeof procHome === 'string' && procHome.trim()) {
        if (resolve(procHome) !== targetHome) continue;
        confirmedForHome.push(proc.pid);
      } else if (recordedPids.has(proc.pid)) {
        // Strict isolation: when process environment is unreadable (e.g., macOS),
        // only accept PIDs recorded in this CODEX_HOME's own PID files.
        pidMatchedForHome.push(proc.pid);
      }
    }
    const candidates = [...new Set([...confirmedForHome, ...pidMatchedForHome])];
    for (const rec of validRecords) {
      if (candidates.includes(rec.pid) && isPidAlive(rec.pid)) {
        matchedPid = rec.pid;
        startedAtMs = rec.mtimeMs;
        break;
      }
    }
    if (matchedPid === null) {
      for (const pid of confirmedForHome) {
        if (isPidAlive(pid)) {
          matchedPid = pid;
          break;
        }
      }
    }
  } else {
    for (const rec of validRecords) {
      if (isPidAlive(rec.pid)) {
        matchedPid = rec.pid;
        startedAtMs = rec.mtimeMs;
        break;
      }
    }
  }

  const staleFiles = [];
  for (const rec of pidRecords) {
    if (rec.pid === null || rec.pid !== matchedPid) {
      if (rec.pid === null || !isPidAlive(rec.pid)) staleFiles.push(rec.path);
    }
  }

  return {
    codexHome: targetHome,
    pid: matchedPid,
    alive: matchedPid !== null,
    startedAtMs,
    pidFiles: pidRecords,
    socketFiles,
    lockFiles,
    staleFiles,
  };
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:codexClients
export function countCodexClients(processes, codexHome, { processCodexHome = () => null } = {}) {
  const targetHome = resolve(codexHome);
  let count = 0;
  for (const proc of processes ?? []) {
    if (!proc || !isCodexClient(proc.args)) continue;
    const procHome = processCodexHome(proc.pid);
    if (typeof procHome === 'string' && procHome.trim() && resolve(procHome) !== targetHome) {
      continue;
    }
    count += 1;
  }
  return count;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:noteLeft
export function noteLeft(left, pid, from, to) {
  const current = left && typeof left === 'object' ? left : { pid: 0, user: '' };
  if (!Number.isInteger(pid) || pid <= 0) {
    return { pid: 0, user: '' };
  }
  if (pid === current.pid) {
    if (String(to ?? '').toLowerCase() === String(current.user ?? '').toLowerCase()) {
      return { pid: 0, user: '' };
    }
    return { pid: current.pid, user: current.user };
  }
  return { pid, user: String(from ?? '') };
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:leftOnAccount
export function leftOnAccount(was, { codexNoAccount = false } = {}) {
  if (!was || codexNoAccount) return '';
  return was;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:leftDaemon
// Tracks the managed app-server left running on a previous account after an
// account switch. Desktop App tracking (`codexAppLeft`) is intentionally
// omitted per C41.
export function createCodexDaemonTracker({
  codexHome,
  env = process.env,
  listProcesses,
  processCodexHome = () => null,
  isPidAlive = defaultIsPidAlive,
  codexNoAccount = () => false,
  recheckIntervalMs = DEFAULT_RECHECK_INTERVAL_MS,
  now = Date.now,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  let left = { pid: 0, user: '' };
  let checkedAt = 0;

  // Ported from magpie internal/provider/codex_daemon.go@3b7a657:noteCodexSwitchBy
  async function noteCodexSwitchBy(from, to, _byLoom = false) {
    if (left.pid === 0 && from && to && String(from).toLowerCase() === String(to).toLowerCase()) {
      return;
    }
    let ps;
    try {
      ps = typeof listProcesses === 'function' ? await listProcesses() : null;
    } catch {
      checkedAt = now();
      return;
    }
    checkedAt = now();
    if (!Array.isArray(ps)) return;
    const found = await findCodexDaemon(targetHome, {
      env,
      processes: ps,
      processCodexHome,
      isPidAlive,
    });
    left = noteLeft(left, found.pid ?? 0, from, to);
  }

  // Ported from magpie internal/provider/codex_daemon.go@3b7a657:noteCodexSwitch
  async function noteCodexSwitch(from, to) {
    return noteCodexSwitchBy(from, to, false);
  }

  // Ported from magpie internal/provider/codex_daemon.go@3b7a657:recheckLeft
  async function recheckLeft({ force = false } = {}) {
    if (left.pid === 0) return;
    if (!force && checkedAt > 0 && now() - checkedAt <= recheckIntervalMs) return;
    let ps;
    try {
      ps = typeof listProcesses === 'function' ? await listProcesses() : null;
    } catch {
      checkedAt = now();
      return;
    }
    checkedAt = now();
    if (!Array.isArray(ps)) return;
    const found = await findCodexDaemon(targetHome, {
      env,
      processes: ps,
      processCodexHome,
      isPidAlive,
    });
    if ((found.pid ?? 0) !== left.pid) {
      left = { pid: 0, user: '' };
    }
  }

  // Ported from magpie internal/provider/codex_daemon.go@3b7a657:CodexDaemonStale
  async function getCodexDaemonStale({ forceRecheck = false } = {}) {
    await recheckLeft({ force: forceRecheck });
    return leftOnAccount(left.user, { codexNoAccount: Boolean(codexNoAccount()) });
  }

  // Ported from magpie internal/provider/codex_daemon.go@3b7a657:DismissCodexDaemon
  function dismissCodexDaemon() {
    left = { pid: 0, user: '' };
  }

  return {
    codexHome: targetHome,
    noteCodexSwitch,
    noteCodexSwitchBy,
    recheckLeft,
    getCodexDaemonStale,
    dismissCodexDaemon,
    resetCheckTimestamp() {
      checkedAt = 0;
    },
    getState() {
      return { left: { ...left }, checkedAt };
    },
  };
}

/**
 * Clean stale dead PID/socket files in target CODEX_HOME without rejecting
 * a live managed daemon (C38 supersedes C37 active-codex-daemon rejection).
 */
export async function cleanStaleCodexDaemonFiles(codexHome, {
  env = process.env,
  isPidAlive = defaultIsPidAlive,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const { pidRecords, socketFiles, lockFiles } = await readDaemonPidRecords(targetHome);
  const livePids = [];
  const staleFiles = [];

  for (const rec of pidRecords) {
    if (rec.pid !== null && isPidAlive(rec.pid)) {
      livePids.push(rec.pid);
    } else {
      staleFiles.push(rec.path);
    }
  }

  if (livePids.length === 0) {
    staleFiles.push(...socketFiles, ...lockFiles);
  }

  for (const filePath of staleFiles) {
    await unlink(filePath).catch(() => {});
  }

  return {
    livePids: [...new Set(livePids)],
    cleanedStaleFiles: staleFiles.length,
  };
}

/**
 * Gracefully stop the managed app-server daemon for `codexHome` (SIGTERM +
 * wait for exit + optional SIGKILL fallback) and clean stale PID/socket/lock files.
 */
export async function stopCodexDaemon(codexHome, {
  env = process.env,
  processes,
  listProcesses,
  processCodexHome = () => null,
  isPidAlive = defaultIsPidAlive,
  sendSignal = defaultSendSignal,
  sleep = defaultSleep,
  now = Date.now,
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
  sigkillGraceMs = DEFAULT_SIGKILL_GRACE_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  forceKillOnTimeout = true,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const found = await findCodexDaemon(targetHome, {
    env,
    processes,
    listProcesses,
    processCodexHome,
    isPidAlive,
  });

  let stopped = false;
  let signalUsed = null;

  if (found.alive && found.pid !== null) {
    const pid = found.pid;
    sendSignal(pid, 'SIGTERM');
    signalUsed = 'SIGTERM';

    const deadline = now() + Math.max(0, stopTimeoutMs);
    while (isPidAlive(pid)) {
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
    }

    if (isPidAlive(pid) && forceKillOnTimeout) {
      sendSignal(pid, 'SIGKILL');
      signalUsed = 'SIGKILL';
      const killDeadline = now() + Math.max(0, sigkillGraceMs);
      while (isPidAlive(pid)) {
        const remaining = killDeadline - now();
        if (remaining <= 0) break;
        await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
      }
    }

    if (isPidAlive(pid)) {
      throw new CodexVaultError(
        'daemon-stop-timeout',
        `停止 Codex app-server 守护进程 (PID ${pid}) 超时，未确认退出，拒绝继续切号以防 refresh_token_reused`,
        { pid, codexHome: targetHome },
      );
    }
    stopped = true;
  }

  // Clean stale PID, socket, and lock files only after confirming daemon is exited.
  const cleanedFiles = [];
  const toClean = [
    ...found.pidFiles.map(r => r.path),
    ...found.socketFiles,
    ...found.lockFiles,
  ];
  for (const filePath of [...new Set(toClean)]) {
    try {
      await unlink(filePath);
      cleanedFiles.push(filePath);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  return {
    stopped,
    codexHome: targetHome,
    pid: found.pid,
    signal: signalUsed,
    cleanedFiles,
  };
}

function defaultSpawnDaemon({ codexBinary = 'codex', args, env, stdio = ['ignore', 'pipe', 'pipe'] }) {
  return new Promise((resolveSpawn, rejectSpawn) => {
    const child = spawn(codexBinary, args, {
      env,
      stdio,
    });
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', rejectSpawn);
    child.on('close', code => {
      if (code === 0) {
        resolveSpawn({ ok: true, exitCode: 0 });
      } else {
        const lastLine = stderr.trim().split(/\r?\n/).filter(Boolean).pop() ?? `exit code ${code}`;
        const verb = args?.[2] ?? 'restart';
        rejectSpawn(new CodexVaultError(
          'daemon-restart-failed',
          `codex app-server daemon ${verb}: ${lastLine}`,
        ));
      }
    });
  });
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:codexDaemonEnv
export function buildCodexDaemonEnv(env = process.env, {
  platform = process.platform,
  daemonLoginEnv = () => '',
  daemonLoginPath = () => '',
} = {}) {
  const baseEnv = { ...env };
  if (platform === 'win32') {
    return baseEnv;
  }
  const loginProxies = {};
  let hasLoginProxy = false;
  for (const key of DAEMON_PROXY_VARS) {
    const value = daemonLoginEnv(key);
    if (typeof value === 'string' && value !== '') {
      loginProxies[key] = value;
      hasLoginProxy = true;
    }
  }
  const loginPath = daemonLoginPath();
  const hasLoginPath = typeof loginPath === 'string' && loginPath !== '';

  const out = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (hasLoginProxy && DAEMON_PROXY_VARS.includes(key)) continue;
    if (hasLoginPath && key === 'PATH') continue;
    out[key] = value;
  }
  if (hasLoginPath) {
    out.PATH = loginPath;
  }
  for (const [key, value] of Object.entries(loginProxies)) {
    out[key] = value;
  }
  return out;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:codexDaemonCommand
export function buildCodexDaemonCommand(codexHome, verb = 'restart', {
  env = process.env,
  codexBinary = 'codex',
  platform = process.platform,
  daemonLoginEnv = () => '',
  daemonLoginPath = () => '',
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const exe = typeof codexBinary === 'string' ? codexBinary.trim() : '';
  if (!exe) {
    throw new CodexVaultError(
      'codex-binary-missing',
      "the codex CLI isn't installed, or loom can't find it",
    );
  }
  const merged = buildCodexDaemonEnv(env, { platform, daemonLoginEnv, daemonLoginPath });
  delete merged.CODEX_HOME;
  merged.CODEX_HOME = targetHome;
  return {
    codexHome: targetHome,
    codexBinary: exe,
    args: ['app-server', 'daemon', verb],
    env: merged,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:RestartCodexDaemon
// Also aligns internal/provider/codex_daemon.go@3b7a657:restartCodexDaemon.
// Restarts the managed Codex app-server daemon for `codexHome`, waits for readiness,
// verifies the active account via the optional `verifyAccount` hook, and dismisses
// any stale tracker entry on success.
export async function restartCodexDaemon(codexHome, {
  env = process.env,
  codexBinary = 'codex',
  platform = process.platform,
  daemonLoginEnv = () => '',
  daemonLoginPath = () => '',
  expectedAccount = null,
  tracker = null,
  spawnDaemon = defaultSpawnDaemon,
  verifyAccount = null,
  isPidAlive = defaultIsPidAlive,
  sleep = defaultSleep,
  now = Date.now,
  readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
} = {}) {
  const cmd = buildCodexDaemonCommand(codexHome, 'restart', {
    env,
    codexBinary,
    platform,
    daemonLoginEnv,
    daemonLoginPath,
  });
  const targetHome = cmd.codexHome;

  restartingHomes.add(targetHome);
  try {
    const spawnResult = await spawnDaemon(cmd);

    if (spawnResult && spawnResult.ok === false) {
      throw new CodexVaultError(
        spawnResult.code ?? 'daemon-restart-failed',
        spawnResult.message ?? `${CODEX_DAEMON_RESTART_CMD} failed`,
      );
    }

    // Wait briefly for new PID if spawnDaemon didn't directly return one.
    let newPid = Number.isInteger(spawnResult?.pid) && spawnResult.pid > 0 && isPidAlive(spawnResult.pid)
      ? spawnResult.pid : null;
    if (newPid === null) {
      const deadline = now() + Math.max(0, readyTimeoutMs);
      for (;;) {
        const found = await findCodexDaemon(targetHome, { env, isPidAlive });
        if (found.alive && found.pid !== null) {
          newPid = found.pid;
          break;
        }
        const remaining = deadline - now();
        if (remaining <= 0) break;
        await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
      }
    }
    if (newPid === null) {
      throw new CodexVaultError('daemon-restart-failed', 'No live Codex app-server was observed after restart');
    }

    const verifiedAccount = typeof verifyAccount === 'function'
      ? await verifyAccount({ codexHome: targetHome, expectedAccount, pid: newPid })
      : null;

    tracker?.dismissCodexDaemon?.();

    return {
      restarted: true,
      codexHome: targetHome,
      pid: newPid,
      command: CODEX_DAEMON_RESTART_CMD,
      verifiedAccount,
    };
  } finally {
    restartingHomes.delete(targetHome);
  }
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:daemonStarted
export async function readDaemonStartedAt(codexHome, pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const daemonDir = join(codexHome, 'app-server-daemon');
  for (const name of DAEMON_PID_FILES) {
    const fullPath = join(daemonDir, name);
    try {
      const raw = await readFile(fullPath, 'utf8');
      if (parsePidFile(raw) !== pid) continue;
      const info = await stat(fullPath);
      return info.mtimeMs;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:pidFileBehind
export async function isPidFileBehind(codexHome, changedAt) {
  const changedMs = changedAt instanceof Date ? changedAt.getTime() : Number(changedAt ?? 0);
  if (!Number.isFinite(changedMs) || changedMs <= 0) return false;
  const pids = await daemonPids(codexHome);
  for (const pid of pids) {
    const startedMs = await readDaemonStartedAt(codexHome, pid);
    if (startedMs !== null && startedMs < changedMs - CLOCK_SLACK_MS) {
      return true;
    }
  }
  return false;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:KeepCodexDaemonCurrent
// Restarts the managed app-server for `codexHome` if its PID file predates
// `changedAt` (with 1s clock slack) and no client sessions are attached
// (unless `allowAttached` is true).
export async function keepCodexDaemonCurrent(codexHome, {
  env = process.env,
  changedAt,
  listProcesses,
  processCodexHome = () => null,
  isPidAlive = defaultIsPidAlive,
  spawnDaemon = defaultSpawnDaemon,
  verifyAccount = null,
  codexBinary = 'codex',
  platform = process.platform,
  daemonLoginEnv = () => '',
  daemonLoginPath = () => '',
  allowAttached = false,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const changedMs = changedAt instanceof Date ? changedAt.getTime() : Number(changedAt ?? 0);
  const result = {
    behind: false,
    sinceMs: null,
    attached: 0,
    restarted: false,
    pid: null,
    error: null,
  };
  if (!Number.isFinite(changedMs) || changedMs <= 0) return result;
  if (!(await isPidFileBehind(targetHome, changedMs))) return result;

  let processes = null;
  if (typeof listProcesses === 'function') {
    try {
      processes = await listProcesses();
    } catch {
      return result;
    }
  }

  const found = await findCodexDaemon(targetHome, {
    env,
    processes,
    processCodexHome,
    isPidAlive,
  });
  if (!found.alive || found.pid === null) {
    return result;
  }
  const startedAtMs = await readDaemonStartedAt(targetHome, found.pid);
  if (startedAtMs === null || startedAtMs >= changedMs - CLOCK_SLACK_MS) {
    return result;
  }

  result.behind = true;
  result.sinceMs = startedAtMs;
  result.pid = found.pid;
  result.attached = Array.isArray(processes)
    ? countCodexClients(processes, targetHome, { processCodexHome })
    : 0;

  if ((result.attached > 0 && !allowAttached) || restartingHomes.has(targetHome)) {
    return result;
  }

  try {
    const restarted = await restartCodexDaemon(targetHome, {
      env,
      codexBinary,
      platform,
      daemonLoginEnv,
      daemonLoginPath,
      spawnDaemon,
      verifyAccount,
      isPidAlive,
    });
    result.restarted = true;
    result.pid = restarted.pid ?? result.pid;
  } catch (error) {
    result.error = error;
  }
  return result;
}

// Ported from magpie internal/provider/codex_daemon.go@3b7a657:StopIdleCodexDaemon
// Stops the managed app-server daemon for `codexHome` via `codex app-server daemon stop`
// only when it is running with zero attached Codex client sessions.
export async function stopIdleCodexDaemon(codexHome, {
  env = process.env,
  codexBinary = 'codex',
  platform = process.platform,
  daemonLoginEnv = () => '',
  daemonLoginPath = () => '',
  listProcesses,
  processCodexHome = () => null,
  isPidAlive = defaultIsPidAlive,
  spawnDaemon = defaultSpawnDaemon,
} = {}) {
  const targetHome = assertNotSharedCodexHome(resolve(codexHome), { env });
  const processes = typeof listProcesses === 'function' ? await listProcesses() : [];
  const found = await findCodexDaemon(targetHome, {
    env,
    processes,
    processCodexHome,
    isPidAlive,
  });
  const attached = countCodexClients(processes, targetHome, { processCodexHome });
  if (!found.alive || found.pid === null || attached > 0) {
    return {
      stopped: false,
      codexHome: targetHome,
      pid: found.pid,
      attached,
    };
  }

  const cmd = buildCodexDaemonCommand(targetHome, 'stop', {
    env,
    codexBinary,
    platform,
    daemonLoginEnv,
    daemonLoginPath,
  });

  restartingHomes.add(targetHome);
  try {
    const spawnResult = await spawnDaemon(cmd);
    if (spawnResult && spawnResult.ok === false) {
      throw new CodexVaultError(
        spawnResult.code ?? 'daemon-stop-failed',
        spawnResult.message ?? 'codex app-server daemon stop failed',
      );
    }
    return {
      stopped: true,
      codexHome: targetHome,
      pid: found.pid,
      attached: 0,
    };
  } finally {
    restartingHomes.delete(targetHome);
  }
}
