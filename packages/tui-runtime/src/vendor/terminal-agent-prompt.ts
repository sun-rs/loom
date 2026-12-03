/*
 * MIT License
 *
 * Copyright (c) 2026 Lovecast Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * StablyAI Orca commit 833d887e90db420292bc6613006c615cd7e9e9a1
 * Source: src/main/runtime/terminal/input/terminal-agent-prompt.ts
 */

import type { PtyHost, PtySnapshot } from '../pty-host.ts'
import {
  buildAcceptedAgentPromptDelivery,
  type RuntimeTerminalPromptDelivery
} from './agent-prompt-submission-verification.ts'
import {
  createAgentPromptWritabilityGuard,
  guardAgentPromptSubmit
} from './terminal-agent-prompt-guards.ts'

type RuntimeAgentPromptWriteOptions = {
  readonly requestId: string
  readonly guard: () => boolean
  readonly onInputAccepted?: (receipt: {
    handle: string
    accepted: true
    bytesWritten: number
    prompt: RuntimeTerminalPromptDelivery
  }) => void
  readonly onSubmitAttempt?: () => void
  readonly onSubmitWritten?: () => void
}

type TwoStepResult =
  | { readonly kind: 'written' }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'verifying'; readonly reason: string; readonly enter: 'not_sent' | 'unknown' }

export async function writeTerminalAgentPrompt(
  host: PtyHost,
  baseline: PtySnapshot,
  pastePayload: string,
  options: RuntimeAgentPromptWriteOptions
): Promise<TwoStepResult> {
  const { assertWritable, beforeWrite } = createAgentPromptWritabilityGuard(host, baseline, options.guard)
  const handle = host.binding.address
  const pasteByteLength = Buffer.byteLength(pastePayload, 'utf8')
  let pastedAt = 0
  let enteredAt = 0
  let withheldFor: string | null = null
  let pasteAttempted = false
  let submitAttempted = false
  let submitIssue = 'pty_effect_unknown'
  try {
    if (!await beforeWrite()) return { kind: 'refused', reason: 'pre_paste_fence_or_composer' }
    assertWritable()
    // Claude can lose the start of a large bracketed paste split across writes; send the whole frame together.
    const initialWrite = pastePayload
    pasteAttempted = true
    const paste = await host.paste(baseline, initialWrite)
    if (paste.kind === 'refused') return paste
    if (paste.kind === 'unknown') return { kind: 'verifying', reason: paste.reason, enter: 'not_sent' }
    pastedAt = Date.now()

    const lastWrite = (): Promise<boolean> => beforeWrite(pastePayload)
    const submitGuard = await guardAgentPromptSubmit(lastWrite, () => options.guard() ? null : 'enter_withheld')
    withheldFor = submitGuard.held
    const checkSubmitHoldNow = submitGuard.checkNow
    // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
    if (!withheldFor) {
      withheldFor = checkSubmitHoldNow?.() ?? null
      if (!withheldFor) {
        assertWritable()
        options.onSubmitAttempt?.()
        submitAttempted = true
        const entered = await host.submit(baseline)
        if (entered.kind === 'accepted') {
          enteredAt = Date.now()
          options.onSubmitWritten?.()
        } else if (entered.kind === 'refused') {
          withheldFor = entered.reason
        } else {
          submitIssue = entered.reason
        }
      }
    }
  } catch {
    if (!pasteAttempted) return { kind: 'refused', reason: 'pre_paste_unavailable' }
    if (!pastedAt) return { kind: 'verifying', reason: 'pty_effect_unknown', enter: 'not_sent' }
    if (!submitAttempted) withheldFor = 'enter_withheld'
  } finally {
    try { await host.releaseWrite?.() } catch { /* Releasing the viewer cannot undo a write. */ }
  }
  const submits = enteredAt ? 1 : 0
  const bytesWritten = pasteByteLength + submits
  const binding = host.binding
  const { inputAccepted } = buildAcceptedAgentPromptDelivery({
    requestId: options.requestId,
    foregroundAgent: binding.profile === 'agy' ? 'antigravity' : binding.profile,
    launchAgent: undefined,
    processIncarnation: binding.programEpoch,
    generation: baseline.connection,
    submit: withheldFor
      ? { pastedAt, withheldFor }
      : enteredAt ? { pastedAt, enteredAt } : { pastedAt, enter: 'unknown' }
  })
  options.onInputAccepted?.({ handle, accepted: true, bytesWritten, prompt: inputAccepted })
  if (withheldFor) return { kind: 'verifying', reason: withheldFor, enter: 'not_sent' }
  if (enteredAt) return { kind: 'written' }
  return { kind: 'verifying', reason: submitIssue, enter: 'unknown' }
}
