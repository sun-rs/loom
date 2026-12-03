// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/transport/stream/daemon-stream-held-refill.ts

import type { StreamWriteChunk } from '@loom/pty-holder-protocol/transport/framing/daemon-stream-data-split'

export class DaemonStreamHeldRefill {
  private readonly armed = new Map<string, symbol>()

  constructor(private readonly flush: (clientId: string) => void) {}

  arm(
    clientId: string,
    noopFrame: StreamWriteChunk,
    write: (line: StreamWriteChunk, complete: () => void) => void
  ): void {
    if (this.armed.has(clientId)) {
      return
    }
    const refill = Symbol()
    this.armed.set(clientId, refill)
    // A real no-op frame waits for preceding writes; an empty write can complete immediately.
    write(noopFrame, () => {
      if (this.armed.get(clientId) !== refill) {
        return
      }
      this.armed.delete(clientId)
      this.flush(clientId)
    })
  }

  clear(clientId?: string): void {
    if (clientId === undefined) {
      this.armed.clear()
    } else {
      this.armed.delete(clientId)
    }
  }
}
