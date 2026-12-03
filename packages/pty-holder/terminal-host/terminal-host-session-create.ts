// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-create.ts

import { terminalSessionExitCode } from './terminal-host-returned-process'
import { spawnAndPublishSession } from './terminal-host-session-publish'
import { getDaemonSessionResultMetadata } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import { normalizePtySize } from '@loom/pty-holder-protocol/protocol/daemon-pty-size'
import type { Session } from '../sessions/session'
import type { InternalCreateOrAttachOptions } from './terminal-host-agent-session-claim'
import type { CreateOrAttachResult } from './terminal-host-create-contract'
import type { TerminalHostOptions } from './terminal-host-options'
import type { TerminalHostTombstones } from './terminal-host-tombstones'
import type { TerminalSessionTeardown } from './terminal-session-teardown'
import { TerminalAttachCanceledError, SessionNotFoundError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import { waitForTerminalAttachOperation } from './terminal-attach-cancellation'

import { attachSessionInputViewer, isSessionInputClosed } from '../sessions/session-input-path'
export type TerminalHostSessionCreateDependencies = {
  sessions: Map<string, Session>
  /** Re-checks the host's shutdown fence and this request's cancellation after any await. */
  assertCreateAllowed: () => void
  sessionTeardown: TerminalSessionTeardown
  killedTombstones: TerminalHostTombstones
  spawnSubprocess: TerminalHostOptions['spawnSubprocess']
  initializeSession: TerminalHostOptions['initializeSession']
  onDeadSessionRemoved: (sessionId: string) => void
  onSessionCreated: (sessionId: string, generation: string | undefined, isAlive: boolean) => void
  onSessionExit: (sessionId: string, generation: string | undefined) => void
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
}

export async function createOrAttachTerminalSession(
  opts: InternalCreateOrAttachOptions,
  deps: TerminalHostSessionCreateDependencies
): Promise<CreateOrAttachResult> {
  opts.onSessionResolved?.(opts.sessionId)
  let existing = deps.sessions.get(opts.sessionId)

  // Finish descendant capture before attaching to or replacing a session owned by teardown.
  if (deps.sessionTeardown.get(opts.sessionId) || existing?.isTerminating) {
    if (opts.attachOnly) {
      throw new SessionNotFoundError(opts.sessionId)
    }
    // Respawn on the same stable ID must wait for teardown to release its previous owner.
    await waitForTerminalAttachOperation(
      deps.sessionTeardown.settle(opts.sessionId),
      opts.cancelSignal,
      opts.sessionId
    )
    deps.assertCreateAllowed()
    existing = deps.sessions.get(opts.sessionId)
    // A live terminating owner still reserves the ID, including if teardown began again while waiting.
    if (existing?.isAlive && existing.isTerminating) {
      throw new SessionNotFoundError(opts.sessionId)
    }
  }

  // Attach synchronously: in-flight recovery resets arrive after the snapshot in stream order.
  // Checkpoint readers that require settled ownership use getSettledSnapshot.
  if (existing && existing.isAlive && !existing.isTerminating) {
    deps.assertCreateAllowed()
    const attachedSession = existing
    opts.onPhysicalOwner?.(
      attachedSession.physicalCompletion,
      terminalSessionExitCode(attachedSession)
    )
    const snapshot = existing.getSnapshot()
    const token = existing.attachClient(opts.streamClient)
    attachSessionInputViewer(existing, token, opts.streamClient)
    return {
      isNew: false,
      snapshot,
      pid: existing.pid,
      shellState: existing.shellState,
      incarnationId: existing.incarnationId,
      ...getDaemonSessionResultMetadata(existing),
      ...(isSessionInputClosed(existing) ? { inputClosed: true as const } : {}),
      attachToken: token
    }
  }

  if (existing?.isAlive && existing.isTerminating) {
    // Wait for physical exit to avoid hiding two live generations behind one public ID.
    throw new Error(`Session "${opts.sessionId}" is terminating`)
  }
  if (opts.attachOnly) {
    // An adopted claim cannot authorize spawning an unclaimed shell after an exit race.
    throw new SessionNotFoundError(opts.sessionId)
  }

  if (existing) {
    existing.dispose()
    deps.sessions.delete(opts.sessionId)
    deps.onDeadSessionRemoved(opts.sessionId)
  }

  deps.killedTombstones.clearForCreate(opts.sessionId)
  const size = normalizePtySize(opts.cols, opts.rows)
  return spawnAndPublishSession(opts, deps, size)
}
