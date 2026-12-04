// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt.ts

import { AGENT_PROMPT_SUBMIT, getAgentPromptSubmitDelayMs, iterateAgentPromptPasteChunks } from '../../../../shared/agent-launch/startup/agent-prompt-injection.ts'
import { waitForAgentPromptDelay } from './agent-prompt-signals.ts'

type PromptWrite = {
  assertWritable(): void
  write(bytes: Buffer): number
}

export async function writeTerminalAgentPromptPaste(text: string, byteLength: number, options: PromptWrite): Promise<number> {
  options.assertWritable()
  const deadline = performance.now() + getAgentPromptSubmitDelayMs(process.platform, byteLength)
  let total = 0
  for (const chunk of iterateAgentPromptPasteChunks(text)) {
    for (let remaining = Buffer.from(chunk, 'utf8'); remaining.length;) {
      try {
        const written = options.write(remaining)
        if (!Number.isSafeInteger(written) || written < 1 || written > remaining.length) return written === 0 ? total : NaN
        total += written
        remaining = remaining.subarray(written)
      } catch (error) {
        if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes((error as NodeJS.ErrnoException)?.code ?? '')) throw error
        if (performance.now() >= deadline) return total
        await waitForAgentPromptDelay(1)
        try { options.assertWritable() } catch { return total }
      }
    }
  }
  return total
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
