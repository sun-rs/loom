// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/observability/daemon-listener-registry.ts

export function removeDaemonListener<T>(listeners: T[], listener: T): void {
  const index = listeners.indexOf(listener)
  if (index !== -1) {
    listeners.splice(index, 1)
  }
}

export function notifyDaemonAuditListeners<T>(
  listeners: readonly ((value: T) => void)[],
  value: T
): void {
  for (const listener of listeners.slice()) {
    try {
      listener(value)
    } catch {
      // Audit observers cannot affect daemon operations.
    }
  }
}
