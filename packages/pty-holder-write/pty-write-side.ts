import type {
  DraftState,
  PtyEffect,
  PtySnapshot
} from '@loom/pty-holder-protocol/pty-host-contract'
import type { WritePort } from '@loom/pty-holder-protocol/write-port'
import type { OwnerInput } from './owner-input.ts'
import { preparePaste } from './paste-payload.ts'
import { getTerminalPasteIngestMs } from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'
import { waitForAgentPromptDelay } from './upstream/src/main/runtime/terminal/input/agent-prompt-signals.ts'
import type { WriteReceipt } from './write-receipts.ts'

function toEffect(receipt: WriteReceipt): PtyEffect {
  switch (receipt.outcome) {
    case 'full': return { kind: 'accepted' }
    case 'zero': return { kind: 'refused', reason: receipt.reason }
    default: return { kind: 'unknown', reason: receipt.reason }
  }
}

const alwaysCurrent = () => true

export async function inspectDraft(
  owner: OwnerInput,
  actionId: string,
  expected: PtySnapshot,
  pastedText?: string,
  isCurrent: () => boolean = alwaysCurrent
): Promise<DraftState> {
  const paste = pastedText === undefined ? null : preparePaste(pastedText)
  if (pastedText !== undefined && !paste) return 'unknown'
  const startup = pastedText === undefined && isCurrent !== alwaysCurrent && expected.binding.profile === 'claude'
  const deadline = performance.now() + (startup ? 5_000 : 2_000 + getTerminalPasteIngestMs(process.platform, paste?.bytes.length ?? 0))
  // Presentation can lag the write. Wait outside the input queue so human input and resize still run.
  while (isCurrent()) {
    const draft = await owner.inspectDraft(actionId, expected, pastedText, startup)
    if (!isCurrent()) return 'unknown'
    if (draft !== 'unknown' || performance.now() >= deadline || (pastedText === undefined && !startup)) return draft
    await waitForAgentPromptDelay(25)
  }
  return 'unknown'
}

export async function paste(
  owner: OwnerInput, actionId: string, expected: PtySnapshot, text: string, isCurrent?: () => boolean
): Promise<PtyEffect> {
  return toEffect(await owner.paste(actionId, expected, text, isCurrent))
}

export async function submit(
  owner: OwnerInput, actionId: string, expected: PtySnapshot, isCurrent?: () => boolean
): Promise<PtyEffect> {
  return toEffect(await owner.submit(actionId, expected, isCurrent))
}

export function releaseWrite(owner: OwnerInput, actionId: string): Promise<void> {
  return owner.releaseWrite(actionId)
}

/** One port delegates every action to the same physical session owner. */
export function createWritePort(owner: OwnerInput): WritePort {
  return {
    manualWrite: (data, admit) => owner.manualWrite(data, admit),
    resize: (cols, rows, admit) => owner.resize(cols, rows, admit),
    automaticReply: (data, terminalQueryReply) => owner.automaticReply(data, terminalQueryReply),
    observeOutput: () => owner.observeOutput(),
    invalidate: () => owner.invalidate(),
    inspectDraft: (actionId, expect, pastedText, isCurrent) =>
      inspectDraft(owner, actionId, expect, pastedText, isCurrent),
    paste: (actionId, expect, text, isCurrent) => paste(owner, actionId, expect, text, isCurrent),
    submit: (actionId, expect, isCurrent) => submit(owner, actionId, expect, isCurrent),
    releaseWrite: (actionId) => releaseWrite(owner, actionId),
    skipWrite: (actionId, stage, reason, isCurrent) => owner.skipWrite(actionId, stage, reason, isCurrent),
    lookupReceipt: (actionId) => owner.lookupReceipt(actionId)
  }
}
