// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/transport/stream/daemon-stream-backlog-probe.ts

/** Set CUBE_PTY_DAEMON_STREAM_BACKLOG_FILE to append queue and socket diagnostics as JSONL. */
import { appendFileSync } from 'node:fs'

/** Interleave pacing changes with periodic backlog samples. */
export function recordDaemonStreamBacklogEvent(
  event: string,
  detail: Record<string, unknown>
): void {
  const filePath = process.env.CUBE_PTY_DAEMON_STREAM_BACKLOG_FILE
  if (!filePath) {
    return
  }
  try {
    appendFileSync(filePath, `${JSON.stringify({ atMs: Date.now(), event, ...detail })}\n`)
  } catch {
    // Diagnostics must never break the daemon.
  }
}
