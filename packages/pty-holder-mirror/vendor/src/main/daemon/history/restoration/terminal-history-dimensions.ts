// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/history/restoration/terminal-history-dimensions.ts

// Preserve recovery written under the older 1,000-column viewport limit.
const MAX_TERMINAL_HISTORY_COLS = 1_000
const MAX_TERMINAL_HISTORY_ROWS = 500

export function isValidTerminalHistorySize(cols: unknown, rows: unknown): boolean {
  return (
    Number.isSafeInteger(cols) &&
    (cols as number) >= 1 &&
    (cols as number) <= MAX_TERMINAL_HISTORY_COLS &&
    Number.isSafeInteger(rows) &&
    (rows as number) >= 1 &&
    (rows as number) <= MAX_TERMINAL_HISTORY_ROWS
  )
}
