// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts

type ParsedDaemonPid = { pid: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parseDaemonPidFile(contents: string): ParsedDaemonPid | null {
  const trimmed = contents.trim()
  try {
    const parsed = JSON.parse(trimmed)
    if (isRecord(parsed) && typeof parsed.pid === 'number' && Number.isFinite(parsed.pid)) {
      return { pid: parsed.pid }
    }
  } catch {
    // Legacy daemons wrote the pid file as a bare integer.
  }

  const pid = Number(trimmed)
  return Number.isSafeInteger(pid) && pid > 0 ? { pid } : null
}
