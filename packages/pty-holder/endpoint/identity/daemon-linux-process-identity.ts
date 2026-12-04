// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/agent-hooks/installation/locking/managed-hook-owner-identity.ts

import { readFile } from 'node:fs/promises'

export function parseLinuxStartTicks(statLine: string): string | null {
  const commandEnd = statLine.lastIndexOf(')')
  if (commandEnd === -1) {
    return null
  }
  // Field 22 is index 19 after removing pid and the parenthesized command.
  const startTicks = statLine
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/)[19]
  return startTicks ?? null
}

export async function readBootIdentity(): Promise<string | undefined> {
  if (process.platform === 'linux') {
    try {
      const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
      return bootId || undefined
    } catch {
      return undefined
    }
  }

  return undefined
}
