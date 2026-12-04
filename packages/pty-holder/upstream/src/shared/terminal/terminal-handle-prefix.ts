// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/terminal-handle-prefix.ts

// Dependency-light leaf so CLI startup avoids the session-address codec's zod graph.
export function isTerminalHandle(token: string): boolean {
  return token.startsWith('term_')
}
