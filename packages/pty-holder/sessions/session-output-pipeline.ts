// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/sessions/session-output-pipeline.ts

import type { Session } from './session'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import { SessionOutputPlane } from './session-output-plane'
import { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import { release } from 'node:os'
import type { SessionOptions } from './session-options'
import { windowsPtyForOwnerBackend } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/native-process/xterm-conpty-options'
import { agentSuppressesOscColorQueryReplies } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/catalog/tui-agent-config'
import { PtyStartupIngress } from '../upstream/src/shared/terminal/pty/ingress/pty-startup-ingress'

/** Couple barrier emissions and snapshot ownership so neither can lag the output plane. */
export function createSessionOutputPipeline(
  opts: SessionOptions,
  isAlive: () => boolean,
  writeReply: (data: string) => void
) {
  const { subprocess } = opts
  let barrier: TerminalShellRecoveryBarrier | null = null
  const output = new SessionOutputPlane({
    cols: opts.cols,
    rows: opts.rows,
    scrollback: opts.scrollback,
    wslDistro: opts.wslDistro,
    historySeedChunks: opts.historySeedChunks,
    windowsPty: windowsPtyForOwnerBackend(opts.ownerBackend, release()),
    onQueryReply: writeReply,
    getTerminalOwner: () => barrier?.getOwner()
  })
  const recoveryBarrier = new TerminalShellRecoveryBarrier({
    confirmShellForeground: async () => (await subprocess.confirmShellForeground?.()) ?? false,
    release: (emission) => output.emit(emission),
    isAlive
  })
  barrier = recoveryBarrier
  const startupIngress = new PtyStartupIngress({
    ...(opts.startupIngress ? { intent: opts.startupIngress } : {}),
    suppressColorQueryReplies: agentSuppressesOscColorQueryReplies(opts.launchAgent),
    ...(opts.ownerBackend ? { ownerBackend: opts.ownerBackend } : {}),
    readForegroundGroup: subprocess.readForegroundGroup,
    write: writeReply,
    onEmission: (emission) => recoveryBarrier.accept(emission)
  })
  return { output, recoveryBarrier, startupIngress }
}

export function createSessionShellReady(
  opts: SessionOptions,
  output: SessionOutputPlane,
  session: Pick<Session, 'startupIngress' | 'noteInputWritten' | 'startupInputQueued'>,
  writeReply: (data: string) => void
): SessionShellReadyBarrier {
  const acceptStartupIngress = (data: string): void => session.startupIngress.accept(data)
  const barrier = new SessionShellReadyBarrier({
    sessionId: opts.sessionId,
    subprocess: { ...opts.subprocess, write: writeReply },
    responderParser: output.responderParser,
    shellReadySupported: opts.shellReadySupported,
    ...(opts.reportReadinessEvent ? { reportReadinessEvent: opts.reportReadinessEvent } : {}),
    shellReadyTimeoutMs: opts.shellReadyTimeoutMs,
    installDeviceAttributesFilter: () => output.installDeviceAttributesFilter(),
    releaseDeviceAttributesFilter: () => output.releaseDeviceAttributesFilter(),
    noteQueuedInputWritten: () => session.noteInputWritten(),
    acceptStartupIngress
  })
  session.startupInputQueued = () => barrier.hasQueuedInput
  return barrier
}
