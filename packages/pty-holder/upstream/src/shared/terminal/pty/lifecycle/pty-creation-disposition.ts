// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/lifecycle/pty-creation-disposition.ts

export type PtyCreationDisposition =
  | { kind: 'no-fork' }
  | { kind: 'unknown'; recover?: () => Promise<void> }
  // Exact native call threw without exporting a handle; physical outcome is unknown.
  | { kind: 'failed'; completion: Promise<void>; recover?: () => Promise<void> }
  | {
      kind: 'physical'
      completion: Promise<void>
      exitCode: () => number | null
      recover?: () => Promise<void>
    }
