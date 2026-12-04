import type { DraftState, PtyEffect } from '@loom/pty-holder-protocol/pty-host-contract'
import type { WriteReceipt, WriteStage } from '@loom/pty-holder-protocol/write-receipts'
import { guardAgentPromptSubmit } from './upstream/src/main/runtime/terminal/input/terminal-agent-prompt-guards'

export type HolderAgentPromptPort = ReturnType<typeof createHolderAgentPromptPort>

export function createHolderAgentPromptPort(
  inspectDraft: (pasted?: string) => Promise<DraftState>,
  paste: (text: string) => Promise<PtyEffect>,
  submit: () => Promise<PtyEffect>,
  skip: (stage: WriteStage, reason: string) => Promise<WriteReceipt>,
  checkNow: () => string | null,
  text: string,
  recoverExact = false
) {
  return {
    async beforeWrite() {
      if (await inspectDraft() === 'empty') return true
      await skip('paste', 'paste_preflight_failed')
      await skip('submit', 'paste_not_accepted')
      return false
    },
    async writePaste(prompt: string) {
      const effect = await paste(prompt)
      if (effect.kind === 'accepted') return true
      if (effect.kind === 'refused') await skip('paste', effect.reason)
      await skip('submit', 'paste_not_accepted')
      return false
    },
    guardAgentPromptSubmit: () => guardAgentPromptSubmit(async () =>
      await inspectDraft(text) === 'exact' ? null : 'submit_preflight_failed', checkNow),
    async writeSubmit() {
      const effect = await submit()
      if (effect.kind === 'refused') await skip('submit', effect.reason)
    },
    async recordSubmitHold(reason: string) {
      if (recoverExact && reason === 'submit_preflight_failed' && !checkNow() && await inspectDraft(text) === 'exact') {
        const effect = await submit()
        if (effect.kind !== 'refused') return
      }
      await skip('submit', reason)
    }
  }
}
