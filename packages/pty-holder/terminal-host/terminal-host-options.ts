// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-options.ts

import type { PtyCreationDisposition } from '../upstream/src/shared/terminal/pty/lifecycle/pty-creation-disposition'
import type { StartupCommandDelivery } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '@loom/pty-holder-protocol/upstream/src/shared/agent-launch/catalog/tui-agent'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import type { TakePendingOutputResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'

import type { Session } from '../sessions/session'

export type TerminalHostOptions = {
  initializeSession?: (session: Session) => void
  spawnSubprocess: (opts: {
    sessionId: string
    cols: number
    rows: number
    cwd?: string
    env?: Record<string, string>
    envToDelete?: string[]
    command?: string
    startupCommandDelivery?: StartupCommandDelivery
    launchAgent?: TuiAgent
    shellOverride?: string
    terminalShellArgs?: string[]
    terminalWindowsWslDistro?: string | null
    terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
    onCreationDisposition?: (disposition: PtyCreationDisposition) => void
    assertCreateAllowed?: () => void
    isCanceled?: () => boolean
    cancelSignal?: AbortSignal
  }) => SubprocessHandle | Promise<SubprocessHandle>
  // Login-session death detection needs exits even when no viewer is attached.
  onSessionReaped?: (sessionId: string) => void
  /** A watched foreground agent's process exited; the session itself lives on. */
  onSessionForegroundChange?: (sessionId: string) => void
  /** Use an injected file-log sink because detached daemon stdio is ignored. */
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
  // Finish shutdown checkpoints in-process before native teardown.
  onFinalCheckpoint?: (
    sessionId: string,
    snapshot: TerminalSnapshot,
    records: TakePendingOutputResult['records']
  ) => void
  // Allow deterministic eviction tests without creating thousands of sessions.
  maxTombstones?: number
}
