// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-listing.ts

import type { ClaimedAgentPtyOwnerRegistry } from '../upstream/src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import type { Session } from '../sessions/session'
import type { SessionInfo } from '@loom/pty-holder-protocol/protocol/daemon-session-info'

// Why a side table: only the listing reads it, and Session is at its max-lines cap.
const spawnPaneKeys = new WeakMap<Session, string>()

/** Records the CUBE_PTY_PANE_KEY a session was spawned with; reattaching never rewrites it. */
export function recordSessionSpawnPaneKey(session: Session, paneKey: string | undefined): void {
  if (paneKey) {
    spawnPaneKeys.set(session, paneKey)
  }
}

export function getSessionSpawnPaneKey(session: Session): string | null {
  return spawnPaneKeys.get(session) ?? null
}

export function listLiveTerminalHostSessions(
  sessions: ReadonlyMap<string, Session>,
  agentSessionOwners: ClaimedAgentPtyOwnerRegistry
): SessionInfo[] {
  const result: SessionInfo[] = []
  for (const session of sessions.values()) {
    if (!session.isAlive) {
      continue
    }
    const size = session.getAppliedSize()
    const paneKey = spawnPaneKeys.get(session)
    const foregroundProcess = session.getForegroundProcess({ cachedOnly: true })
    result.push({
      sessionId: session.sessionId,
      ...(foregroundProcess ? { foregroundProcess } : {}),
      incarnationId: session.incarnationId,
      // Terminating sessions still count as live but must not be adopted or restored.
      state: session.isTerminating ? 'exiting' : session.state,
      shellState: session.shellState,
      isAlive: true,
      ...(session.terminalHandle ? { terminalHandle: session.terminalHandle } : {}),
      ...(paneKey ? { paneKey } : {}),
      wslDistro: session.wslDistro,
      pid: session.pid,
      cwd: session.getCwd(),
      cols: size?.cols ?? 0,
      rows: size?.rows ?? 0,
      createdAt: session.createdAt,
      agentSessionOwners: agentSessionOwners.listForPty(session.sessionId)
    })
  }
  return result
}

export function hasLiveTerminalHostSessions(sessions: ReadonlyMap<string, Session>): boolean {
  let hasLive = false
  // Read every Session to preserve inventory error order.
  for (const session of sessions.values()) {
    hasLive = session.isAlive || hasLive
  }
  return hasLive
}
