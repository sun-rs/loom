// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/daemon-pty-router-events.ts

import type { PtyIncarnationId } from '../upstream/src/shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '../upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause'

export type DaemonPtyRouterDataEvent = {
  id: string
  data: string
  sequenceChars?: number
  transformed?: boolean
  seq?: number
}

export type DaemonPtyRouterExitEvent = {
  id: string
  code: number
  incarnationId?: PtyIncarnationId
  /** Absent from a daemon predating exit causes; readers fall back to `unknown`. */
  cause?: TerminalExitCause
  /** Main ended the session to restart the daemon; the pane stays for its next process. */
  replacedByRestart?: true
  /** The session's host went away (a WSL bridge pane's distro stopped); its pane and history stay to cold-restore. */
  hostLost?: true
}
