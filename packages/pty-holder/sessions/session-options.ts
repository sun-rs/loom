// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/sessions/session-options.ts

import type { SubprocessHandle } from './session-subprocess-handle'
import type { TuiAgent } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/catalog/tui-agent'
import type { PtyStartupIngressIntent } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-intent'
import type { PtyOwnerBackend } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/pty-owner-backend'

import type { Session } from './session'

export type SessionOptions = {
  initializeSession?: (session: Session) => void
  sessionId: string
  cols: number
  rows: number
  terminalHandle?: string
  launchAgent?: TuiAgent
  subprocess: SubprocessHandle
  shellReadySupported: boolean
  shellReadyTimeoutMs?: number
  /** Use the daemon file log: detached stdio is ignored. */
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
  historySeedChunks?: readonly string[]
  scrollback?: number
  wslDistro?: string
  // Let the host reap exited sessions and their scrollback emulators.
  onExit?: (code: number) => void
  startupIngress?: PtyStartupIngressIntent
  ownerBackend?: PtyOwnerBackend
}
