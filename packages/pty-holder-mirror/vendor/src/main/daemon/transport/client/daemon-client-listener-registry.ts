// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/transport/client/daemon-client-listener-registry.ts

// Track registrations separately so each disposer removes only its own copy of a repeated listener.
export class DaemonClientListeners<T> {
  private listeners: T[] = []

  add(listener: T): () => void {
    this.listeners.push(listener)
    return () => {
      const idx = this.listeners.indexOf(listener)
      if (idx !== -1) {
        this.listeners.splice(idx, 1)
      }
    }
  }

  each(visit: (listener: T) => void): void {
    for (const listener of this.listeners) {
      visit(listener)
    }
  }

  /** Each listener runs alone: one that throws never stops the rest, or fails its caller. */
  eachIsolated(visit: (listener: T) => void): void {
    for (const listener of this.listeners) {
      try {
        visit(listener)
      } catch {
        // A watcher's failure stays its own.
      }
    }
  }
}
