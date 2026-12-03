// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-tombstones.ts

export class TerminalHostTombstones {
  private readonly killed = new Map<string, number>()

  constructor(private readonly capacity: number) {}

  clearForCreate(sessionId: string): void {
    this.killed.delete(sessionId)
  }

  record(sessionId: string): void {
    this.killed.delete(sessionId)
    this.killed.set(sessionId, Date.now())
    if (this.killed.size <= this.capacity) {
      return
    }
    const oldest = this.killed.keys().next().value
    if (oldest) {
      this.killed.delete(oldest)
    }
  }

  has(sessionId: string): boolean {
    return this.killed.has(sessionId)
  }

  clear(): void {
    this.killed.clear()
  }
}
