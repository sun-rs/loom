// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/daemon-pty-size.ts

const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24

export function isValidPtySize(cols: number, rows: number): boolean {
  return Number.isFinite(cols) && Number.isFinite(rows) && cols >= 1 && rows >= 1
}

export function normalizePtySize(cols: number, rows: number): { cols: number; rows: number } {
  if (isValidPtySize(cols, rows)) {
    return { cols, rows }
  }
  return { cols: DEFAULT_COLS, rows: DEFAULT_ROWS }
}
