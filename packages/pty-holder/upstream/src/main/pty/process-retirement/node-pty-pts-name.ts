// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/process-retirement/node-pty-pts-name.ts

/** Undeclared node-pty Unix slave path; absent on Windows and unsupported versions. */
export function readPtsName(proc: unknown): string | undefined {
  const value = (proc as { ptsName?: unknown } | null | undefined)?.ptsName
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
