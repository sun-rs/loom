// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/lifecycle/retired-pty-incarnations.ts

export type RetiredPtyIncarnation = {
  incarnationId: string
  code: number
  expiresAt: number
}

const MAX_RETIRED_PTY_INCARNATIONS = 1000

/** Drop expired exit evidence and cap retained records during long-lived hosts. */
export function pruneRetiredPtyIncarnations(
  records: Map<string, RetiredPtyIncarnation>,
  now = Date.now()
): void {
  for (const [id, record] of records) {
    if (record.expiresAt <= now) {
      records.delete(id)
    }
  }
  while (records.size > MAX_RETIRED_PTY_INCARNATIONS) {
    const oldest = records.keys().next().value
    if (oldest === undefined) {
      break
    }
    records.delete(oldest)
  }
}
