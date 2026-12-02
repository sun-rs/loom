import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODEX_DAEMON_RESTART_CMD, keepCodexDaemonCurrent } from '../lib/accounts/codex-vault/codex-daemon.mjs';
import { assertNotSharedCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';

export const DEFAULT_LOOM_CODEX_HOME = join(homedir(), '.loom', 'codex-home');
// Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonEvery
export const CODEX_DAEMON_POLL_EVERY_MS = 15_000;
const DEFAULT_OTHERS_EVERY_MS = 300_000;
export const HOTSWAP_PHASES = Object.freeze([
  'checking',
  'draining',
  'stopping-daemon',
  'swapping',
  'restarting-daemon',
  'reconnecting',
  'completed',
  'aborted',
]);

export function normalizeCodexHome(codexHome) {
  const target = typeof codexHome === 'string' && codexHome.trim() ? codexHome.trim() : DEFAULT_LOOM_CODEX_HOME;
  return resolve(target);
}

export function isGlobalCodexHome(codexHome) {
  return normalizeCodexHome(codexHome) === resolve(join(homedir(), '.codex'));
}

function snapshotSession(session, codexHome) {
  const threadId = session.threadId ?? session.sessionId ?? null;
  const sessionId = session.sessionId ?? session.threadId ?? null;
  return {
    addr: session.addr,
    ...(session.cli && { cli: session.cli }),
    ...(session.backend && { backend: session.backend }),
    ...(session.tui !== undefined && { tui: Boolean(session.tui) }),
    ...(session.daemonAttached !== undefined && { daemonAttached: Boolean(session.daemonAttached) }),
    codexHome: session.codexHome ? normalizeCodexHome(session.codexHome) : codexHome,
    sessionId,
    threadId,
    ...(session.cwd !== undefined && { cwd: session.cwd }),
    ...(session.model !== undefined && { model: session.model }),
    ...(session.effort !== undefined && { effort: session.effort }),
    ...(session.rolloutPath !== undefined && { rolloutPath: session.rolloutPath }),
  };
}

function isInteractiveTui(session) {
  return session?.backend === 'tui' || session?.tui === true || session?.interactive === true;
}

function matchesCodexHome(session, codexHome) {
  if (!session) return false;
  if (session.cli && session.cli !== 'codex') return false;
  if (session.codexHome && normalizeCodexHome(session.codexHome) !== codexHome) return false;
  return true;
}

function toErrorObject(error, fallbackCode) {
  if (!error) return null;
  if (typeof error === 'string') return { code: fallbackCode, message: error };
  return {
    code: typeof error.code === 'string' && error.code ? error.code : fallbackCode,
    message: error.message ?? String(error),
    ...(error.details !== undefined && { details: error.details }),
  };
}

export function createCodexHotswapCoordinator({
  listSessions,
  isSessionBusy,
  pauseDeliveries,
  resumeDeliveries,
  stopSessionProcess,
  restartSessionWithResume,
  swapAuth,
  stopDaemon,
  restartDaemon,
  verifyAccount,
  checkConfig,
  checkTuiAlive,
  checkResidualDaemon,
  now = Date.now,
  sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms)),
  drainTimeoutMs = 30_000,
  pollIntervalMs = 25,
  onPhase,
} = {}) {
  if (typeof listSessions !== 'function') throw new TypeError('listSessions must be a function');
  if (typeof isSessionBusy !== 'function') throw new TypeError('isSessionBusy must be a function');
  if (typeof pauseDeliveries !== 'function') throw new TypeError('pauseDeliveries must be a function');
  if (typeof resumeDeliveries !== 'function') throw new TypeError('resumeDeliveries must be a function');
  if (typeof stopSessionProcess !== 'function') throw new TypeError('stopSessionProcess must be a function');
  if (typeof restartSessionWithResume !== 'function') throw new TypeError('restartSessionWithResume must be a function');

  const activeSwitches = new Map();

  function emitPhase(codexHome, phase, extra = {}) {
    const entry = { codexHome, phase, at: now(), ...extra };
    if (activeSwitches.has(codexHome)) activeSwitches.set(codexHome, entry);
    onPhase?.(entry);
    return entry;
  }

  async function restartBatch(sessions, options) {
    const resumedSessions = [];
    const failedSessions = [];
    for (const session of sessions) {
      try {
        const resumed = await restartSessionWithResume(session, options);
        resumedSessions.push({
          ...session,
          ...(resumed && typeof resumed === 'object' ? resumed : {}),
        });
      } catch (error) {
        failedSessions.push({
          ...session,
          error: error?.message ?? String(error),
          ...(error?.code && { code: error.code }),
        });
      }
    }
    return { resumedSessions, failedSessions };
  }

  async function attemptDaemonRollback(codexHome, context) {
    if (typeof restartDaemon !== 'function') return false;
    try {
      const res = await restartDaemon({ codexHome, rollback: true, ...context });
      return res?.restarted !== false;
    } catch {
      return false;
    }
  }

  async function switchCodexAccount({
    codexHome: rawCodexHome,
    targetAccount = null,
    drainTimeoutMs: overrideDrainTimeoutMs,
    swapAuth: overrideSwapAuth,
    requireDaemonVerification = false,
    confirmSwitch,
  } = {}) {
    const codexHome = normalizeCodexHome(rawCodexHome);
    const effectiveDrainTimeoutMs = overrideDrainTimeoutMs ?? drainTimeoutMs;
    const effectiveSwapAuth = overrideSwapAuth ?? swapAuth;

    if (isGlobalCodexHome(codexHome)) {
      return {
        ok: false,
        switched: false,
        mode: 'daemon-restart',
        codexHome,
        fromAccount: null,
        toAccount: targetAccount,
        tuiKeptAlive: true,
        daemonRestarted: false,
        verifiedAccount: null,
        reconnectedTuiSessions: [],
        drainedSessions: [],
        resumedSessions: [],
        failedSessions: [],
        sessionsUntouched: true,
        error: {
          code: 'forbidden-global-codex-home',
          message: 'Refusing to hot-swap global ~/.codex; use a dedicated Loom CODEX_HOME',
        },
      };
    }

    if (activeSwitches.has(codexHome)) {
      return {
        ok: false,
        switched: false,
        mode: 'daemon-restart',
        codexHome,
        fromAccount: null,
        toAccount: targetAccount,
        tuiKeptAlive: true,
        daemonRestarted: false,
        verifiedAccount: null,
        reconnectedTuiSessions: [],
        drainedSessions: [],
        resumedSessions: [],
        failedSessions: [],
        sessionsUntouched: true,
        error: {
          code: 'switch-in-progress',
          message: `A Codex account hotswap is already in progress for ${codexHome}`,
        },
      };
    }

    activeSwitches.set(codexHome, { codexHome, phase: 'checking', at: now() });
    let deliveriesPaused = false;
    let drainedSessions = [];
    const stoppedSessions = [];
    let daemonWasStopped = false;

    async function releaseDeliveries(payload) {
      if (!deliveriesPaused) return;
      deliveriesPaused = false;
      await resumeDeliveries({ codexHome, ...payload });
    }

    try {
      // Phase 1: checking — validate config.toml and discover managed TUI + Headless sessions.
      // C38: TUI sessions on dedicated CODEX_HOME are NO LONGER refused or killed.
      emitPhase(codexHome, 'checking');

      if (typeof checkConfig === 'function') {
        const cfgCheck = await checkConfig({ codexHome });
        if (cfgCheck && cfgCheck.ok === false) {
          emitPhase(codexHome, 'aborted', { reason: cfgCheck.code ?? 'invalid-config' });
          return {
            ok: false,
            switched: false,
            mode: 'daemon-restart',
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            tuiKeptAlive: true,
            daemonRestarted: false,
            verifiedAccount: null,
            reconnectedTuiSessions: [],
            drainedSessions: [],
            resumedSessions: [],
            failedSessions: [],
            sessionsUntouched: true,
            error: toErrorObject(cfgCheck, 'invalid-config'),
          };
        }
      }

      const allSessions = (await listSessions({ codexHome })) ?? [];
      const matching = allSessions.filter(session => matchesCodexHome(session, codexHome));

      const tuiSessions = matching.filter(isInteractiveTui).map(session => snapshotSession(session, codexHome));
      const headlessSessions = matching.filter(session => !isInteractiveTui(session)).map(session => snapshotSession(session, codexHome));
      const targets = [...tuiSessions, ...headlessSessions];

      // Phase 2: draining — pause new deliveries and wait for active turns (TUI + Headless) to finish.
      emitPhase(codexHome, 'draining', { count: targets.length, tuiCount: tuiSessions.length, headlessCount: headlessSessions.length });
      await pauseDeliveries({ codexHome, sessions: targets, tuiSessions, headlessSessions });
      deliveriesPaused = true;

      const deadline = now() + Math.max(0, effectiveDrainTimeoutMs);
      for (;;) {
        const busySessions = [];
        for (const session of targets) {
          if (await isSessionBusy(session)) busySessions.push(session.addr);
        }
        if (busySessions.length === 0) break;
        const remaining = deadline - now();
        if (remaining <= 0) {
          await releaseDeliveries({ sessions: targets, reason: 'drain-timeout' });
          emitPhase(codexHome, 'aborted', { reason: 'drain-timeout', busySessions });
          return {
            ok: false,
            switched: false,
            mode: 'daemon-restart',
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            tuiKeptAlive: true,
            daemonRestarted: false,
            verifiedAccount: null,
            reconnectedTuiSessions: [],
            drainedSessions: [],
            resumedSessions: [],
            failedSessions: [],
            sessionsUntouched: true,
            error: {
              code: 'drain-timeout',
              message: `Timed out waiting for ${busySessions.length} Codex session(s) to finish active turns`,
              busySessions,
            },
          };
        }
        await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
      }
      drainedSessions = targets;

      // Phase 3: stopping-daemon — gracefully stop target CODEX_HOME's background app-server daemon
      // (and any legacy standalone non-daemon headless processes) BEFORE swapAuth.
      // All TUI processes remain alive and untouched!
      emitPhase(codexHome, 'stopping-daemon', { tuiCount: tuiSessions.length, headlessCount: headlessSessions.length });
      try {
        if (typeof stopDaemon === 'function') {
          const stopRes = await stopDaemon({ codexHome, sessions: drainedSessions, tuiSessions, headlessSessions });
          daemonWasStopped = Boolean(stopRes?.stopped);
        }
        // Fallback compatibility: stop legacy standalone (non-daemon-attached) headless processes.
        // NEVER stop any TUI session!
        for (const session of headlessSessions) {
          if (session.daemonAttached) continue;
          await stopSessionProcess(session);
          stoppedSessions.push(session);
        }
      } catch (stopError) {
        const daemonRecovered = daemonWasStopped
          ? await attemptDaemonRollback(codexHome, { tuiSessions, headlessSessions, reason: 'stop-failed' })
          : false;
        const rollback = await restartBatch(stoppedSessions, { codexHome, rollback: true });
        await releaseDeliveries({
          sessions: drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          reason: 'stop-failed',
        });
        emitPhase(codexHome, 'aborted', { reason: 'stop-failed' });
        return {
          ok: false,
          switched: false,
          mode: 'daemon-restart',
          codexHome,
          fromAccount: null,
          toAccount: targetAccount,
          tuiKeptAlive: true,
          daemonRestarted: daemonRecovered,
          verifiedAccount: null,
          reconnectedTuiSessions: [],
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: true,
          error: toErrorObject(stopError, 'stop-failed'),
        };
      }

      if (typeof checkResidualDaemon === 'function') {
        let residual;
        try {
          residual = await checkResidualDaemon({ codexHome, stage: 'pre-swap', sessions: drainedSessions });
        } catch (residualError) {
          residual = { ok: false, code: residualError.code ?? 'residual-daemon', message: residualError.message };
        }
        if (residual && residual.ok === false) {
          const daemonRecovered = daemonWasStopped && residual.code !== 'active-codex-daemon'
            ? await attemptDaemonRollback(codexHome, { tuiSessions, headlessSessions, reason: residual.code ?? 'residual-daemon' })
            : false;
          const rollback = await restartBatch(stoppedSessions, { codexHome, rollback: true });
          await releaseDeliveries({
            sessions: drainedSessions,
            resumedSessions: rollback.resumedSessions,
            failedSessions: rollback.failedSessions,
            reason: residual.code ?? 'residual-daemon',
          });
          emitPhase(codexHome, 'aborted', { reason: residual.code ?? 'residual-daemon' });
          return {
            ok: false,
            switched: false,
            mode: 'daemon-restart',
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            tuiKeptAlive: true,
            daemonRestarted: daemonRecovered,
            verifiedAccount: null,
            reconnectedTuiSessions: [],
            drainedSessions,
            resumedSessions: rollback.resumedSessions,
            failedSessions: rollback.failedSessions,
            sessionsUntouched: true,
            error: toErrorObject(residual, 'residual-daemon'),
          };
        }
      }

      // Phase 4: swapping — C32 write-back old auth.json + 0600 atomic swap-in + clear models_cache.json.
      // Runs strictly AFTER daemon and standalone headless processes have exited.
      emitPhase(codexHome, 'swapping');
      if (typeof effectiveSwapAuth !== 'function') {
        const daemonRecovered = await attemptDaemonRollback(codexHome, { tuiSessions, headlessSessions, reason: 'swap-auth-unconfigured' });
        const rollback = await restartBatch(stoppedSessions, { codexHome, rollback: true });
        await releaseDeliveries({
          sessions: drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          reason: 'swap-auth-unconfigured',
        });
        emitPhase(codexHome, 'aborted', { reason: 'swap-auth-unconfigured' });
        return {
          ok: false,
          switched: false,
          mode: 'daemon-restart',
          codexHome,
          fromAccount: null,
          toAccount: targetAccount,
          tuiKeptAlive: true,
          daemonRestarted: daemonRecovered,
          verifiedAccount: null,
          reconnectedTuiSessions: [],
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: true,
          error: {
            code: 'swap-auth-unconfigured',
            message: 'No swapAuth adapter is configured for Codex hotswap',
          },
        };
      }

      let swapResult;
      try {
        swapResult = await effectiveSwapAuth({ codexHome, targetAccount, sessions: drainedSessions });
        if (swapResult && swapResult.ok === false) {
          throw Object.assign(new Error(swapResult.message ?? swapResult.error ?? 'swapAuth returned failure'), {
            code: swapResult.code ?? 'swap-auth-failed',
          });
        }
      } catch (swapError) {
        // C38 failure recovery: ALWAYS attempt to restart daemon so TUI reconnects to original account!
        const daemonRecovered = swapError.code !== 'active-codex-daemon' && await attemptDaemonRollback(codexHome, {
          tuiSessions,
          headlessSessions,
          daemonWasStopped,
          reason: 'swap-failed',
        });
        const rollback = await restartBatch(stoppedSessions, { codexHome, rollback: true });
        await releaseDeliveries({
          sessions: drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          reason: 'swap-failed',
        });
        emitPhase(codexHome, 'aborted', { reason: 'swap-failed' });
        return {
          ok: false,
          switched: false,
          mode: 'daemon-restart',
          codexHome,
          fromAccount: swapResult?.fromAccount ?? swapResult?.from ?? null,
          toAccount: targetAccount,
          tuiKeptAlive: true,
          daemonRestarted: daemonRecovered,
          verifiedAccount: null,
          reconnectedTuiSessions: [],
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: true,
          error: toErrorObject(swapError, 'swap-auth-failed'),
        };
      }

      const fromAccount = swapResult?.fromAccount ?? swapResult?.from ?? null;
      const toAccount = swapResult?.toAccount ?? swapResult?.to ?? targetAccount;
      const expectedAccount = swapResult?.expectedAccountId ?? toAccount;
      const identities = {
        ...(swapResult?.from && { from: { accountMasked: swapResult.from.accountMasked ?? null } }),
        ...(swapResult?.to && { to: { accountMasked: swapResult.to.accountMasked ?? null } }),
      };

      // Phase 5: restarting-daemon — restart target CODEX_HOME's app-server daemon and verify new account.
      emitPhase(codexHome, 'restarting-daemon', { toAccount });
      let daemonRestarted = false;
      let daemonInfo = null;
      let verifiedAccount = null;
      try {
        if (typeof restartDaemon === 'function') {
          daemonInfo = await restartDaemon({
            codexHome,
            fromAccount,
            targetAccount: toAccount,
            expectedAccount,
            requireDaemonVerification,
            daemonWasStopped,
            tuiSessions,
            headlessSessions,
            rollback: false,
          });
          daemonRestarted = daemonInfo?.restarted !== false;
          if (!daemonRestarted && !(daemonInfo.skipped && tuiSessions.length === 0)) {
            throw new Error('Codex app-server did not restart');
          }
          verifiedAccount = daemonInfo?.verifiedAccount ?? null;
        } else {
          daemonRestarted = true;
        }
        if (typeof verifyAccount === 'function') {
          verifiedAccount = await verifyAccount({
            codexHome,
            fromAccount,
            targetAccount: toAccount,
            expectedAccount,
            daemon: daemonInfo,
          });
        }
        if (requireDaemonVerification && (!daemonRestarted || verifiedAccount?.verified !== true ||
            verifiedAccount.accountId !== expectedAccount)) {
          throw Object.assign(new Error('The restarted app-server did not confirm the requested Codex account'),
            { code: 'account-verification-failed' });
        }
        if (swapResult?.switchId) await confirmSwitch({ codexHome, switchId: swapResult.switchId, accountId: expectedAccount });
      } catch (restartError) {
        await releaseDeliveries({
          sessions: drainedSessions,
          resumedSessions: [],
          failedSessions: [],
          reason: 'daemon-restart-failed',
        });
        emitPhase(codexHome, 'aborted', { reason: 'daemon-restart-failed' });
        return {
          ok: false,
          switched: true,
          mode: 'daemon-restart',
          codexHome,
          fromAccount,
          toAccount,
          ...identities,
          tuiKeptAlive: true,
          daemonRestarted,
          verifiedAccount: null,
          reconnectedTuiSessions: [],
          drainedSessions,
          resumedSessions: [],
          failedSessions: [],
          sessionsUntouched: true,
          error: toErrorObject(restartError, 'daemon-restart-failed'),
        };
      }

      // Phase 6: reconnecting — confirm TUI sessions stayed alive & reconnected; resume standalone headless.
      emitPhase(codexHome, 'reconnecting', { tuiCount: tuiSessions.length, headlessCount: stoppedSessions.length });
      const reconnectedTuiSessions = [];
      let tuiKeptAlive = true;
      for (const tui of tuiSessions) {
        const alive = typeof checkTuiAlive === 'function' ? await checkTuiAlive(tui) : true;
        if (!alive) {
          tuiKeptAlive = false;
        } else if (tui.daemonAttached) {
          reconnectedTuiSessions.push({ ...tui, reconnected: true });
        }
      }

      const { resumedSessions, failedSessions } = await restartBatch(stoppedSessions, {
        codexHome,
        fromAccount,
        targetAccount: toAccount,
        rollback: false,
      });

      // Include daemon-attached headless sessions that reconnected automatically without stopping.
      for (const session of headlessSessions) {
        if (session.daemonAttached) {
          resumedSessions.push({ ...session, reconnected: true });
        }
      }

      await releaseDeliveries({
        sessions: drainedSessions,
        reconnectedTuiSessions,
        resumedSessions,
        failedSessions,
        reason: 'completed',
      });

      const ok = failedSessions.length === 0 && tuiKeptAlive;
      emitPhase(codexHome, 'completed', {
        ok,
        reconnectedTui: reconnectedTuiSessions.length,
        resumed: resumedSessions.length,
        failed: failedSessions.length,
      });
      return {
        ok,
        switched: true,
        mode: 'daemon-restart',
        codexHome,
        fromAccount,
        toAccount,
        ...identities,
        tuiKeptAlive,
        daemonRestarted,
        verifiedAccount,
        reconnectedTuiSessions,
        drainedSessions,
        resumedSessions,
        failedSessions,
        sessionsUntouched: true,
        error: ok ? null : {
          code: !tuiKeptAlive ? 'tui-exited-unexpectedly' : 'partial-resume-failure',
          message: !tuiKeptAlive
            ? 'One or more Codex TUI sessions did not remain alive during daemon restart'
            : `${failedSessions.length} headless Codex session(s) failed to resume after account switch`,
        },
      };
    } finally {
      if (deliveriesPaused) {
        try { await releaseDeliveries({ sessions: drainedSessions, reason: 'aborted' }); }
        catch { /* Best-effort unblock on unexpected exception. */ }
      }
      activeSwitches.delete(codexHome);
    }
  }

  return {
    switchCodexAccount,
    inFlight: codexHome => activeSwitches.has(normalizeCodexHome(codexHome)),
    state: codexHome => activeSwitches.get(normalizeCodexHome(codexHome)) ?? {
      codexHome: normalizeCodexHome(codexHome),
      phase: 'idle',
    },
  };
}

// Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonNext
export function nextCodexDaemonPollMs(check, {
  pollEveryMs = CODEX_DAEMON_POLL_EVERY_MS,
  othersEveryMs = DEFAULT_OTHERS_EVERY_MS,
} = {}) {
  if (check?.behind && !check?.restarted) {
    return pollEveryMs;
  }
  return othersEveryMs;
}

// Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonNotice
// Desktop App phrasing is omitted per C41; only CLI/TUI sessions and the
// shared app-server are referenced.
export function formatCodexDaemonNotice(check, { codexRunning = true } = {}) {
  if (check?.restarted) {
    return {
      notice: 'Loom restarted the shared Codex app-server (no sessions were attached), so new codex sessions have the updated configuration.',
      ok: true,
    };
  }
  if (check?.behind && (check?.attached ?? 0) > 0) {
    return {
      notice: `Codex builds its model list at start-up, and the app-server open codex sessions share started before this: restart it (${CODEX_DAEMON_RESTART_CMD}) to apply.`,
      ok: true,
    };
  }
  if (!codexRunning) {
    return { notice: '', ok: false };
  }
  return {
    notice: `Codex builds its model list at start-up — restart open codex sessions and the app-server they share (${CODEX_DAEMON_RESTART_CMD}) to see this.`,
    ok: false,
  };
}

// Ported from magpie internal/agent/codex_daemon.go@3b7a657:KeepCodexDaemonCurrent
// Periodic and write-triggered watcher that keeps the managed Codex app-server
// current for a dedicated Loom CODEX_HOME.
export function createCodexDaemonWatcher({
  codexHome,
  env = process.env,
  getChangedAt,
  keepDaemon = keepCodexDaemonCurrent,
  now = Date.now,
  pollEveryMs = CODEX_DAEMON_POLL_EVERY_MS,
  othersEveryMs = DEFAULT_OTHERS_EVERY_MS,
  onRestarted,
  onError,
} = {}) {
  const targetHome = assertNotSharedCodexHome(normalizeCodexHome(codexHome), { env });
  let seenAt = 0;
  let seenCheck = { behind: false, restarted: false, attached: 0, sinceMs: null, error: null };
  let running = false;
  let timer = null;
  let wakeResolve = null;
  let pendingWrite = false;
  let loopPromise = null;

  // Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonCheck
  async function checkCodexDaemon() {
    const changedAt = typeof getChangedAt === 'function' ? await getChangedAt(targetHome) : 0;
    const check = await keepDaemon(targetHome, { env, changedAt });
    if (check?.error) {
      onError?.(check.error);
    }
    seenAt = now();
    seenCheck = check ?? { behind: false, restarted: false, attached: 0, sinceMs: null, error: null };
    if (seenCheck.restarted) {
      onRestarted?.(seenCheck);
    }
    return seenCheck;
  }

  // Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonNotice
  async function getNotice({ codexRunning = true } = {}) {
    const check = await checkCodexDaemon();
    return formatCodexDaemonNotice(check, { codexRunning });
  }

  // Ported from magpie internal/agent/codex_daemon.go@3b7a657:CodexDaemonRestarted
  function markRestarted() {
    seenCheck = { behind: false, restarted: false, attached: 0, sinceMs: null, error: null };
  }

  // Ported from magpie internal/agent/codex_daemon.go@3b7a657:codexDaemonBehind
  function getBehindCopies() {
    if (!seenCheck.behind || seenCheck.restarted || now() - seenAt > 3 * pollEveryMs) {
      return null;
    }
    return [{ kind: 'daemon', sinceMs: seenCheck.sinceMs }];
  }

  function waitNext(delayMs) {
    if (pendingWrite) {
      pendingWrite = false;
      return Promise.resolve();
    }
    return new Promise(resolveWait => {
      wakeResolve = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        wakeResolve = null;
        resolveWait();
      };
      timer = setTimeout(() => {
        timer = null;
        wakeResolve = null;
        resolveWait();
      }, Math.max(1, delayMs));
      timer.unref?.();
    });
  }

  function notifyWritten() {
    if (wakeResolve) {
      wakeResolve();
    } else {
      pendingWrite = true;
    }
  }

  function start() {
    if (running) return;
    running = true;
    loopPromise = (async () => {
      let every = pollEveryMs;
      while (running) {
        await waitNext(every);
        if (!running) break;
        const check = await checkCodexDaemon().catch(error => {
          onError?.(error);
          return { behind: false, restarted: false, attached: 0, sinceMs: null, error };
        });
        every = nextCodexDaemonPollMs(check, { pollEveryMs, othersEveryMs });
      }
    })();
  }

  async function stop() {
    running = false;
    if (wakeResolve) wakeResolve();
    if (loopPromise) {
      await loopPromise;
      loopPromise = null;
    }
  }

  return {
    codexHome: targetHome,
    checkCodexDaemon,
    getNotice,
    markRestarted,
    getBehindCopies,
    notifyWritten,
    start,
    stop,
  };
}
