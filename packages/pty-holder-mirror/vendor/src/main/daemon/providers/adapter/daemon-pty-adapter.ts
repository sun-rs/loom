// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/adapter/daemon-pty-adapter.ts

import type { DaemonEvent } from '@loom/pty-holder-protocol/protocol/daemon-stream-events'
import type { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'

export function setupEventRouting(client: DaemonClient, id: string, emit: (event: DaemonEvent) => void) {
  return client.onEvent((raw) => {
    const event = raw as DaemonEvent
    if (event?.type !== 'event' || event.sessionId !== id) {
      return
    }
    if (event.event === 'data') {
      emit({
        ...event,
        payload: {
          data: event.payload.data,
          ...((event.payload.rawLength ?? event.payload.sequenceChars) === undefined
            ? {}
            : { rawLength: event.payload.rawLength ?? event.payload.sequenceChars }),
          ...(event.payload.transformed ? { transformed: true } : {}),
          ...(event.payload.seq === undefined ? {} : { seq: event.payload.seq })
        }
      })
    } else if (event.event === 'dataGap' || event.event === 'inputClosed' ||
               event.event === 'exit' || event.event === 'terminalError') {
      emit(event)
    }
  })
}
