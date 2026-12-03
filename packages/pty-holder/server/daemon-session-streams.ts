// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-session-streams.ts

import { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import type { DaemonClientConnections } from './daemon-client-connections'
import { DaemonSessionAttachments } from './daemon-session-attachments'
import type { TerminalHost } from '../terminal-host/terminal-host'

type SessionStreamParts = {
  host: TerminalHost
  connections: () => DaemonClientConnections
}

/** PTY output to attached clients: the batcher plus background facts that share its order. */
export function createDaemonSessionStreams(parts: SessionStreamParts): {
  attachments: DaemonSessionAttachments
  streamDataBatcher: DaemonStreamDataBatcher
} {
  const attachments = new DaemonSessionAttachments(parts.host)
  const streamDataBatcher = new DaemonStreamDataBatcher(
    (clientId) => parts.connections().get(clientId),
    {
      // Keep-tail drops and gaps are scoped to an individual client. A slow mirror never
      // pauses the shared PTY or the other view of it.
      isSessionDroppable: () => true,
      incarnationOf: (sessionId) => parts.host.sessionIncarnation(sessionId)
    }
  )
  return { attachments, streamDataBatcher }
}
