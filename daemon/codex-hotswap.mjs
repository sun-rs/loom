import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_LOOM_CODEX_HOME = join(homedir(), '.loom', 'codex-home');
export const HOTSWAP_PHASES = Object.freeze([
  'checking',
  'draining',
  'stopping',
  'swapping',
  'resuming',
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

  async function switchCodexAccount({
    codexHome: rawCodexHome,
    targetAccount = null,
    drainTimeoutMs: overrideDrainTimeoutMs,
    swapAuth: overrideSwapAuth,
  } = {}) {
    const codexHome = normalizeCodexHome(rawCodexHome);
    const effectiveDrainTimeoutMs = overrideDrainTimeoutMs ?? drainTimeoutMs;
    const effectiveSwapAuth = overrideSwapAuth ?? swapAuth;

    if (isGlobalCodexHome(codexHome)) {
      return {
        ok: false,
        switched: false,
        codexHome,
        fromAccount: null,
        toAccount: targetAccount,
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
        codexHome,
        fromAccount: null,
        toAccount: targetAccount,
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

    async function releaseDeliveries(payload) {
      if (!deliveriesPaused) return;
      deliveriesPaused = false;
      await resumeDeliveries({ codexHome, ...payload });
    }

    try {
      emitPhase(codexHome, 'checking');
      const allSessions = (await listSessions({ codexHome })) ?? [];
      const matching = allSessions.filter(session => matchesCodexHome(session, codexHome));

      // C33 D3=A: refuse immediately if any interactive Codex TUI shares this CODEX_HOME.
      const tuiSessions = matching.filter(isInteractiveTui);
      if (tuiSessions.length > 0) {
        emitPhase(codexHome, 'aborted', { reason: 'active-codex-tui' });
        return {
          ok: false,
          switched: false,
          codexHome,
          fromAccount: null,
          toAccount: targetAccount,
          drainedSessions: [],
          resumedSessions: [],
          failedSessions: [],
          sessionsUntouched: true,
          error: {
            code: 'active-codex-tui',
            message: 'Active interactive Codex TUI detected on target CODEX_HOME; refusing to interrupt',
            tuiSessions: tuiSessions.map(s => s.addr ?? s.pid ?? 'unknown'),
          },
        };
      }

      const targets = matching.map(session => snapshotSession(session, codexHome));

      if (typeof checkResidualDaemon === 'function') {
        const preCheck = await checkResidualDaemon({ codexHome, stage: 'checking', sessions: targets });
        if (preCheck && preCheck.ok === false) {
          emitPhase(codexHome, 'aborted', { reason: preCheck.code ?? 'residual-daemon' });
          return {
            ok: false,
            switched: false,
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            drainedSessions: [],
            resumedSessions: [],
            failedSessions: [],
            sessionsUntouched: true,
            error: toErrorObject(preCheck, 'residual-daemon'),
          };
        }
      }

      // Phase 2: Drain gate — pause new deliveries and wait for active turns to finish.
      emitPhase(codexHome, 'draining', { count: targets.length });
      await pauseDeliveries({ codexHome, sessions: targets });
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
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            drainedSessions: [],
            resumedSessions: [],
            failedSessions: [],
            sessionsUntouched: true,
            error: {
              code: 'drain-timeout',
              message: `Timed out waiting for ${busySessions.length} headless Codex session(s) to finish active turns`,
              busySessions,
            },
          };
        }
        await sleep(Math.min(pollIntervalMs, Math.max(1, remaining)));
      }
      drainedSessions = targets;

      // Phase 3: Stop all managed headless processes cleanly BEFORE swapAuth.
      emitPhase(codexHome, 'stopping', { count: drainedSessions.length });
      try {
        for (const session of drainedSessions) {
          await stopSessionProcess(session);
          stoppedSessions.push(session);
        }
      } catch (stopError) {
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
          codexHome,
          fromAccount: null,
          toAccount: targetAccount,
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: stoppedSessions.length === 0,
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
            codexHome,
            fromAccount: null,
            toAccount: targetAccount,
            drainedSessions,
            resumedSessions: rollback.resumedSessions,
            failedSessions: rollback.failedSessions,
            sessionsUntouched: stoppedSessions.length === 0,
            error: toErrorObject(residual, 'residual-daemon'),
          };
        }
      }

      // Phase 4: Swap auth.json only after ALL target processes have exited.
      emitPhase(codexHome, 'swapping');
      if (typeof effectiveSwapAuth !== 'function') {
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
          codexHome,
          fromAccount: null,
          toAccount: targetAccount,
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: stoppedSessions.length === 0,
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
          codexHome,
          fromAccount: swapResult?.fromAccount ?? swapResult?.from ?? null,
          toAccount: targetAccount,
          drainedSessions,
          resumedSessions: rollback.resumedSessions,
          failedSessions: rollback.failedSessions,
          sessionsUntouched: stoppedSessions.length === 0,
          error: toErrorObject(swapError, 'swap-auth-failed'),
        };
      }

      const fromAccount = swapResult?.fromAccount ?? swapResult?.from ?? null;
      const toAccount = swapResult?.toAccount ?? swapResult?.to ?? targetAccount;

      // Phase 5: Restart app-server / OAR and thread/resume original sessions.
      emitPhase(codexHome, 'resuming', { count: stoppedSessions.length });
      const { resumedSessions, failedSessions } = await restartBatch(stoppedSessions, {
        codexHome,
        fromAccount,
        targetAccount: toAccount,
        rollback: false,
      });

      await releaseDeliveries({
        sessions: drainedSessions,
        resumedSessions,
        failedSessions,
        reason: 'completed',
      });

      const ok = failedSessions.length === 0;
      emitPhase(codexHome, 'completed', { ok, resumed: resumedSessions.length, failed: failedSessions.length });
      return {
        ok,
        switched: true,
        codexHome,
        fromAccount,
        toAccount,
        drainedSessions,
        resumedSessions,
        failedSessions,
        sessionsUntouched: stoppedSessions.length === 0,
        error: ok ? null : {
          code: 'partial-resume-failure',
          message: `${failedSessions.length} headless Codex session(s) failed to resume after account switch`,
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
