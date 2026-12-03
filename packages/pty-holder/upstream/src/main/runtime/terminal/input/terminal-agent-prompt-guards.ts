// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts

export async function guardAgentPromptSubmit(
  readAgentPromptSubmitHold: () => Promise<string | null>,
  checkNow: () => string | null
): Promise<{ held: string | null; checkNow: (() => string | null) | null }> {
  const held = await readAgentPromptSubmitHold()
  if (held) {
    return { held, checkNow: null }
  }
  return {
    held: null,
    checkNow
  }
}
