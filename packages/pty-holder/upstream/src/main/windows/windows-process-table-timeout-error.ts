// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/windows/windows-process-table-timeout-error.ts

/** A snapshot that was only slow (timed out, or refused behind one still running), not broken. */
export class WindowsProcessTableTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WindowsProcessTableTimeoutError'
  }
}
