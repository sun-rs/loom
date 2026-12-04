// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-publish.ts

import { terminalStartError } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-start-failure'
import type { PtyCreationDisposition } from '../upstream/src/shared/terminal/pty/lifecycle/pty-creation-disposition'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { buildStartupCommandSubmission } from '../upstream/src/shared/shell/launch/startup-command-submission'
import {
  stageStartupCommand,
  startupStagingFailureNotice,
  type StartupCommandStaging
} from '../upstream/src/shared/shell/launch/startup-command-staging'
import { resolvePtyOwnerBackend } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/pty-owner-backend'
import { getDaemonSessionResultMetadata } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import { Session } from '../sessions/session'
import {
  observeReturnedTerminalProcess,
  recoverUnpublishedTerminalSession,
  terminalSessionExitCode
} from './terminal-host-returned-process'
import { shellPathSupportsPtyStartupBarrier } from '../shell-readiness/shell-ready'
import type { InternalCreateOrAttachOptions } from './terminal-host-agent-session-claim'
import type { CreateOrAttachResult } from './terminal-host-create-contract'
import { resolveDaemonSessionScrollbackRows } from '../sessions/daemon-session-scrollback-window'
import { TerminalAttachCanceledError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import { recordSessionSpawnPaneKey } from './terminal-host-session-listing'
import {
  attachSessionInputViewer,
  isSessionInputClosed,
  trackSessionInput
} from '../sessions/session-input-path'
import {
  createSessionExitHandler,
  isCwdReadableByThisProcess
} from './terminal-host-session-process'
import type { TerminalHostSessionCreateDependencies } from './terminal-host-session-create'
export async function spawnAndPublishSession(
  opts: InternalCreateOrAttachOptions,
  deps: TerminalHostSessionCreateDependencies,
  size: { cols: number; rows: number }
): Promise<CreateOrAttachResult> {
  // Only macOS needs the TCC probe; other hosts must not pin extra filesystem workers.
  const cwdReadableByDaemon =
    process.platform === 'darwin' && opts.cwd
      ? await isCwdReadableByThisProcess(opts.cwd, opts)
      : null
  deps.assertCreateAllowed()
  const lower = Promise.withResolvers<PtyCreationDisposition>()
  opts.creationWork?.join(lower.promise)
  let lowerReported = false
  let physical: ReturnType<typeof observeReturnedTerminalProcess>
  let subprocess: SubprocessHandle
  try {
    subprocess = await deps.spawnSubprocess({
      onCreationDisposition: (disposition) => {
        lowerReported = true
        lower.resolve(disposition)
      },
      sessionId: opts.sessionId,
      cols: size.cols,
      rows: size.rows,
      cwd: opts.cwd,
      env: opts.env,
      envToDelete: opts.envToDelete,
      command: opts.command,
      startupCommandDelivery: opts.startupCommandDelivery,
      ...(opts.launchAgent ? { launchAgent: opts.launchAgent } : {}),
      shellOverride: opts.shellOverride,
      terminalShellArgs: opts.terminalShellArgs,
      terminalWindowsWslDistro: opts.terminalWindowsWslDistro,
      terminalWindowsPowerShellImplementation: opts.terminalWindowsPowerShellImplementation,
      isCanceled: opts.isCanceled,
      assertCreateAllowed: deps.assertCreateAllowed,
      ...(opts.cancelSignal ? { cancelSignal: opts.cancelSignal } : {})
    })
    // External implementations returning a handle have transferred an actual resource.
    physical = observeReturnedTerminalProcess(subprocess, opts.sessionId)
    if (!lowerReported) {
      lower.resolve({
        kind: 'physical',
        completion: physical.completion,
        exitCode: physical.exitCode,
        recover: physical.recover
      })
    }
    physical.observeExit()
    opts.onPhysicalOwner?.(physical.completion, physical.exitCode)
  } catch (error) {
    if (!lowerReported) {
      lower.resolve({ kind: 'unknown' })
    }
    throw error
  }

  const staging: { current?: StartupCommandStaging } = {}
  // Reconcile fallback-shell capability or its first command could remain queued until timeout.
  const shellReadySupported =
    (opts.shellReadySupported ?? false) &&
    (subprocess.shellPath === undefined || shellPathSupportsPtyStartupBarrier(subprocess.shellPath))
  const session = new Session({
    sessionId: opts.sessionId,
    initializeSession: deps.initializeSession,
    cols: size.cols,
    rows: size.rows,
    terminalHandle: opts.env?.CUBE_PTY_TERMINAL_HANDLE,
    launchAgent: opts.launchAgent,
    subprocess,
    ownerBackend: resolvePtyOwnerBackend({
      platform: process.platform,
      shellPath: subprocess.shellPath
    }),
    shellReadySupported,
    scrollback: resolveDaemonSessionScrollbackRows(),
    historySeedChunks: opts.historySeedChunks,
    ...(opts.startupIngress ? { startupIngress: opts.startupIngress } : {}),
    onExit: createSessionExitHandler(
      deps.onSessionExit,
      opts.sessionId,
      opts.agentSessionGeneration,
      staging
    ),
    ...(deps.reportReadinessEvent ? { reportReadinessEvent: deps.reportReadinessEvent } : {}),
    ...(opts.shellReadyTimeoutMs !== undefined
      ? { shellReadyTimeoutMs: opts.shellReadyTimeoutMs }
      : {})
  })
  physical.useRecovery(recoverUnpublishedTerminalSession(session))
  opts.onPhysicalOwner?.(session.physicalCompletion, terminalSessionExitCode(session))
  if (!session.isAlive) {
    const error = terminalStartError(
      'agent_session_exited_during_start',
      session.exitCause,
      session.incarnationId
    )
    session.dispose()
    throw error
  }
  recordSessionSpawnPaneKey(session, opts.env?.CUBE_PTY_PANE_KEY)

  try {
    trackSessionInput(session, subprocess, deps.reportReadinessEvent)
  } catch (error) {
    void session.physicalCompletion.then(session.dispose.bind(session))
    throw error
  }

  if (opts.isCanceled?.()) {
    // Retain cleanup ownership if the native child refuses to exit.
    deps.sessions.set(opts.sessionId, session)
    await session.forceKillAndWaitForExit().catch(() => {})
    if (!session.isAlive && deps.sessions.get(opts.sessionId) === session) {
      session.dispose()
      deps.sessions.delete(opts.sessionId)
      deps.onDeadSessionRemoved(opts.sessionId)
    }
    throw new TerminalAttachCanceledError(opts.sessionId)
  }

  deps.sessions.set(opts.sessionId, session)
  deps.onSessionCreated(opts.sessionId, opts.agentSessionGeneration, session.isAlive)
  const token = session.attachClient(opts.streamClient)
  attachSessionInputViewer(session, token, opts.streamClient)
  if (opts.startupNotice && opts.command) {
    session.startupIngress.accept(opts.startupNotice)
  }

  const startupCommandWritten =
    Boolean(opts.command) && !subprocess.startupCommandDeliveredInShellArgs
  // Distinguish absent from undelivered commands; log only length because command text may contain credentials.
  try {
    deps.reportReadinessEvent?.('startup-command-delivery', {
      sessionId: opts.sessionId,
      written: startupCommandWritten,
      hasCommand: Boolean(opts.command),
      commandLength: opts.command?.length ?? 0,
      viaShellArgs: subprocess.startupCommandDeliveredInShellArgs === true,
      queuedByShellReadyBarrier: shellReadySupported
    })
  } catch {
    // Diagnostics must never turn a live PTY into a failed create.
  }
  if (startupCommandWritten && opts.command) {
    staging.current = stageStartupCommand({
      command: opts.command,
      shellPath: subprocess.shellPath,
      portableShellLine: opts.launchAgent !== undefined
    })
    const notice = startupStagingFailureNotice(staging.current)
    if (notice) {
      session.startupIngress.accept(notice)
      try {
        deps.reportReadinessEvent?.('startup-command-stage-failed', {
          sessionId: opts.sessionId,
          reason: staging.current.failure
        })
      } catch {
        // Diagnostics must never turn a live PTY into a failed create.
      }
    }
    // Why: only wrapped shells advertise the paste-safe startup barrier.
    session.writeStartupCommand(
      buildStartupCommandSubmission(staging.current.command, {
        bracketedPasteSafe: shellReadySupported
      })
    )
  }

  return {
    isNew: true,
    snapshot: session.getSnapshot(),
    pid: subprocess.pid,
    shellState: session.shellState,
    incarnationId: session.incarnationId,
    ...getDaemonSessionResultMetadata(session),
    ...(isSessionInputClosed(session) ? { inputClosed: true as const } : {}),
    ...(cwdReadableByDaemon !== null ? { cwdReadableByDaemon } : {}),
    attachToken: token
  }
}
