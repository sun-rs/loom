// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/links/terminal-osc-link-ranges.ts

export type TerminalOscLinkRange = {
  row: number
  startCol: number
  endCol: number
  uri: string
}

export function isTerminalOscLinkRanges(value: unknown): value is TerminalOscLinkRange[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        entry != null &&
        typeof entry === 'object' &&
        Number.isInteger((entry as TerminalOscLinkRange).row) &&
        Number.isInteger((entry as TerminalOscLinkRange).startCol) &&
        Number.isInteger((entry as TerminalOscLinkRange).endCol) &&
        typeof (entry as TerminalOscLinkRange).uri === 'string'
    )
  )
}
