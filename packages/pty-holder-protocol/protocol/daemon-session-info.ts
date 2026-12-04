// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/daemon-session-info.ts

import type { AgentSessionOwnerBinding } from '../upstream/src/shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { SessionState, ShellReadyState } from './daemon-rpc-contract'
import type { WslGuestRoot } from '../upstream/src/shared/shell/wsl/wsl-guest-root-marker'

export type SessionInfo = {
  foregroundProcess?: string
  sessionId: string
  incarnationId?: string
  state: SessionState
  shellState: ShellReadyState
  isAlive: boolean
  terminalHandle?: string
  /** CUBE_PTY_PANE_KEY the PTY was spawned with; absent from daemons that predate it. */
  paneKey?: string
  wslDistro?: string | null
  /** Seen once in a WSL session's launch output; volatile metadata of this incarnation. */
  wslGuestRoot?: WslGuestRoot
  pid: number | null
  cwd: string | null
  cols: number
  rows: number
  createdAt: number
  agentSessionOwners?: AgentSessionOwnerBinding[]
}

/** Router/adapter metadata for legacy-session labels; never transmitted on the daemon wire. */
export type DaemonSessionInfo = SessionInfo & {
  protocolVersion: number
}
