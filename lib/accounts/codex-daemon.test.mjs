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
  daemonPids,
  findCodexDaemon,
  countCodexClients,
  stopCodexDaemon,
  stopIdleCodexDaemon,
  restartCodexDaemon,
  keepCodexDaemonCurrent,
  cleanStaleCodexDaemonFiles,
  noteLeft,
  leftOnAccount,
  createCodexDaemonTracker,
  buildCodexDaemonEnv,
  buildCodexDaemonCommand,
  readDaemonStartedAt,
  isPidFileBehind,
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

test('invariant [persistence] Codex restart fails when no live replacement daemon is observed', async t => {
  const sb = makeSandbox(t);
  await assert.rejects(() => restartCodexDaemon(sb.codexHome, {
    env: sb.env, spawnDaemon: async () => ({ ok: true }), readyTimeoutMs: 0,
  }), { code: 'daemon-restart-failed' });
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

// ---------------------------------------------------------------------------
// Ported Go unit tests from magpie internal/provider/codex_daemon_test.go@3b7a657
// Excluded per C41: TestFindCodexApp, TestCodexAppStale,
// TestCodexAppStaleWhileNoServerCameBack (Codex Desktop App), and
// TestCodexPIDsFindsOpenCodex (Magpie HTTP proxy relay).
// ---------------------------------------------------------------------------

test('[magpie:TestIsManagedDaemon] classifies managed daemon vs helpers/apps/other programs', () => {
  const cases = [
    ['/Users/me/.codex/packages/standalone/current/bin/codex app-server --managed-daemon --listen unix://', true],
    ['C:\\Users\\me\\.codex\\bin\\codex.exe app-server --managed-daemon=true', true],
    ['codex -c features.x=true app-server --managed-daemon', true],
    ['/Applications/ChatGPT.app/Contents/Resources/codex -c features.code_mode_host=true app-server --analytics-default-enabled', false],
    ['/Users/me/Library/Application Support/Cindy/codex-package/0.156.0/bin/codex app-server --disable plugins', false],
    ['/Users/me/.codex/packages/standalone/current/bin/codex app-server daemon pid-update-loop', false],
    ['codex app-server daemon restart', false],
    ['codex --managed-daemon', false],
    ['codex --managed-daemon app-server', false],
    ['app-server --managed-daemon', false],
    ['node /x/server.js app-server --managed-daemon', false],
    ['/x/codex-helper app-server --managed-daemon', false],
    ['', false],
  ];
  for (const [args, want] of cases) {
    assert.equal(isManagedDaemon(args), want, `isManagedDaemon(${JSON.stringify(args)})`);
  }
});

test('[magpie:TestParsePIDFile] parses bare integer and JSON PidRecord and rejects invalid values', () => {
  const cases = [
    ['4242\n', 4242],
    ['{"pid":812,"processStartTime":123,"processIdentity":"x","executableIdentity":{"digest":"d"}}', 812],
    ['', null],
    ['{}', null],
    ['not a pid', null],
    ['{"pid":-3}', null],
    ['-1', null],
  ];
  for (const [input, want] of cases) {
    assert.equal(parsePidFile(input), want, `parsePidFile(${JSON.stringify(input)})`);
  }
});

test('[magpie:TestFindCodexDaemon] selects daemon by PID file and CODEX_HOME with C33 strict isolation', async t => {
  const sb = makeSandbox(t);
  const homes = new Map();
  const processCodexHome = pid => homes.get(pid) ?? null;
  const chatgpt = { pid: 10, args: '/Applications/ChatGPT.app/Contents/Resources/codex app-server --analytics-default-enabled' };
  const helper = { pid: 11, args: '/x/codex app-server daemon pid-update-loop' };

  const basePs = [chatgpt, helper];
  let found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: basePs,
    processCodexHome,
    isPidAlive: () => true,
  });
  assert.equal(found.pid, null);

  const ps = [
    ...basePs,
    { pid: 20, args: '/x/codex app-server --managed-daemon' },
    { pid: 30, args: '/y/codex app-server --managed-daemon' },
  ];

  // C33 D1=B: when no PID file exists and processCodexHome is unknown, do NOT blindly guess pid 20
  found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: ps,
    processCodexHome,
    isPidAlive: () => true,
  });
  assert.equal(found.pid, null);

  // PID file of this home names the one that is its (30)
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(daemonDir, 'app-server.pid'), '{"pid":30}', { mode: 0o600 });
  assert.deepEqual(await daemonPids(sb.codexHome), [30]);
  found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: ps,
    processCodexHome,
    isPidAlive: () => true,
  });
  assert.equal(found.pid, 30);

  // One known to run for another CODEX_HOME is excluded; trailing slash matches target home
  homes.set(30, '/elsewhere/.codex');
  homes.set(20, `${sb.codexHome}/`);
  found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: ps,
    processCodexHome,
    isPidAlive: () => true,
  });
  assert.equal(found.pid, 20);

  // All running daemons belong to other homes -> null
  homes.set(20, '/elsewhere/too');
  found = await findCodexDaemon(sb.codexHome, {
    env: sb.env,
    processes: ps,
    processCodexHome,
    isPidAlive: () => true,
  });
  assert.equal(found.pid, null);
});

test('[magpie:TestCodexDaemonStale] tracks stale daemon across switches, restarts, list errors, and dismiss', async t => {
  const sb = makeSandbox(t);
  let daemonPid = 0;
  let noAccount = false;

  const tracker = createCodexDaemonTracker({
    codexHome: sb.codexHome,
    env: sb.env,
    listProcesses: async () => {
      if (daemonPid === -1) throw new Error('no ps');
      if (daemonPid === 0) return [{ pid: 7, args: 'codex app-server' }];
      return [
        { pid: 7, args: 'codex app-server' },
        { pid: daemonPid, args: 'codex app-server --managed-daemon' },
      ];
    },
    processCodexHome: pid => (pid === daemonPid && daemonPid > 0 ? sb.codexHome : null),
    isPidAlive: pid => pid === daemonPid && daemonPid > 0,
    codexNoAccount: () => noAccount,
  });

  // No daemon running: nothing to say
  await tracker.noteCodexSwitch('a@x', 'b@x');
  assert.equal(await tracker.getCodexDaemonStale(), '');

  // One running when account changes stays on the one before
  daemonPid = 50;
  await tracker.noteCodexSwitch('a@x', 'b@x');
  assert.equal(await tracker.getCodexDaemonStale(), 'a@x');

  // Still on a@x after another switch to a third account
  await tracker.noteCodexSwitch('b@x', 'c@x');
  assert.equal(await tracker.getCodexDaemonStale(), 'a@x');

  // Switched back to the one it started on (case-insensitive): right again
  await tracker.noteCodexSwitch('c@x', 'A@x');
  assert.equal(await tracker.getCodexDaemonStale(), '');

  // Restarted since: a new process which read the new sign-in
  await tracker.noteCodexSwitch('a@x', 'b@x');
  daemonPid = 51;
  tracker.resetCheckTimestamp();
  assert.equal(await tracker.getCodexDaemonStale(), '');

  // List failing says nothing about it: what was known stays
  await tracker.noteCodexSwitch('b@x', 'a@x');
  daemonPid = -1;
  tracker.resetCheckTimestamp();
  assert.equal(await tracker.getCodexDaemonStale(), 'b@x');

  // codexNoAccount suppresses stale account reporting
  noAccount = true;
  assert.equal(await tracker.getCodexDaemonStale(), '');
  noAccount = false;
  assert.equal(await tracker.getCodexDaemonStale(), 'b@x');

  // Dismiss clears stale state
  tracker.dismissCodexDaemon();
  assert.equal(await tracker.getCodexDaemonStale(), '');

  // Pure unit checks for noteLeft and leftOnAccount
  assert.deepEqual(noteLeft({ pid: 50, user: 'a@x' }, 0, 'a@x', 'b@x'), { pid: 0, user: '' });
  assert.deepEqual(noteLeft({ pid: 50, user: 'a@x' }, 50, 'b@x', 'A@x'), { pid: 0, user: '' });
  assert.deepEqual(noteLeft({ pid: 50, user: 'a@x' }, 51, 'b@x', 'c@x'), { pid: 51, user: 'b@x' });
  assert.equal(leftOnAccount('a@x', { codexNoAccount: true }), '');
  assert.equal(leftOnAccount('a@x', { codexNoAccount: false }), 'a@x');
});

test('[magpie:TestRestartCodexDaemon] passes login shell proxy, CODEX_HOME, stdin ignore, and clears stale tracker', async t => {
  const sb = makeSandbox(t);
  let daemonPid = 50;
  const tracker = createCodexDaemonTracker({
    codexHome: sb.codexHome,
    env: sb.env,
    listProcesses: async () => [{ pid: daemonPid, args: 'codex app-server --managed-daemon' }],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
  });
  await tracker.noteCodexSwitch('a@x', 'b@x');
  assert.equal(await tracker.getCodexDaemonStale(), 'a@x');

  let captured = null;
  const res = await restartCodexDaemon(sb.codexHome, {
    env: { ...sb.env, HTTPS_PROXY: '' },
    platform: 'darwin',
    daemonLoginEnv: key => (key === 'HTTPS_PROXY' ? 'http://127.0.0.1:7890' : ''),
    daemonLoginPath: () => '',
    tracker,
    spawnDaemon: async opts => {
      captured = opts;
      daemonPid = 51;
      return { ok: true, pid: 51 };
    },
    isPidAlive: pid => pid === 51,
  });

  assert.equal(res.restarted, true);
  assert.deepEqual(captured.args, ['app-server', 'daemon', 'restart']);
  assert.equal(captured.env.CODEX_HOME, sb.codexHome);
  assert.equal(captured.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.deepEqual(captured.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(await tracker.getCodexDaemonStale(), '');
});

test('[magpie:TestRestartCodexDaemonFails] preserves stale tracker on restart failure and errors when codex binary missing', async t => {
  const sb = makeSandbox(t);
  const tracker = createCodexDaemonTracker({
    codexHome: sb.codexHome,
    env: sb.env,
    listProcesses: async () => [{ pid: 50, args: 'codex app-server --managed-daemon' }],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === 50,
  });
  await tracker.noteCodexSwitch('a@x', 'b@x');

  await assert.rejects(
    () => restartCodexDaemon(sb.codexHome, {
      env: sb.env,
      tracker,
      spawnDaemon: async () => ({
        ok: false,
        code: 'daemon-restart-failed',
        message: 'codex app-server daemon restart: Error: background server socket is stale or unreachable',
      }),
    }),
    err => err instanceof CodexVaultError && /stale or unreachable/.test(err.message),
  );
  // A failed restart must NOT forget the stale daemon
  assert.equal(await tracker.getCodexDaemonStale(), 'a@x');

  // Missing codex binary -> error
  await assert.rejects(
    () => restartCodexDaemon(sb.codexHome, { env: sb.env, codexBinary: '' }),
    err => err instanceof CodexVaultError && err.code === 'codex-binary-missing',
  );
});

test('[magpie:TestSwitchLoginNotesCodexDaemon] no-op switch to same account does not mark stale; switching to another does', async t => {
  const sb = makeSandbox(t);
  const tracker = createCodexDaemonTracker({
    codexHome: sb.codexHome,
    env: sb.env,
    listProcesses: async () => [{ pid: 50, args: 'codex app-server --managed-daemon' }],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === 50,
  });

  await tracker.noteCodexSwitch('work@example.com', 'work@example.com');
  assert.equal(await tracker.getCodexDaemonStale(), '');

  await tracker.noteCodexSwitch('work@example.com', 'me@example.com');
  assert.equal(await tracker.getCodexDaemonStale(), 'work@example.com');
});

test('[magpie:TestIsCodexClient] matches all 19 Magpie client vs non-client command lines', () => {
  const codexWindowsAppServer = 'C:\\Users\\yeton\\AppData\\Local\\OpenAI\\Codex\\bin\\abc123\\codex.exe -c features.x=true app-server --analytics-default-enabled';
  const cases = [
    ['codex', true],
    ['/opt/homebrew/bin/codex -m gpt-6', true],
    ['codex exec hello', true],
    ['codex resume --last', true],
    ['codex app-server proxy', true],
    ['"C:\\Program Files\\Codex\\codex.exe"', true],
    ['C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe', true],
    ['/Users/me/.codex/packages/app-server-daemon/releases/0.162.0-aarch64-apple-darwin/bin/codex app-server --listen unix:///x --managed-daemon', false],
    ['codex app-server daemon pid-update-loop', false],
    ['codex app-server daemon restart', false],
    ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex -c features.code_mode_host=true app-server', false],
    ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex exec-server --remote x', false],
    ['/Users/me/.vscode/extensions/openai.chatgpt-1.0/bin/darwin-aarch64/codex app-server', false],
    ['codex mcp-server', false],
    ['"C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0\\app\\resources\\codex.exe" app-server', false],
    [codexWindowsAppServer, false],
    ['/Users/me/.codex/plugins/cache/chrome/extension-host ChatGPT for Chrome', false],
    ['/Users/me/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService', false],
    ['codex-code-mode-host', false],
    ['node /x/codex.js', false],
    ['', false],
  ];
  for (const [args, want] of cases) {
    assert.equal(isCodexClient(args), want, `isCodexClient(${JSON.stringify(args)})`);
  }
});

test('[magpie:TestKeepCodexDaemonCurrent] handles behind, attached, newer, zero changedAt, mismatched PID, and missing daemon', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  const pidPath = join(daemonDir, 'daemon.pid');

  let daemonPid = 50;
  let clients = 0;
  let restarts = 0;
  let lastSpawnHome = null;

  const listProcesses = async () => {
    if (daemonPid === 0) return [];
    const ps = [{ pid: daemonPid, args: `${sb.codexHome}/packages/app-server-daemon/releases/0.162.0/bin/codex app-server --listen unix:///x --managed-daemon` }];
    for (let i = 0; i < clients; i += 1) ps.push({ pid: 100 + i, args: 'codex' });
    return ps;
  };
  const spawnDaemon = async ({ codexHome }) => {
    restarts += 1;
    lastSpawnHome = codexHome;
    return { ok: true, pid: daemonPid };
  };

  const startedMs = Math.floor((Date.now() - 3_600_000) / 1000) * 1000;
  writeFileSync(pidPath, '{"pid":50,"processStartTime":"x"}', { mode: 0o600 });
  utimesSync(pidPath, new Date(startedMs), new Date(startedMs));

  assert.equal(await readDaemonStartedAt(sb.codexHome, 50), startedMs);
  assert.equal(await isPidFileBehind(sb.codexHome, Date.now()), true);
  // Within 1s clock slack -> NOT behind
  assert.equal(await isPidFileBehind(sb.codexHome, startedMs + 500), false);

  // Behind + idle -> restarted
  let c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, true);
  assert.equal(c.restarted, true);
  assert.equal(c.error, null);
  assert.equal(restarts, 1);
  assert.equal(lastSpawnHome, sb.codexHome);

  // Attached session -> behind, not restarted, sinceMs matches startedMs
  clients = 1;
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, true);
  assert.equal(c.restarted, false);
  assert.equal(c.attached, 1);
  assert.equal(c.sinceMs, startedMs);
  assert.equal(restarts, 1);
  clients = 0;

  // Daemon newer than change -> not behind
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: startedMs - 60_000,
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, false);
  assert.equal(restarts, 1);

  // Zero changedAt -> not behind
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: 0,
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, false);

  // PID file naming another process -> when running daemon started is unknown -> not behind
  writeFileSync(pidPath, '{"pid":51}', { mode: 0o600 });
  utimesSync(pidPath, new Date(startedMs), new Date(startedMs));
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, false);

  // No PID file -> not behind
  rmSync(pidPath);
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === daemonPid,
    spawnDaemon,
  });
  assert.equal(c.behind, false);

  // No daemon running -> not behind
  writeFileSync(pidPath, '50', { mode: 0o600 });
  utimesSync(pidPath, new Date(startedMs), new Date(startedMs));
  daemonPid = 0;
  c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: () => false,
    spawnDaemon,
  });
  assert.equal(c.behind, false);
});

test('[magpie:TestKeepCodexDaemonCurrentListsOnlyWhenBehind] skips listProcesses when no PID file is behind', async t => {
  const sb = makeSandbox(t);
  let lists = 0;
  const listProcesses = async () => {
    lists += 1;
    return [];
  };

  // No PID file -> 0 process list calls
  await keepCodexDaemonCurrent(sb.codexHome, { env: sb.env, changedAt: Date.now(), listProcesses });

  // PID file written after the change -> still 0 process list calls
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  const pidPath = join(daemonDir, 'daemon.pid');
  const startedMs = Math.floor((Date.now() - 3_600_000) / 1000) * 1000;
  writeFileSync(pidPath, '50', { mode: 0o600 });
  utimesSync(pidPath, new Date(startedMs), new Date(startedMs));
  await keepCodexDaemonCurrent(sb.codexHome, { env: sb.env, changedAt: startedMs - 60_000, listProcesses });
  assert.equal(lists, 0);

  // PID file written before the change -> 1 process list call
  await keepCodexDaemonCurrent(sb.codexHome, { env: sb.env, changedAt: Date.now(), listProcesses });
  assert.equal(lists, 1);
});

test('[magpie:TestKeepCodexDaemonCurrentFails] reports error without marking restarted on failure', async t => {
  const sb = makeSandbox(t);
  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  const pidPath = join(daemonDir, 'daemon.pid');
  writeFileSync(pidPath, '50', { mode: 0o600 });
  const past = new Date(Date.now() - 3_600_000);
  utimesSync(pidPath, past, past);

  const c = await keepCodexDaemonCurrent(sb.codexHome, {
    env: sb.env,
    changedAt: Date.now(),
    listProcesses: async () => [{ pid: 50, args: 'codex app-server --managed-daemon' }],
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => pid === 50,
    spawnDaemon: async () => ({ ok: false, code: 'daemon-restart-failed', message: 'boom' }),
  });
  assert.equal(c.behind, true);
  assert.equal(c.restarted, false);
  assert.ok(c.error instanceof Error);
});

test('[magpie:TestCodexDaemonEnvIsTheTerminals] merges login shell proxy set and PATH and leaves original when empty', () => {
  const login = { https_proxy: 'http://127.0.0.1:7890', NO_PROXY: 'localhost' };
  const got = buildCodexDaemonEnv(
    { HOME: '/home/u', PATH: '/usr/bin', no_proxy: '*', LANG: 'C' },
    {
      platform: 'darwin',
      daemonLoginEnv: key => login[key] ?? '',
      daemonLoginPath: () => '/home/u/.local/bin:/usr/bin',
    },
  );
  assert.deepEqual(got, {
    HOME: '/home/u',
    LANG: 'C',
    PATH: '/home/u/.local/bin:/usr/bin',
    https_proxy: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost',
  });

  // Login shell with no proxy and no PATH preserves existing env
  const preserved = buildCodexDaemonEnv(
    { PATH: '/usr/bin', HTTPS_PROXY: 'http://p:1' },
    {
      platform: 'linux',
      daemonLoginEnv: () => '',
      daemonLoginPath: () => '',
    },
  );
  assert.deepEqual(preserved, { PATH: '/usr/bin', HTTPS_PROXY: 'http://p:1' });

  // Windows returns original env untouched
  const win = buildCodexDaemonEnv(
    { PATH: 'C:\\Windows', HTTPS_PROXY: 'http://p:1' },
    {
      platform: 'win32',
      daemonLoginEnv: () => 'http://ignored:9',
      daemonLoginPath: () => '/ignored',
    },
  );
  assert.deepEqual(win, { PATH: 'C:\\Windows', HTTPS_PROXY: 'http://p:1' });
});

test('[magpie:codexDaemonCommand] builds command with CODEX_HOME override and stdin ignore', t => {
  const sb = makeSandbox(t);
  const cmd = buildCodexDaemonCommand(sb.codexHome, 'restart', {
    env: { ...sb.env, CODEX_HOME: '/wrong/home', LANG: 'C' },
    codexBinary: '/opt/bin/codex',
    platform: 'darwin',
    daemonLoginEnv: () => '',
    daemonLoginPath: () => '',
  });
  assert.equal(cmd.codexBinary, '/opt/bin/codex');
  assert.deepEqual(cmd.args, ['app-server', 'daemon', 'restart']);
  assert.equal(cmd.env.CODEX_HOME, sb.codexHome);
  assert.deepEqual(cmd.stdio, ['ignore', 'pipe', 'pipe']);
});

test('[magpie:TestStopIdleCodexDaemon] stops idle daemon via daemon stop and skips when clients attached or absent', async t => {
  const sb = makeSandbox(t);
  let daemon = true;
  let clients = 0;
  const calls = [];

  const listProcesses = async () => {
    const ps = [];
    if (daemon) {
      ps.push({ pid: 50, args: `${sb.codexHome}/packages/app-server-daemon/releases/0.162.0/bin/codex app-server --listen unix:///x --managed-daemon` });
    }
    for (let i = 0; i < clients; i += 1) {
      ps.push({ pid: 100 + i, args: 'codex' });
    }
    return ps;
  };
  const spawnDaemon = async ({ args, env }) => {
    calls.push({ args, codexHome: env.CODEX_HOME });
    return { ok: true };
  };

  // Idle daemon -> stops
  let res = await stopIdleCodexDaemon(sb.codexHome, {
    env: sb.env,
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => daemon && pid === 50,
    spawnDaemon,
  });
  assert.equal(res.stopped, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['app-server', 'daemon', 'stop']);
  assert.equal(calls[0].codexHome, sb.codexHome);

  // Attached session -> does not stop
  clients = 1;
  res = await stopIdleCodexDaemon(sb.codexHome, {
    env: sb.env,
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: pid => daemon && pid === 50,
    spawnDaemon,
  });
  assert.equal(res.stopped, false);
  assert.equal(calls.length, 1);

  // No daemon -> does not stop
  clients = 0;
  daemon = false;
  res = await stopIdleCodexDaemon(sb.codexHome, {
    env: sb.env,
    listProcesses,
    processCodexHome: () => sb.codexHome,
    isPidAlive: () => false,
    spawnDaemon,
  });
  assert.equal(res.stopped, false);
  assert.equal(calls.length, 1);
});
