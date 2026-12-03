// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/process/muse-headless-command.ts

// Any exact exec token prevents the TUI: muse exec runs headlessly; flags before exec fail argument parsing.
// Match case-sensitively (EXEC can be a TUI prompt); a longer quoted prompt stays one token.
export function isMuseHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  return tokens.slice(1).some((token) => token === 'exec')
}
