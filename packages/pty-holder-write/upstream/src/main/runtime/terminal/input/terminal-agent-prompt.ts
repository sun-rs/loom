// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt.ts

import { AGENT_PROMPT_SUBMIT } from '../../../../shared/agent-launch/startup/agent-prompt-injection.ts'

type PromptWrite = {
  assertWritable(): void
  write(bytes: Buffer): number
}

export function writeTerminalAgentPromptPaste(pastePayload: Buffer, options: PromptWrite): number {
  // Claude can lose the start of a large bracketed paste split across writes; send the whole frame together.
  options.assertWritable()
  return options.write(pastePayload)
}

const ENTER = Buffer.from(AGENT_PROMPT_SUBMIT, 'utf8')

export function writeTerminalAgentPromptSubmit(options: PromptWrite & {
  checkSubmitHoldNow(): string | null
  onSubmitWritten?(): void
}): number {
  options.assertWritable()
  // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
  const withheldFor = options.checkSubmitHoldNow()
  if (withheldFor) {
    return 0
  }
  const bytesWritten = options.write(ENTER)
  if (bytesWritten === ENTER.length) {
    options.onSubmitWritten?.()
  }
  return bytesWritten
}
