// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/process-retirement/pending-pty-group-sweep.ts

/** Holds PTY teardown until an in-flight group sweep settles: closing the master first hangs up the root, and the sweep then skips its groups. */
export class PendingPtyGroupSweep {
  private pending: Promise<void> | null = null

  track(sweep: Promise<void>): Promise<void> {
    this.pending = sweep
    const settled = (): void => {
      if (this.pending === sweep) {
        this.pending = null
      }
    }
    sweep.then(settled, settled)
    return sweep
  }

  afterSettled(teardown: () => void): void {
    if (this.pending) {
      this.pending.then(teardown, teardown)
      return
    }
    teardown()
  }
}
