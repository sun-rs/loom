// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/terminal-handle-prefix.ts

import { STRUCTURED_WORKER_HANDLE_PREFIX } from '../orchestration/workers/structured-worker-handle'

// Dependency-light leaf so CLI startup avoids the session-address codec's zod graph.
const TERMINAL_HANDLE_PREFIXES = ['term_', STRUCTURED_WORKER_HANDLE_PREFIX] as const

export function isTerminalHandle(token: string): boolean {
  return TERMINAL_HANDLE_PREFIXES.some((prefix) => token.startsWith(prefix))
}
