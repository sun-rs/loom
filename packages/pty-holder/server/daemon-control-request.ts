// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-control-request.ts

import { readTerminalStartFailure } from '@loom/pty-holder-protocol/upstream/src/shared/terminal/pty/lifecycle/terminal-start-failure'
import type { Socket } from 'node:net'
import { NOTIFY_PREFIX, type DaemonRequest } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import { encodeNdjson } from '@loom/pty-holder-protocol/upstream/src/shared/json-stream/main-process-ndjson-framer'

export async function answerDaemonControlRequest(
  socket: Socket,
  request: DaemonRequest,
  route: () => Promise<unknown>,
  onReply: () => void
): Promise<void> {
  const isNotify = request.id.startsWith(NOTIFY_PREFIX)
  try {
    const result = await route()
    if (!isNotify) {
      socket.write(encodeNdjson({ id: request.id, ok: true, payload: result }), onReply)
    }
  } catch (error) {
    if (!isNotify) {
      socket.write(
        encodeNdjson({
          id: request.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...(readTerminalStartFailure(error)
            ? { terminalStartFailure: readTerminalStartFailure(error) }
            : {})
        })
      )
    }
  }
}
