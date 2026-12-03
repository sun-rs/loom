// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/process-retirement/idle-pty-teardown-refusal.ts

export type PosixIdlePtyGuard = {
  shellPids: ReadonlySet<number>
  verifyIdle: () => void
}

export class IdlePtyTeardownRefusal extends Error {
  constructor(readonly reason: 'running_work' | 'unverifiable') {
    super(
      reason === 'running_work' ? 'Terminal work is running' : 'Terminal idle state is unverifiable'
    )
  }
}
