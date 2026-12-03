// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/terminal-host/terminal-host-session-cwd.ts

import { resolveProcessCwd } from '../upstream/src/main/providers/working-directory/process-cwd'
import type { Session } from '../sessions/session'

export async function resolveTerminalHostSessionCwd(session: Session): Promise<string | null> {
  const tracked = session.getCwd()
  if (tracked) {
    return tracked
  }
  const resolved = await resolveProcessCwd(session.pid)
  return resolved || null
}
