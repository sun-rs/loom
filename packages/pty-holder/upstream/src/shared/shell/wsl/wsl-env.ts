// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/shell/wsl/wsl-env.ts

export function addWslEnvKeys(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): void {
  const existing = env.WSLENV ?? process.env.WSLENV ?? ''
  const tokens = existing.split(':').filter(Boolean)
  const tokenNames = new Set(tokens.map((token) => token.split('/')[0]))

  for (const key of keys) {
    // Compare by name so a flagged key never duplicates or rewrites an existing entry.
    const name = key.split('/')[0]
    if (!tokenNames.has(name)) {
      tokens.push(key)
      tokenNames.add(name)
    }
  }

  env.WSLENV = tokens.join(':')
}
