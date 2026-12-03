// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-exit.ts

import {
  pruneRetiredPtyIncarnations,
  type RetiredPtyIncarnation
} from '../upstream/src/shared/terminal/pty/lifecycle/retired-pty-incarnations'
import type { Session } from '../sessions/session'
import { sessionExitCauseLogFields } from '../observability/session-exit-log-fields'

const REMOTE_FOREGROUND_TOMBSTONE_RETENTION_MS = 2_000

/** What the host keeps of a session as it exits, before the session is reaped. */
export function recordTerminalHostSessionExit(
  sessionId: string,
  session:
    | Pick<Session, 'hasAttachedClients' | 'exitCode' | 'exitCause' | 'incarnationId' | 'wslDistro'>
    | undefined,
  retiredIncarnations: Map<string, RetiredPtyIncarnation>,
  log: ((event: string, details: Record<string, unknown>) => void) | undefined
): void {
  if (!session) {
    return
  }
  // An attached client logs `session-exited` when it hears the exit; one no client heard (a pane not
  // reopened since a relaunch, whose distro then stopped) would otherwise leave daemon.log no line.
  if (!session.hasAttachedClients) {
    log?.('session-exited', {
      sessionId,
      code: session.exitCode ?? 0,
      ...sessionExitCauseLogFields(session.exitCause),
      attached: false,
      ...(session.wslDistro ? { wslBridge: true } : {})
    })
  }
  pruneRetiredPtyIncarnations(retiredIncarnations)
  retiredIncarnations.set(sessionId, {
    incarnationId: session.incarnationId,
    code: session.exitCode ?? 0,
    expiresAt: Date.now() + REMOTE_FOREGROUND_TOMBSTONE_RETENTION_MS
  })
}
