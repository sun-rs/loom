// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/title/providers/dsh-terminal-title.ts

/** DSH Chat useTerminalTitle uses prefix/whale/session. Whale identity must outrank Gemini’s working ✦ because DSH uses it for idle. Capture: src/main/runtime/__fixtures__/dsh-tui-ready-no-key.txt. */
export const DSH_WHALE = '\u{1F40B}' // 🐋

export function isDshTerminalTitle(title: string): boolean {
  return title.includes(DSH_WHALE)
}
