import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { mkdtempSync, spawn } from '../fixtures/test-process.mjs';
import {
  CODEX_DAEMON_POLL_EVERY_MS,
  createCodexDaemonWatcher,
  createCodexHotswapCoordinator,
  formatCodexDaemonNotice,
  nextCodexDaemonPollMs,
} from './codex-hotswap.mjs';
import { CODEX_DAEMON_RESTART_CMD } from '../lib/accounts/codex-vault/codex-daemon.mjs';
import { codexConfiguration } from './codex-launch.mjs';
import { createSupervisor } from './supervisor.mjs';

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function makeTempCodexHome(t, account = 'acct-a') {
  const dir = mkdtempSync(join(tmpdir(), 'loom-codex-hotswap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessionsDir = join(dir, 'sessions', '2026', '11', '27');
  mkdirSync(sessionsDir, { recursive: true });
  const rolloutPath = join(sessionsDir, 'rollout-2026-11-27-thread-1.jsonl');
  const historyPath = join(dir, 'history.jsonl');
  const sqlitePath = join(dir, 'state_5.sqlite');
  writeFileSync(rolloutPath, '{"type":"session_meta","threadId":"thread-1"}\n');
  writeFileSync(historyPath, '{"ts":1,"text":"hello"}\n');
  writeFileSync(sqlitePath, Buffer.from('SQLite format 3\0placeholder-bytes-for-immutability'));
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ account, token: `tok-${account}` }));
  return { dir, rolloutPath, historyPath, sqlitePath };
}

test('multi-worker drain enforces exact event order, resumes same threadIds, and delivers queued messages in order', async t => {
  const { dir: codexHome, rolloutPath, historyPath, sqlitePath } = makeTempCodexHome(t, 'acct-a');
  const beforeHashes = {
    rollout: sha256File(rolloutPath),
    history: sha256File(historyPath),
    sqlite: sha256File(sqlitePath),
  };

  const timeline = [];
  const phases = [];
  const workers = [
    { addr: 'oar-w1', cli: 'codex', backend: 'headless', codexHome, sessionId: 'thread-1', threadId: 'thread-1', cwd: '/tmp/w1', model: 'gpt-5.4', effort: 'high', rolloutPath, busy: false, running: true },
    { addr: 'oar-w2', cli: 'codex', backend: 'headless', codexHome, sessionId: 'thread-2', threadId: 'thread-2', cwd: '/tmp/w2', model: 'gpt-5.4', effort: 'high', rolloutPath, busy: true, running: true },
  ];
  let deliveriesPaused = false;
  const queuedDuringDrain = [];
  const deliveredAfterResume = [];

  const sendMessage = (addr, text) => {
    if (deliveriesPaused) {
      queuedDuringDrain.push({ addr, text });
      return 'queued';
    }
    deliveredAfterResume.push({ addr, text });
    return 'delivered';
  };

  let stopCount = 0;
  let currentAccount = 'acct-a';
  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => workers.map(w => ({ ...w })),
    isSessionBusy: async session => workers.find(w => w.addr === session.addr).busy,
    pauseDeliveries: async () => {
      deliveriesPaused = true;
      timeline.push('pause-deliveries');
      // Simulate new messages arriving during drain
      assert.equal(sendMessage('oar-w1', 'msg-1'), 'queued');
      assert.equal(sendMessage('oar-w2', 'msg-2'), 'queued');
      // Complete worker 2's in-flight turn shortly after drain starts
      setTimeout(() => {
        workers[1].busy = false;
        timeline.push('turn-finished');
      }, 30);
    },
    resumeDeliveries: async () => {
      deliveriesPaused = false;
      timeline.push('resume-deliveries');
      while (queuedDuringDrain.length) {
        const msg = queuedDuringDrain.shift();
        sendMessage(msg.addr, msg.text);
      }
    },
    stopSessionProcess: async session => {
      const w = workers.find(item => item.addr === session.addr);
      w.running = false;
      stopCount += 1;
      timeline.push(`stopped:${session.addr}`);
      if (stopCount === workers.length) timeline.push('all-stopped');
    },
    swapAuth: async ({ codexHome: home, targetAccount }) => {
      assert.equal(workers.every(w => !w.running), true, 'all workers must be stopped before swapAuth');
      timeline.push('swapAuth');
      const prev = currentAccount;
      currentAccount = targetAccount;
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ account: targetAccount, token: `tok-${targetAccount}` }));
      return { ok: true, fromAccount: prev, toAccount: targetAccount };
    },
    restartSessionWithResume: async session => {
      const w = workers.find(item => item.addr === session.addr);
      w.running = true;
      timeline.push(`resumed:${session.addr}:${session.threadId}`);
      return { addr: session.addr, sessionId: session.sessionId, threadId: session.threadId };
    },
    onPhase: event => phases.push(event.phase),
    pollIntervalMs: 10,
    drainTimeoutMs: 2_000,
  });

  const result = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  assert.equal(result.ok, true);
  assert.equal(result.switched, true);
  assert.equal(result.fromAccount, 'acct-a');
  assert.equal(result.toAccount, 'acct-b');
  assert.equal(result.sessionsUntouched, true);
  assert.deepEqual(result.drainedSessions.map(s => s.addr), ['oar-w1', 'oar-w2']);
  assert.deepEqual(result.resumedSessions.map(s => s.threadId), ['thread-1', 'thread-2']);
  assert.deepEqual(result.failedSessions, []);
  assert.equal(result.error, null);

  // Strict sequence: pause < turn-finished < all-stopped < swapAuth < resumed < resume-deliveries
  const idx = label => timeline.indexOf(label);
  assert.ok(idx('pause-deliveries') < idx('turn-finished'));
  assert.ok(idx('turn-finished') < idx('all-stopped'));
  assert.ok(idx('all-stopped') < idx('swapAuth'));
  assert.ok(idx('swapAuth') < idx('resumed:oar-w1:thread-1'));
  assert.ok(idx('swapAuth') < idx('resumed:oar-w2:thread-2'));
  assert.ok(idx('resumed:oar-w2:thread-2') < idx('resume-deliveries'));

  assert.deepEqual(phases, ['checking', 'draining', 'stopping-daemon', 'swapping', 'restarting-daemon', 'reconnecting', 'completed']);
  assert.deepEqual(deliveredAfterResume, [
    { addr: 'oar-w1', text: 'msg-1' },
    { addr: 'oar-w2', text: 'msg-2' },
  ]);

  // History files byte-for-byte unchanged
  assert.equal(sha256File(rolloutPath), beforeHashes.rollout);
  assert.equal(sha256File(historyPath), beforeHashes.history);
  assert.equal(sha256File(sqlitePath), beforeHashes.sqlite);
});

test('C38 daemon-restart: live TUI + busy Headless keeps TUI alive, enforces strict order, preserves sessions/ SHA-256 and A->B->A refresh_token', async t => {
  const { dir: codexHome, rolloutPath } = makeTempCodexHome(t, 'acct-a');
  const sessionHashBefore = sha256File(rolloutPath);
  const modelsCachePath = join(codexHome, 'models_cache.json');
  writeFileSync(modelsCachePath, JSON.stringify({ models: ['gpt-5'] }));

  const events = [];
  const stoppedAddrs = [];
  const vaultTokens = new Map([
    ['acct-a', 'rt_a_v1'],
    ['acct-b', 'rt_b_v1'],
  ]);
  let liveAccount = 'acct-a';
  let liveRefreshToken = 'rt_a_rotated_by_live_daemon';
  let headlessBusy = true;

  setTimeout(() => {
    headlessBusy = false;
    events.push('turn-finished');
  }, 20);

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [
      { addr: 'hc-tui-1', cli: 'codex', backend: 'tui', tui: true, daemonAttached: true, codexHome, sessionId: 'thread-tui' },
      { addr: 'unattached-tui', cli: 'codex', backend: 'tui', daemonAttached: false, codexHome },
      { addr: 'oar-w1', cli: 'codex', backend: 'headless', codexHome, sessionId: 'thread-1' },
    ],
    isSessionBusy: async session => (session.addr === 'oar-w1' ? headlessBusy : false),
    pauseDeliveries: async () => { events.push('deliveries-paused'); },
    resumeDeliveries: async () => { events.push('deliveries-resumed'); },
    stopDaemon: async () => {
      events.push('daemon-stopped');
      return { stopped: true, pid: 10001 };
    },
    stopSessionProcess: async session => {
      stoppedAddrs.push(session.addr);
      events.push(`session-stopped:${session.addr}`);
    },
    swapAuth: async ({ targetAccount }) => {
      // C32 write-back old token -> swap in new -> clear models_cache.json
      vaultTokens.set(liveAccount, liveRefreshToken);
      const fromAccount = liveAccount;
      liveAccount = targetAccount;
      liveRefreshToken = vaultTokens.get(targetAccount);
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ account: liveAccount, refresh_token: liveRefreshToken }), { mode: 0o600 });
      rmSync(modelsCachePath, { force: true });
      events.push('swap-auth');
      return { ok: true, fromAccount, toAccount: targetAccount };
    },
    restartDaemon: async ({ targetAccount }) => {
      events.push('daemon-restarted');
      return { restarted: true, pid: 10002, verifiedAccount: { accountId: targetAccount, verified: true } };
    },
    verifyAccount: async ({ targetAccount }) => {
      events.push('account-verified');
      return { ok: true, accountId: targetAccount, verified: true };
    },
    restartSessionWithResume: async session => {
      events.push(`session-resumed:${session.addr}`);
      return { addr: session.addr, sessionId: session.sessionId, threadId: session.threadId };
    },
    pollIntervalMs: 5,
  });

  const resAB = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  assert.equal(resAB.ok, true);
  assert.equal(resAB.switched, true);
  assert.equal(resAB.mode, 'daemon-restart');
  assert.equal(resAB.tuiKeptAlive, true);
  assert.equal(resAB.daemonRestarted, true);
  assert.equal(resAB.sessionsUntouched, true);
  assert.equal(resAB.verifiedAccount?.accountId, 'acct-b');
  assert.deepEqual(resAB.reconnectedTuiSessions.map(s => s.addr), ['hc-tui-1']);
  // TUI must NEVER be stopped/killed
  assert.equal(stoppedAddrs.includes('hc-tui-1'), false);
  assert.equal(stoppedAddrs.includes('unattached-tui'), false);
  // models_cache.json cleared
  assert.equal(existsSync(modelsCachePath), false);

  // Strict ordering invariant: turn-finished < daemon-stopped < swap-auth < daemon-restarted < account-verified < deliveries-resumed
  const idx = name => events.indexOf(name);
  assert.ok(idx('turn-finished') >= 0);
  assert.ok(idx('turn-finished') < idx('daemon-stopped'), `events: ${events.join(' -> ')}`);
  assert.ok(idx('daemon-stopped') < idx('swap-auth'), `events: ${events.join(' -> ')}`);
  assert.ok(idx('swap-auth') < idx('daemon-restarted'), `events: ${events.join(' -> ')}`);
  assert.ok(idx('daemon-restarted') < idx('account-verified'), `events: ${events.join(' -> ')}`);
  assert.ok(idx('account-verified') < idx('deliveries-resumed'), `events: ${events.join(' -> ')}`);

  // Switch back B -> A and confirm rotated refresh_token for A was preserved (zero refresh_token_reused)
  const resBA = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-a' });
  assert.equal(resBA.ok, true);
  assert.equal(liveRefreshToken, 'rt_a_rotated_by_live_daemon');
  assert.equal(sha256File(rolloutPath), sessionHashBefore);
});

test('drain timeout aborts without stopping processes or swapping auth, and resumes deliveries', async t => {
  const { dir: codexHome } = makeTempCodexHome(t);
  let paused = false;
  let resumeCalls = 0;
  let stopCalls = 0;
  let swapCalls = 0;

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [
      { addr: 'oar-busy', cli: 'codex', backend: 'headless', codexHome, sessionId: 'thread-busy' },
    ],
    isSessionBusy: async () => true,
    pauseDeliveries: async () => { paused = true; },
    resumeDeliveries: async () => { paused = false; resumeCalls += 1; },
    stopSessionProcess: async () => { stopCalls += 1; },
    restartSessionWithResume: async () => {},
    swapAuth: async () => { swapCalls += 1; return { ok: true }; },
    pollIntervalMs: 10,
    drainTimeoutMs: 40,
  });

  const result = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  assert.equal(result.ok, false);
  assert.equal(result.switched, false);
  assert.equal(result.sessionsUntouched, true);
  assert.equal(result.error?.code, 'drain-timeout');
  assert.equal(paused, false);
  assert.equal(resumeCalls, 1);
  assert.equal(stopCalls, 0);
  assert.equal(swapCalls, 0);
});

test('swapAuth failure rolls back stopped sessions, restarts daemon for TUI recovery, and releases delivery gate', async t => {
  const { dir: codexHome } = makeTempCodexHome(t);
  let paused = false;
  const restarted = [];
  let daemonRollbackCalled = false;

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [
      { addr: 'hc-tui-1', cli: 'codex', backend: 'tui', tui: true, codexHome, sessionId: 'thread-tui' },
      { addr: 'oar-w1', cli: 'codex', backend: 'headless', codexHome, sessionId: 'thread-1' },
    ],
    isSessionBusy: async () => false,
    pauseDeliveries: async () => { paused = true; },
    resumeDeliveries: async () => { paused = false; },
    stopDaemon: async () => ({ stopped: true, pid: 1234 }),
    restartDaemon: async ({ rollback }) => {
      if (rollback) daemonRollbackCalled = true;
      return { restarted: true, pid: 1235 };
    },
    stopSessionProcess: async () => {},
    swapAuth: async () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    },
    restartSessionWithResume: async (session, opts) => {
      restarted.push({ addr: session.addr, rollback: opts.rollback });
      return { addr: session.addr, sessionId: session.sessionId };
    },
  });

  const result = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  assert.equal(result.ok, false);
  assert.equal(result.switched, false);
  assert.equal(result.tuiKeptAlive, true);
  assert.equal(result.daemonRestarted, true);
  assert.equal(daemonRollbackCalled, true);
  assert.equal(result.error?.code, 'ENOSPC');
  assert.equal(paused, false);
  assert.deepEqual(restarted, [{ addr: 'oar-w1', rollback: true }]);
  assert.equal(result.resumedSessions.length, 1);
});

test('concurrent switchCodexAccount on same CODEX_HOME returns switch-in-progress', async t => {
  const { dir: codexHome } = makeTempCodexHome(t);
  let releaseSwap;
  const swapGate = new Promise(resolve => { releaseSwap = resolve; });

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [],
    isSessionBusy: async () => false,
    pauseDeliveries: async () => {},
    resumeDeliveries: async () => {},
    stopSessionProcess: async () => {},
    restartSessionWithResume: async () => {},
    swapAuth: async ({ targetAccount }) => {
      await swapGate;
      return { ok: true, fromAccount: 'acct-a', toAccount: targetAccount };
    },
  });

  const first = coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  const second = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-c' });
  assert.equal(second.ok, false);
  assert.equal(second.switched, false);
  assert.equal(second.sessionsUntouched, true);
  assert.equal(second.error?.code, 'switch-in-progress');

  releaseSwap();
  const firstResult = await first;
  assert.equal(firstResult.ok, true);
  assert.equal(firstResult.toAccount, 'acct-b');
});

test('partial resume failure is reported honestly in resumedSessions and failedSessions', async t => {
  const { dir: codexHome } = makeTempCodexHome(t);
  let resumedDeliveries = false;

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [
      { addr: 'oar-ok', cli: 'codex', backend: 'headless', codexHome, sessionId: 't-ok' },
      { addr: 'oar-bad', cli: 'codex', backend: 'headless', codexHome, sessionId: 't-bad' },
    ],
    isSessionBusy: async () => false,
    pauseDeliveries: async () => {},
    resumeDeliveries: async () => { resumedDeliveries = true; },
    stopSessionProcess: async () => {},
    swapAuth: async ({ targetAccount }) => ({ ok: true, fromAccount: 'acct-a', toAccount: targetAccount }),
    restartSessionWithResume: async session => {
      if (session.addr === 'oar-bad') throw new Error('resume rejected by server');
      return { addr: session.addr, sessionId: session.sessionId };
    },
  });

  const result = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  assert.equal(result.ok, false);
  assert.equal(result.switched, true);
  assert.equal(result.resumedSessions.length, 1);
  assert.equal(result.resumedSessions[0].addr, 'oar-ok');
  assert.equal(result.failedSessions.length, 1);
  assert.equal(result.failedSessions[0].addr, 'oar-bad');
  assert.match(result.failedSessions[0].error, /resume rejected/);
  assert.equal(resumedDeliveries, true);
});

test('refuses to operate on global ~/.codex', async () => {
  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => { throw new Error('should not list sessions'); },
    isSessionBusy: async () => false,
    pauseDeliveries: async () => {},
    resumeDeliveries: async () => {},
    stopSessionProcess: async () => {},
    restartSessionWithResume: async () => {},
    swapAuth: async () => ({ ok: true }),
  });

  const result = await coordinator.switchCodexAccount({ codexHome: join(homedir(), '.codex'), targetAccount: 'acct-b' });
  assert.equal(result.ok, false);
  assert.equal(result.switched, false);
  assert.equal(result.sessionsUntouched, true);
  assert.equal(result.error?.code, 'forbidden-global-codex-home');
});

test('end-to-end fake app-server stdio subprocess hotswap: exit -> swap auth.json -> restart -> thread/resume', async t => {
  const { dir: codexHome, rolloutPath, sqlitePath } = makeTempCodexHome(t, 'acct-a');
  const beforeRolloutHash = sha256File(rolloutPath);
  const beforeSqliteHash = sha256File(sqlitePath);

  // Local fake codex app-server script (no real CLI, no real credentials)
  const fakeBin = join(codexHome, 'fake-codex-app-server.mjs');
  writeFileSync(fakeBin, `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const codexHome = process.env.CODEX_HOME;
const auth = JSON.parse(readFileSync(join(codexHome, 'auth.json'), 'utf8'));
let threadCounter = 0;
const rl = createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { userAgent: 'codex/0.1.0-fake', codexHome, account: auth.account } });
  } else if (msg.method === 'initialized') {
    // notification, no reply
  } else if (msg.method === 'thread/start') {
    const id = 'thr-' + (++threadCounter) + '-' + process.pid;
    send({ id: msg.id, result: { thread: { id, path: join(codexHome, 'sessions', '2026', '11', '27', 'rollout-2026-11-27-thread-1.jsonl') }, model: 'gpt-5.4', reasoningEffort: 'high', account: auth.account } });
  } else if (msg.method === 'thread/resume') {
    send({ id: msg.id, result: { thread: { id: msg.params.threadId, path: join(codexHome, 'sessions', '2026', '11', '27', 'rollout-2026-11-27-thread-1.jsonl') }, model: 'gpt-5.4', reasoningEffort: 'high', account: auth.account } });
  } else if (msg.method === 'turn/start') {
    const turnId = 'turn-' + msg.id;
    const delayMs = msg.params?.delayMs ?? 0;
    send({ id: msg.id, result: { turn: { id: turnId }, account: auth.account } });
    send({ method: 'turn/started', params: { threadId: msg.params.threadId, turn: { id: turnId } } });
    setTimeout(() => {
      send({ method: 'turn/completed', params: { threadId: msg.params.threadId, turn: { id: turnId, status: 'completed', account: auth.account } } });
    }, delayMs);
  }
});
`);

  function spawnFakeWorker(addr, resumeThreadId = null) {
    const child = spawn(process.execPath, [fakeBin, '--no-daemon', 'app-server', '-c', 'features.memories=false', '--listen', 'stdio://'], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout });
    let nextId = 1;
    const pending = new Map();
    let busy = false;
    let exited = false;
    let exitPromise = new Promise(resolve => child.once('exit', () => { exited = true; resolve(); }));
    let turnDoneWaiters = [];

    rl.on('line', line => {
      const frame = JSON.parse(line);
      if (frame.id !== undefined && pending.has(frame.id)) {
        const resolve = pending.get(frame.id);
        pending.delete(frame.id);
        resolve(frame.result);
      } else if (frame.method === 'turn/started') {
        busy = true;
      } else if (frame.method === 'turn/completed') {
        busy = false;
        const waiters = turnDoneWaiters.splice(0);
        for (const fn of waiters) fn(frame.params);
      }
    });

    const rpc = (method, params) => new Promise(resolve => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
    const notify = (method, params) => {
      child.stdin.write(JSON.stringify({ method, params }) + '\n');
    };

    return {
      addr,
      child,
      get pid() { return child.pid; },
      get busy() { return busy; },
      get exited() { return exited; },
      threadId: resumeThreadId,
      account: null,
      async start() {
        const init = await rpc('initialize', { clientInfo: { name: 'loom-test', version: '0' } });
        this.account = init.account;
        notify('initialized', {});
        const opened = resumeThreadId
          ? await rpc('thread/resume', { threadId: resumeThreadId, excludeTurns: true })
          : await rpc('thread/start', { cwd: codexHome, model: 'gpt-5.4' });
        this.threadId = opened.thread.id;
        return opened;
      },
      async startTurn(text, delayMs = 0) {
        busy = true;
        const done = new Promise(resolve => turnDoneWaiters.push(resolve));
        await rpc('turn/start', { threadId: this.threadId, input: [{ type: 'text', text }], delayMs });
        return done;
      },
      async stop() {
        if (exited) return;
        child.kill('SIGTERM');
        await exitPromise;
      },
    };
  }

  const w1 = spawnFakeWorker('oar-e2e-1');
  const w2 = spawnFakeWorker('oar-e2e-2');
  t.after(async () => {
    await w1.stop().catch(() => {});
    await w2.stop().catch(() => {});
  });

  await w1.start();
  await w2.start();
  const originalThreads = { 'oar-e2e-1': w1.threadId, 'oar-e2e-2': w2.threadId };
  const originalPids = { 'oar-e2e-1': w1.pid, 'oar-e2e-2': w2.pid };
  assert.equal(w1.account, 'acct-a');
  assert.equal(w2.account, 'acct-a');

  // Start an in-flight turn on w2
  const w2InFlight = w2.startTurn('finish work before switch', 40);
  const liveWorkers = new Map([['oar-e2e-1', w1], ['oar-e2e-2', w2]]);

  const coordinator = createCodexHotswapCoordinator({
    listSessions: async () => [...liveWorkers.values()].map(w => ({
      addr: w.addr, cli: 'codex', backend: 'headless', codexHome, sessionId: w.threadId, threadId: w.threadId,
    })),
    isSessionBusy: async session => liveWorkers.get(session.addr).busy,
    pauseDeliveries: async () => {},
    resumeDeliveries: async () => {},
    stopSessionProcess: async session => {
      await liveWorkers.get(session.addr).stop();
    },
    swapAuth: async ({ codexHome: home, targetAccount }) => {
      // Every old app-server child process MUST have exited before swapAuth
      assert.equal(w1.exited, true);
      assert.equal(w2.exited, true);
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ account: targetAccount, token: `tok-${targetAccount}` }));
      return { ok: true, fromAccount: 'acct-a', toAccount: targetAccount };
    },
    restartSessionWithResume: async session => {
      const next = spawnFakeWorker(session.addr, session.threadId);
      t.after(async () => { await next.stop().catch(() => {}); });
      await next.start();
      liveWorkers.set(session.addr, next);
      return { addr: next.addr, sessionId: next.threadId, threadId: next.threadId };
    },
    pollIntervalMs: 10,
    drainTimeoutMs: 3_000,
  });

  const result = await coordinator.switchCodexAccount({ codexHome, targetAccount: 'acct-b' });
  await w2InFlight;

  assert.equal(result.ok, true);
  assert.equal(result.switched, true);

  const w1After = liveWorkers.get('oar-e2e-1');
  const w2After = liveWorkers.get('oar-e2e-2');
  // New processes, same threadIds, new account loaded!
  assert.notEqual(w1After.pid, originalPids['oar-e2e-1']);
  assert.notEqual(w2After.pid, originalPids['oar-e2e-2']);
  assert.equal(w1After.threadId, originalThreads['oar-e2e-1']);
  assert.equal(w2After.threadId, originalThreads['oar-e2e-2']);
  assert.equal(w1After.account, 'acct-b');
  assert.equal(w2After.account, 'acct-b');

  // Run a follow-up turn on resumed thread under acct-b
  const followUp = await w2After.startTurn('continue on new account', 5);
  assert.equal(followUp.turn.account, 'acct-b');
  assert.equal(followUp.threadId, originalThreads['oar-e2e-2']);

  // History files untouched byte-for-byte
  assert.equal(sha256File(rolloutPath), beforeRolloutHash);
  assert.equal(sha256File(sqlitePath), beforeSqliteHash);
});

test('codexConfiguration revokes --no-daemon and preserves features.memories=false when dedicated codexHome is set', () => {
  const args = codexConfiguration('/tmp/proj', {
    addr: 'oar-' + randomUUID(), role: 'leader', cwd: '/tmp/proj', codexHome: '/tmp/loom-codex-home',
  }, { PATH: '/usr/bin' }, {});
  assert.equal(args.includes('--no-daemon'), false);
  const memIdx = args.indexOf('features.memories=false');
  assert.ok(memIdx > 0 && args[memIdx - 1] === '-c');
});

test('supervisor exposes accounts.codexHotswap RPC with injectable swapAuth', async t => {
  const project = mkdtempSync(join(tmpdir(), 'loom-sup-hotswap-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { dir: codexHome } = makeTempCodexHome(t, 'acct-a');

  const swaps = [];
  const supervisor = createSupervisor(project, {
    report: () => {},
    externalNotification: async () => {},
    accountOptions: {
      autoRefresh: { enabled: false },
      codexRestartDaemon: async ({ expectedAccount }) => ({ restarted: true, verifiedAccount: { accountId: expectedAccount, verified: true } }),
      codexSwapAuth: async ({ codexHome: home, targetAccount }) => {
        swaps.push({ home, targetAccount });
        return { ok: true, fromAccount: 'acct-a', toAccount: targetAccount };
      },
    },
  });
  t.after(() => supervisor.shutdown());

  const res = await supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount: 'acct-b' }, undefined, { external: true });
  assert.equal(res.ok, true);
  assert.equal(res.switched, true);
  assert.equal(res.fromAccount, 'acct-a');
  assert.equal(res.toAccount, 'acct-b');
  assert.equal(swaps.length, 1);
  assert.equal(swaps[0].home, codexHome);
});

test('manual Codex switch requires an explicit target and verified app-server identity', async t => {
  const { dir: codexHome } = makeTempCodexHome(t);
  const project = mkdtempSync(join(tmpdir(), 'loom-verified-switch-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const supervisor = createSupervisor(project, { report: () => {}, accountOptions: {
    autoRefresh: { enabled: false }, codexStopDaemon: async () => ({ stopped: true }),
    codexSwapAuth: async () => ({ toAccount: 'beta', expectedAccountId: 'beta' }),
    codexRestartDaemon: async () => ({ restarted: true, verifiedAccount: { verified: true, accountId: 'alpha' } }),
  } });
  t.after(() => supervisor.shutdown());
  const invoke = targetAccount => supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount }, undefined, { external: true });
  await assert.rejects(invoke(), { code: 'invalid-arguments' });
  const result = await invoke('beta');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'account-verification-failed');
  await assert.rejects(supervisor.handle('accounts.codexReset', { codexHome, confirm: true }, undefined, { external: true }),
    { code: 'invalid-arguments' });
});

test('invariant [persistence] manual Codex switch audits masked outcomes and actual daemon restart status', async t => {
  const project = mkdtempSync(join(tmpdir(), 'loom-switch-audit-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { dir: codexHome } = makeTempCodexHome(t);
  const at = '2026-11-29T12:00:00.000Z';
  let restarted = true;
  const supervisor = createSupervisor(project, { report: () => {}, now: () => Date.parse(at), accountOptions: {
    autoRefresh: { enabled: false }, codexStopDaemon: async () => ({ stopped: true }),
    codexSwapAuth: async () => ({ ok: true, expectedAccountId: 'beta', from: { accountMasked: 'alice@example.com', authSha256: 'fixture-secret' },
      to: { accountMasked: 'bob@example.net' } }),
    codexRestartDaemon: async () => ({ restarted, verifiedAccount: { accountId: 'beta', verified: true } }),
  } });
  t.after(() => supervisor.shutdown());
  const args = { codexHome, targetAccount: 'fixture-secret' };
  const invoke = () => supervisor.handle('accounts.codexHotswap', args, undefined, { external: true });
  assert.equal((await invoke()).ok, true);
  restarted = false;
  const failure = await invoke();
  const audit = readFileSync(join(project, '.project', 'loomd', 'codex-switch-audit.jsonl'), 'utf8');
  assert.doesNotMatch(audit, /alice@|bob@|fixture-secret/);
  const outcomes = audit.trim().split('\n').map(JSON.parse).filter(row => row.result !== 'pending');
  assert.deepEqual(outcomes.map(row => [row.fromAccount, row.toAccount, row.at, row.result, row.daemonRestarted]), [
    ['a***@example.com', 'b***@example.net', at, 'success', true],
    ['a***@example.com', 'b***@example.net', at, 'failure', false],
  ]);
  assert.equal(failure.ok, false);
  await assert.rejects(supervisor.handle('accounts.codexHotswap', args), { code: 'forbidden' });
});

test('invariant [persistence] supervisor aborts the swap when a credential writer remains after stop', async t => {
  const project = mkdtempSync(join(tmpdir(), 'loom-switch-residual-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { dir: codexHome } = makeTempCodexHome(t);
  mkdirSync(join(codexHome, 'app-server-daemon'));
  writeFileSync(join(codexHome, 'app-server-daemon', 'app-server.pid'), String(process.pid));
  const supervisor = createSupervisor(project, { report: () => {}, accountOptions: {
    autoRefresh: { enabled: false }, codexStopDaemon: async () => ({ stopped: false }),
    codexSwapAuth: async () => assert.fail('A live app-server can still write credentials'),
  } });
  t.after(() => supervisor.shutdown());
  const result = await supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount: 'beta' }, undefined, { external: true });
  assert.equal(result.error.code, 'active-codex-daemon');
  assert.equal(result.switched, false);
});

test('supervisor accounts.codexHotswap suspends and resumes live headless codex session without ending it', async t => {
  const project = mkdtempSync(join(tmpdir(), 'loom-sup-live-hotswap-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project'), { recursive: true });
  copyFileSync(new URL('../examples/policy.json', import.meta.url), join(project, '.project', 'policy.json'));
  const { dir: codexHome } = makeTempCodexHome(t, 'acct-a');

  const events = [];
  let activeAccount = 'acct-a';
  const sessionInstances = [];

  function makeFakeOarSession(resumeId) {
    const id = resumeId ?? `thr-${randomUUID()}`;
    let disposed = false;
    const listeners = new Set();
    const instance = {
      id,
      account: activeAccount,
      get disposed() { return disposed; },
      status: () => ({ value: { kind: 'idle', released: disposed, lastEventAt: Date.now() } }),
      model: () => ({ value: 'gpt-5.4' }),
      effort: () => ({ value: 'high' }),
      records: () => [],
      events: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      dispose: async () => {
        disposed = true;
        events.push(`disposed:${id}:${instance.account}`);
      },
    };
    sessionInstances.push(instance);
    events.push(`opened:${id}:${activeAccount}:${resumeId ? 'resume' : 'new'}`);
    return instance;
  }

  const supervisor = createSupervisor(project, {
    report: () => {},
    externalNotification: async () => {},
    sessionOptions: {
      open: async (_row, _project, resumeId) => makeFakeOarSession(resumeId),
    },
    accountOptions: {
      autoRefresh: { enabled: false },
      codexRestartDaemon: async ({ expectedAccount }) => ({ restarted: true, verifiedAccount: { accountId: expectedAccount, verified: true } }),
      codexSwapAuth: async ({ codexHome: home, targetAccount }) => {
        assert.equal(sessionInstances.every(inst => inst.disposed), true);
        events.push(`swapAuth:${activeAccount}->${targetAccount}`);
        const prev = activeAccount;
        activeAccount = targetAccount;
        writeFileSync(join(home, 'auth.json'), JSON.stringify({ account: targetAccount, token: `tok-${targetAccount}` }));
        return { ok: true, fromAccount: prev, toAccount: targetAccount };
      },
    },
  });
  t.after(() => supervisor.shutdown());

  // Spawn a headless codex leader bound to codexHome via process.env override scoped to spawn
  const prevEnv = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevEnv;
  });

  const spawned = await supervisor.handle('spawn', {
    role: 'leader', cli: 'codex', cwd: project, mode: 'headless', prompt: 'initial task',
  }, undefined, { external: true });
  const originalSessionId = spawned.session.sessionId;
  assert.ok(originalSessionId);

  const res = await supervisor.handle('accounts.codexHotswap', { codexHome, targetAccount: 'acct-b' }, undefined, { external: true });
  assert.equal(res.ok, true);
  assert.equal(res.switched, true);
  assert.equal(res.resumedSessions.length, 1);
  assert.equal(res.resumedSessions[0].sessionId, originalSessionId);
  assert.equal(res.failedSessions.length, 0);

  // Verify session is still live (endedAt === null) and resumed with exact same sessionId under acct-b
  const state = await supervisor.handle('state', { target: spawned.session.addr }, undefined, { external: true });
  assert.notEqual(state.state, 'exited');
  assert.equal(sessionInstances.length, 2);
  assert.equal(sessionInstances[1].id, originalSessionId);
  assert.equal(sessionInstances[1].account, 'acct-b');

  assert.deepEqual(events, [
    `opened:${originalSessionId}:acct-a:new`,
    `disposed:${originalSessionId}:acct-a`,
    'swapAuth:acct-a->acct-b',
    `opened:${originalSessionId}:acct-b:resume`,
  ]);
});

// ---------------------------------------------------------------------------
// Ported Go unit tests from magpie internal/agent/codex_daemon_notice_test.go
// and internal/agent/codex_daemon_wait_test.go @ 3b7a657
// ---------------------------------------------------------------------------

test('[magpie:TestCodexAdviceNamesTheSharedAppServer] advice names shared app-server restart command only when Codex runs', () => {
  const running = formatCodexDaemonNotice({}, { codexRunning: true });
  assert.ok(running.notice.includes(CODEX_DAEMON_RESTART_CMD), `expected restart cmd in ${running.notice}`);

  const stopped = formatCodexDaemonNotice({}, { codexRunning: false });
  assert.equal(stopped.notice.includes(CODEX_DAEMON_RESTART_CMD), false);
});

test('[magpie:TestCodexNoticeKeepsTheDaemonCurrent] checks daemon, formats restarted/behind notices, and tracks behind copies', async t => {
  const { dir: codexHome } = makeTempCodexHome(t, 'acct-a');
  const thenMs = Date.now() - 2 * 3_600_000;
  let currentChangedAt = thenMs;
  const asked = [];
  let answer = { behind: false, restarted: false, attached: 0, sinceMs: null, error: null };

  const watcher = createCodexDaemonWatcher({
    codexHome,
    getChangedAt: () => currentChangedAt,
    keepDaemon: async (home, { changedAt }) => {
      asked.push({ home, changedAt });
      return answer;
    },
  });

  // Nothing behind -> fallback advice
  let notice = await watcher.getNotice({ codexRunning: true });
  assert.equal(notice.ok, false);
  assert.ok(notice.notice.includes(CODEX_DAEMON_RESTART_CMD));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].home, codexHome);
  assert.equal(asked[0].changedAt, thenMs);

  // Config changed and idle daemon restarted
  currentChangedAt = Date.now();
  answer = { behind: true, restarted: true, attached: 0, sinceMs: thenMs, error: null };
  notice = await watcher.getNotice({ codexRunning: true });
  assert.equal(notice.ok, true);
  assert.match(notice.notice, /restarted/i);

  // Attached session -> behind notice names restart command & getBehindCopies reports daemon
  answer = { behind: true, restarted: false, attached: 1, sinceMs: thenMs, error: null };
  notice = await watcher.getNotice({ codexRunning: true });
  assert.equal(notice.ok, true);
  assert.ok(notice.notice.includes(CODEX_DAEMON_RESTART_CMD));

  const behind = watcher.getBehindCopies();
  assert.deepEqual(behind, [{ kind: 'daemon', sinceMs: thenMs }]);

  // After restart -> behind copies cleared
  watcher.markRestarted();
  assert.equal(watcher.getBehindCopies(), null);
});

test('[magpie:TestCodexDaemonLooksOnWrites] wakes on notifyWritten without waiting 15s and selects poll interval', async t => {
  const { dir: codexHome } = makeTempCodexHome(t, 'acct-a');
  let looks = 0;
  const watcher = createCodexDaemonWatcher({
    codexHome,
    getChangedAt: () => Date.now(),
    keepDaemon: async () => {
      looks += 1;
      return { behind: false, restarted: false, attached: 0, sinceMs: null, error: null };
    },
    pollEveryMs: CODEX_DAEMON_POLL_EVERY_MS,
    othersEveryMs: 300_000,
  });

  watcher.start();
  t.after(() => watcher.stop());

  for (let n = 1; n <= 2; n += 1) {
    watcher.notifyWritten();
    const deadline = Date.now() + 2_000;
    while (looks < n && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.ok(looks >= n, `expected watcher to look ${n} times on write, got ${looks}`);
  }

  assert.equal(nextCodexDaemonPollMs({ behind: false, restarted: false }, { othersEveryMs: 300_000 }), 300_000);
  assert.equal(nextCodexDaemonPollMs({ behind: true, attached: 1, restarted: false }, { othersEveryMs: 300_000 }), CODEX_DAEMON_POLL_EVERY_MS);
  assert.equal(nextCodexDaemonPollMs({ behind: true, restarted: true }, { othersEveryMs: 300_000 }), 300_000);
});
