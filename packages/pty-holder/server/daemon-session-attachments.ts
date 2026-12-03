// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-session-attachments.ts

import { performance } from 'node:perf_hooks'
import type { TerminalHost } from '../terminal-host/terminal-host'

export class DaemonSessionAttachments {
  private readonly attachedBySession = new Map<string, Map<string, symbol>>()
  private readonly lastInputAtBySessionId = new Map<string, number>()

  constructor(private readonly host: TerminalHost) {}

  attach(sessionId: string, clientId: string, token: symbol): void {
    const attached = this.attachedBySession.get(sessionId) ?? new Map<string, symbol>()
    const previous = attached.get(clientId)
    attached.set(clientId, token)
    this.attachedBySession.set(sessionId, attached)
    if (previous) this.host.detach(sessionId, previous)
  }

  recordInput(sessionId: string): void {
    this.lastInputAtBySessionId.set(sessionId, performance.now())
  }

  lastInputAt(sessionId: string): number | undefined {
    return this.lastInputAtBySessionId.get(sessionId)
  }

  clearInput(sessionId: string): void {
    this.lastInputAtBySessionId.delete(sessionId)
  }

  release(sessionId: string): void {
    this.attachedBySession.delete(sessionId)
    this.lastInputAtBySessionId.delete(sessionId)
  }

  detachSessionForClient(sessionId: string, clientId: string): void {
    const attached = this.attachedBySession.get(sessionId)
    const token = attached?.get(clientId)
    if (!attached || !token) return
    attached.delete(clientId)
    if (attached.size === 0) this.attachedBySession.delete(sessionId)
    this.host.detach(sessionId, token)
  }

  detachClientSessions(clientId: string): void {
    for (const sessionId of this.attachedBySession.keys()) {
      this.detachSessionForClient(sessionId, clientId)
    }
  }
}
