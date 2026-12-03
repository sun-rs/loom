// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/providers/working-directory/path-safety.ts

import { posix, win32 } from 'node:path'

// Default terminals and hidden probes share this boundary to prevent unbounded discovery from root-like cwd.
export function isRootLikePath(path: string | null | undefined): boolean {
  const trimmed = path?.trim() ?? ''
  if (!trimmed) {
    return true
  }
  // Roots are their own parent; check both platform syntaxes even on a foreign host.
  const normalized = posix.normalize(trimmed)
  return posix.dirname(normalized) === normalized || win32.dirname(trimmed) === trimmed
}
