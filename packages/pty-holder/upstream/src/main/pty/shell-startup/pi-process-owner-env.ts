// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/shell-startup/pi-process-owner-env.ts

export const PI_PROCESS_OWNER_ENV_KEYS = [
  'ORCA_PI_STATUS_OWNED',
  'ORCA_PRIME_AGENT_STATUS_OWNED',
  'ORCA_PI_TITLE_MARKER_OWNED'
] as const

/** A new terminal is not a child agent in the pane that launched its host. */
export function stripPiProcessOwnerEnv(env: Record<string, string | undefined>): void {
  for (const key of PI_PROCESS_OWNER_ENV_KEYS) {
    delete env[key]
  }
}
