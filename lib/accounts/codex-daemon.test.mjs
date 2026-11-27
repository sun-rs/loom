import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CODEX_DAEMON_RESTART_CMD,
  parsePidFile,
  splitExe,
  isManagedDaemon,
  isCodexClient,
  findCodexDaemon,
  countCodexClients,
  stopCodexDaemon,
  restartCodexDaemon,
  keepCodexDaemonCurrent,
  cleanStaleCodexDaemonFiles,
} from './codex-vault/codex-daemon.mjs';
import { CodexVaultError } from './codex-vault/errors.mjs';

function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'loom-codex-daemon-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const codexHome = join(home, '.loom', 'codex-home');
  const otherCodexHome = join(home, '.codex');
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  mkdirSync(otherCodexHome, { recursive: true, mode: 0o700 });
  return { root, home, codexHome, otherCodexHome, env: { HOME: home } };
}

test('parsePidFile parses bare integer and JSON PidRecord and rejects invalid input', () => {
  assert.equal(parsePidFile('42424\n'), 42424);
  assert.equal(parsePidFile(JSON.stringify({ pid: 98765, startedAt: '2026-11-27T00:00:00Z' })), 98765);
  assert.equal(parsePidFile('0'), null);
  assert.equal(parsePidFile('-5'), null);
  assert.equal(parsePidFile('{"pid": 0}'), null);
  assert.equal(parsePidFile('not-a-pid'), null);
  assert.equal(parsePidFile(''), null);
});

test('isManagedDaemon and isCodexClient match Magpie codex_daemon.go rules', () => {
  assert.equal(CODEX_DAEMON_RESTART_CMD, 'codex app-server daemon restart');
  assert.equal(isManagedDaemon('/opt/homebrew/bin/codex app-server --managed-daemon'), true);
  assert.equal(isManagedDaemon('codex -c features.memories=false app-server --managed-daemon=true'), true);
  assert.equal(isManagedDaemon('"C:\\Program Files\\Codex\\codex.exe" app-server --managed-daemon'), true);
  assert.equal(isManagedDaemon('codex app-server daemon pid-update-loop'), false);
  assert.equal(isManagedDaemon('/Applications/ChatGPT.app/Contents/MacOS/codex app-server --analytics-default-enabled'), false);
  assert.equal(isManagedDaemon('node script.mjs app-server --managed-daemon'), false);

  assert.equal(isCodexClient('/opt/homebrew/bin/codex --no-alt-screen'), true);
  assert.equal(isCodexClient('codex app-server proxy'), true);
  assert.equal(isCodexClient('codex app-server --managed-daemon'), false);
  assert.equal(isCodexClient('codex app-server daemon restart'), false);
  assert.equal(isCodexClient('codex mcp-server'), false);
  assert.equal(isCodexClient('codex exec-server'), false);
  assert.equal(isCodexClient('/Applications/ChatGPT.app/Contents/MacOS/codex'), false);
  assert.equal(isCodexClient('/Users/me/.vscode/extensions/openai.codex/bin/codex'), false);

  assert.deepEqual(splitExe('"C:\\Program Files\\codex.exe" app-server'), {
    exe: 'C:\\Program Files\\codex.exe',
    rest: ' app-server',
  });
});

test('findCodexDaemon discovers PID from app-server-daemon & app-server-control and isolates target CODEX_HOME', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  const controlDir = join(sb.codexHome, 'app-server-control');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(daemonDir, 'app-server.pid'), JSON.stringify({ pid: 22222 }), { mode: 0o600 });
  writeFileSync(join(controlDir, 'app-server-control.sock'), 'sock', { mode: 0o600 });

  const processes = [
    { pid: 11111, args: '/usr/local/bin/codex app-server --managed-daemon' },
    { pid: 22222, args: '/usr/local/bin/codex app-server --managed-daemon' },
    { pid: 33333, args: '/usr/local/bin/codex --no-alt-screen' },
  ];
  const homeByPid = new Map([
    [11111, sb.otherCodexHome],
    [22222, sb.codexHome],
    [33333, sb.codexHome],
  ]);

  const found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes,
    processCodexHome: pid => homeByPid.get(pid) ?? null,
    isPidAlive: pid => pid === 11111 || pid === 22222,
  });

  assert.equal(found.pid, 22222);
  assert.equal(found.alive, true);
  assert.equal(found.socketFiles.length, 1);

  // When processCodexHome is unavailable (e.g., macOS), NEVER pick an unrelated PID not in target CODEX_HOME's PID files.
  const isolated = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: [{ pid: 99999, args: '/usr/local/bin/codex app-server --managed-daemon' }],
    processCodexHome: () => null,
    isPidAlive: pid => pid === 99999,
  });
  assert.equal(isolated.pid, null);
  assert.equal(isolated.alive, false);

  assert.equal(countCodexClients(processes, sb.codexHome, {
    processCodexHome: pid => homeByPid.get(pid) ?? null,
  }), 1);
});

test('strictly forbids global ~/.codex in find/stop/restart/keepCurrent', async t => {
  const sb = makeSandbox(t);
  await assert.rejects(
    () => findCodexDaemon(sb.otherCodexHome, { env: sb.env }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );
  await assert.rejects(
    () => stopCodexDaemon(sb.otherCodexHome, { env: sb.env }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );
  await assert.rejects(
    () => restartCodexDaemon(sb.otherCodexHome, { env: sb.env }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );
  await assert.rejects(
    () => keepCodexDaemonCurrent(sb.otherCodexHome, { env: sb.env, changedAt: Date.now() }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );
});

test('stopCodexDaemon sends SIGTERM, waits for exit, never touches other CODEX_HOME PIDs, and cleans stale files', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  const controlDir = join(sb.codexHome, 'app-server-control');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  const pidPath = join(daemonDir, 'app-server.pid');
  const sockPath = join(controlDir, 'app-server-control.sock');
  const lockPath = join(daemonDir, 'app-server-startup.lock');
  writeFileSync(pidPath, '55555\n', { mode: 0o600 });
  writeFileSync(sockPath, 'sock', { mode: 0o600 });
  writeFileSync(lockPath, 'lock', { mode: 0o600 });

  const otherDaemonDir = join(sb.otherCodexHome, 'app-server-daemon');
  mkdirSync(otherDaemonDir, { recursive: true, mode: 0o700 });
  const otherPidPath = join(otherDaemonDir, 'app-server.pid');
  writeFileSync(otherPidPath, '66666\n', { mode: 0o600 });

  const signals = [];
  let aliveChecks = 0;
  let targetAlive = true;

  const res = await stopCodexDaemon(sb.codexHome, {
    env: sb.env,
    isPidAlive: pid => {
      if (pid === 66666) return true;
      if (pid !== 55555) return false;
      aliveChecks += 1;
      if (signals.length > 0 && aliveChecks >= 3) targetAlive = false;
      return targetAlive;
    },
    sendSignal: (pid, signal) => {
      signals.push({ pid, signal });
    },
    sleep: async () => {},
    stopTimeoutMs: 500,
    pollIntervalMs: 5,
  });

  assert.equal(res.stopped, true);
  assert.equal(res.pid, 55555);
  assert.equal(res.signal, 'SIGTERM');
  assert.deepEqual(signals, [{ pid: 55555, signal: 'SIGTERM' }]);
  assert.equal(existsSync(pidPath), false);
  assert.equal(existsSync(sockPath), false);
  assert.equal(existsSync(lockPath), false);
  // Global ~/.codex PID file must remain untouched
  assert.equal(existsSync(otherPidPath), true);
});

test('restartCodexDaemon invokes injectable spawnDaemon and verifies new account', async t => {
  const sb = makeSandbox(t);
  const events = [];

  const res = await restartCodexDaemon(sb.codexHome, {
    env: sb.env,
    expectedAccount: 'acct_b',
    spawnDaemon: async ({ codexHome, args, env }) => {
      events.push({ step: 'spawn', codexHome, args, envCodexHome: env.CODEX_HOME });
      const daemonDir = join(codexHome, 'app-server-daemon');
      mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(daemonDir, 'app-server.pid'), JSON.stringify({ pid: 77777 }), { mode: 0o600 });
      return { ok: true, pid: 77777 };
    },
    isPidAlive: pid => pid === 77777,
    verifyAccount: async ({ codexHome, expectedAccount }) => {
      events.push({ step: 'verify', codexHome, expectedAccount });
      return { ok: true, accountId: expectedAccount, verified: true };
    },
    sleep: async () => {},
  });

  assert.equal(res.restarted, true);
  assert.equal(res.pid, 77777);
  assert.equal(res.verifiedAccount?.accountId, 'acct_b');
  assert.deepEqual(events.map(e => e.step), ['spawn', 'verify']);
  assert.equal(events[0].envCodexHome, sb.codexHome);
  assert.deepEqual(events[0].args, ['app-server', 'daemon', 'restart']);
});

test('keepCodexDaemonCurrent restarts behind daemon when idle and skips when attached clients exist', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  const pidFile = join(daemonDir, 'app-server.pid');
  writeFileSync(pidFile, '88888\n', { mode: 0o600 });
  const past = new Date(Date.now() - 60_000);
  utimesSync(pidFile, past, past);

  let restarts = 0;
  // Attached client -> behind=true, attached=1, restarted=false
  const withClient = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses: async () => [
      { pid: 88888, args: 'codex app-server --managed-daemon' },
      { pid: 88889, args: 'codex --no-alt-screen' },
    ],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === 88888,
    spawnDaemon: async () => { restarts += 1; return { ok: true, pid: 88890 }; },
  });
  assert.equal(withClient.behind, true);
  assert.equal(withClient.attached, 1);
  assert.equal(withClient.restarted, false);
  assert.equal(restarts, 0);

  // Idle (no attached clients) -> restarts
  const idle = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses: async () => [
      { pid: 88888, args: 'codex app-server --managed-daemon' },
    ],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === 88888 || pid === 88890,
    spawnDaemon: async () => { restarts += 1; return { ok: true, pid: 88890 }; },
  });
  assert.equal(idle.behind, true);
  assert.equal(idle.attached, 0);
  assert.equal(idle.restarted, true);
  assert.equal(restarts, 1);
});

test('cleanStaleCodexDaemonFiles cleans dead PIDs/sockets while preserving live daemon files', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  const controlDir = join(sb.codexHome, 'app-server-control');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(daemonDir, 'daemon.pid'), '44444\n', { mode: 0o600 });
  writeFileSync(join(controlDir, 'app-server-control.sock'), 'sock', { mode: 0o600 });

  // Live daemon -> does NOT throw, preserves files, reports livePids
  const live = await cleanStaleCodexDaemonFiles(sb.codexHome, {
    env: sb.env,
    isPidAlive: pid => pid === 44444,
  });
  assert.deepEqual(live.livePids, [44444]);
  assert.equal(live.cleanedStaleFiles, 0);
  assert.equal(existsSync(join(daemonDir, 'daemon.pid')), true);

  // Dead daemon -> cleans stale PID & socket
  const dead = await cleanStaleCodexDaemonFiles(sb.codexHome, {
    env: sb.env,
    isPidAlive: () => false,
  });
  assert.deepEqual(dead.livePids, []);
  assert.equal(dead.cleanedStaleFiles, 2);
  assert.equal(existsSync(join(daemonDir, 'daemon.pid')), false);
  assert.equal(existsSync(join(controlDir, 'app-server-control.sock')), false);
});
