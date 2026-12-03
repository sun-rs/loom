// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/health/daemon-health-identity.ts

export function ptySpawnHealthPlatformCoverage(): 'pty-spawn' | 'handshake' {
  // Windows preflight skips the PTY spawn probe.
  return process.platform === 'win32' ? 'handshake' : 'pty-spawn'
}
