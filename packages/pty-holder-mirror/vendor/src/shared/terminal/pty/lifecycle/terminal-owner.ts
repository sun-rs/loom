// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/lifecycle/terminal-owner.ts

export type TerminalOwner = 'shell'

export function parseTerminalOwner(value: unknown): TerminalOwner | undefined {
  return value === 'shell' ? value : undefined
}
