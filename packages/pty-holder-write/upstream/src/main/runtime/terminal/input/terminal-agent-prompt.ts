// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt.ts

import { AGENT_PROMPT_SUBMIT, iterateAgentPromptPasteChunks } from '../../../../shared/agent-launch/startup/agent-prompt-injection.ts'
import { waitForAgentPromptDelay } from './agent-prompt-signals.ts'

type PromptWrite = {
  assertWritable(written: number): void | false
  write(bytes: Buffer): number
}

const PTY_WRITE_STALL_MS = 25_000

export async function writeTerminalAgentPromptPaste(text: string, options: PromptWrite): Promise<number> {
  options.assertWritable(0)
  let stallDeadline = performance.now() + PTY_WRITE_STALL_MS
  let total = 0
  for (const chunk of iterateAgentPromptPasteChunks(text)) {
    for (let remaining = Buffer.from(chunk, 'utf8'); remaining.length;) {
      try {
        const written = options.write(remaining)
        if (!Number.isSafeInteger(written) || written < 1 || written > remaining.length) return written === 0 ? total : NaN
        total += written
        remaining = remaining.subarray(written)
        stallDeadline = performance.now() + PTY_WRITE_STALL_MS
      } catch (error) {
        if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes((error as NodeJS.ErrnoException)?.code ?? '')) throw error
        // As in Orca's POLLOUT loop, only bytes written renew the stall budget.
        let ready: void | false
        do {
          if (performance.now() >= stallDeadline) return total
          await waitForAgentPromptDelay(10)
          try { ready = options.assertWritable(total) } catch { return total }
        } while (ready === false)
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
  options.assertWritable(0)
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
