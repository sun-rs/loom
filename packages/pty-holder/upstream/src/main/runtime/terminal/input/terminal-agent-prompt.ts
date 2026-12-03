// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt.ts

import type { HolderAgentPromptPort } from '../../../../../../holder-agent-prompt-port'

export async function writeTerminalAgentPrompt(
  pastePayload: string,
  { beforeWrite, writePaste, guardAgentPromptSubmit, writeSubmit, recordSubmitHold }: HolderAgentPromptPort
): Promise<void> {
  let withheldFor: string | null = null
  if (!(await beforeWrite())) return
  // Claude can lose the start of a large bracketed paste split across writes; send the whole frame together.
  const initialWrite = pastePayload
  if (!(await writePaste(initialWrite))) return
  const submitGuard = await guardAgentPromptSubmit()
  withheldFor = submitGuard.held
  const checkSubmitHoldNow = submitGuard.checkNow
  // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
  if (!withheldFor) {
    withheldFor = checkSubmitHoldNow?.() ?? null
    if (!withheldFor) await writeSubmit()
  }
  if (withheldFor) await recordSubmitHold(withheldFor)
}
