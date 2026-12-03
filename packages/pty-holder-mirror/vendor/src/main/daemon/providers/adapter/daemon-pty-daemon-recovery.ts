// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/adapter/daemon-pty-daemon-recovery.ts

export abstract class DaemonPtyDaemonRecovery {
  protected activeSessionIds = new Set<string>()
  protected sessionsAwaitingDaemonRecovery = new Set<string>()
  protected recoveryClosed = false
  private writeRecoveryAttempted = false
  private writeRecoveryPromise: Promise<void> | null = null

  protected abstract ensureConnected(): Promise<void>
  protected abstract emitWriteUnavailable(id: string): void
  protected abstract reportRecoveryError(error: unknown): void

  protected reconnectAfterWriteFailure(): void {
    if (
      this.writeRecoveryPromise ||
      this.writeRecoveryAttempted ||
      this.recoveryClosed
    ) {
      return
    }
    this.writeRecoveryAttempted = true
    // Notify every pane before clearing active IDs so sibling recovery passes the renderer's liveness gate.
    this.notifyActiveSessionsWriteUnavailable()
    const recovery = this.ensureConnected()
      .catch((error: unknown) => this.reportRecoveryError(error))
      .finally(() => {
        if (this.writeRecoveryPromise === recovery) {
          this.writeRecoveryPromise = null
        }
      })
    this.writeRecoveryPromise = recovery
  }

  // Reconnect on endpoint loss without waiting for input; only daemon-gone errors permit respawn.
  protected recoverAfterEndpointLoss(): void {
    if (this.activeSessionIds.size > 0) {
      this.reconnectAfterWriteFailure()
    }
  }

  protected notifyActiveSessionsWriteUnavailable(): void {
    // Snapshot IDs before callbacks mutate the set so no sibling misses recovery.
    const ids = [...this.activeSessionIds]
    for (const id of ids) {
      this.sessionsAwaitingDaemonRecovery.add(id)
      this.emitWriteUnavailable(id)
    }
  }

  protected clearSessionAwaitingDaemonRecovery(sessionId: string): void {
    this.sessionsAwaitingDaemonRecovery.delete(sessionId)
    if (this.sessionsAwaitingDaemonRecovery.size === 0) {
      this.writeRecoveryAttempted = false
    }
  }

}
