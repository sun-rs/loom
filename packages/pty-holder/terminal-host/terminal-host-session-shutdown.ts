// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-shutdown.ts

import type { Session } from '../sessions/session'
import type { TakePendingOutputResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { killWithDescendantSweep } from '../upstream/src/main/pty/process-retirement/pty-descendant-termination'
import { terminateShutdownDescendants } from '../sessions/terminal-descendant-shutdown'

async function disposeLiveSession(session: Session): Promise<void> {
  if (!session.beginTermination() && !session.isAlive) {
    await session.forceKillAndDisposeSubprocess()
    return
  }
  await shutdownOwnedTerminalProcess({
    pid: session.pid,
    isAlive: () => session.isAlive,
    close: () => session.forceKillAndDisposeSubprocess()
  })
}

export async function shutdownOwnedTerminalProcess(owner: {
  pid: number
  isAlive: () => boolean
  close: () => Promise<void>
}): Promise<void> {
  try {
    await killWithDescendantSweep(owner.pid, () => {}, {
      ownsRoot: owner.isAlive,
      terminateDescendants: (snapshot) => terminateShutdownDescendants(snapshot, false),
      awaitEscalation: true
    })
  } finally {
    await owner.close()
  }
}

function checkpointTerminalHostSessions(
  sessions: ReadonlyMap<string, Session>,
  onFinalCheckpoint?: (
    sessionId: string,
    snapshot: TerminalSnapshot,
    records: TakePendingOutputResult['records']
  ) => void
): void {
  if (!onFinalCheckpoint) {
    return
  }
  for (const [sessionId, session] of sessions) {
    if (!session.isAlive) {
      continue
    }
    const take = session.takePendingOutput(true, { teardownSnapshot: true })
    if (!take?.snapshot) {
      continue
    }
    try {
      onFinalCheckpoint(sessionId, take.snapshot, take.records)
    } catch {
      // Final checkpoints are best-effort and must not block native teardown.
    }
  }
}

async function disposeTerminalHostSessions(
  sessions: Iterable<Session>,
  isAlreadyTracked?: (session: Session) => boolean
): Promise<void> {
  const results = await Promise.allSettled(
    [...sessions].map(async (session) => {
      session.detachAllClients()
      if (isAlreadyTracked?.(session)) {
        return
      }
      // Keep live native owners until physical exit; release exited handles without signalling recycled PIDs.
      if (session.isAlive) {
        await disposeLiveSession(session)
      } else {
        session.disposeSubprocess()
      }
    })
  )
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (rejected) {
    throw rejected.reason
  }
}

export async function shutdownTerminalHostSessions(
  sessions: ReadonlyMap<string, Session>,
  onFinalCheckpoint?: (
    sessionId: string,
    snapshot: TerminalSnapshot,
    records: TakePendingOutputResult['records']
  ) => void,
  isAlreadyTracked?: (session: Session) => boolean
): Promise<void> {
  checkpointTerminalHostSessions(sessions, onFinalCheckpoint)
  await disposeTerminalHostSessions(sessions.values(), isAlreadyTracked)
}
