// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-hello-fence.ts

import type { Socket } from 'node:net'
import { encodeNdjson } from '@loom/pty-holder-protocol/upstream/src/shared/json-stream/main-process-ndjson-framer'

/** The refusal a client retries: it reconnects and says hello again. */
export function retryableHelloRefusal(): string {
  return encodeNdjson({
    type: 'hello',
    ok: false,
    error: 'Daemon temporarily unavailable; reconnect',
    retryable: true
  })
}

/** Answers a hello once its fence settles: accepted when it admits the client, else turned away. */
export function answerAfterFence(
  socket: Socket,
  fence: Promise<boolean>,
  accept: () => void
): void {
  void fence.then((admitted) => {
    if (socket.destroyed) {
      return
    }
    if (admitted) {
      accept()
    } else {
      socket.end(retryableHelloRefusal())
    }
  })
}
