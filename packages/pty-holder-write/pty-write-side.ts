import type {
  DraftState,
  PtyEffect,
  PtySnapshot
} from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/pty-host-contract.ts'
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

export async function inspectDraft(
  owner: OwnerInput,
  actionId: string,
  expected: PtySnapshot,
  pastedText?: string,
  isCurrent: () => boolean = () => true
): Promise<DraftState> {
  if (!isCurrent()) return 'unknown'
  if (pastedText === undefined) {
    const draft = await owner.inspectDraft(actionId, expected)
    return isCurrent() ? draft : 'unknown'
  }
  const paste = preparePaste(pastedText)
  if (!paste) return 'unknown'
  const deadline = performance.now() + 2_000 + getTerminalPasteIngestMs(process.platform, paste.bytes.length)
  // Presentation can lag the write. Wait outside the input queue so human input and resize still run.
  while (isCurrent()) {
    const draft = await owner.inspectDraft(actionId, expected, pastedText)
    if (!isCurrent()) return 'unknown'
    if (draft !== 'unknown' || performance.now() >= deadline) return draft
    await waitForAgentPromptDelay(25)
  }
  return 'unknown'
}

export async function paste(
  owner: OwnerInput, actionId: string, expected: PtySnapshot, text: string
): Promise<PtyEffect> {
  return toEffect(await owner.paste(actionId, expected, text))
}

export async function submit(
  owner: OwnerInput, actionId: string, expected: PtySnapshot
): Promise<PtyEffect> {
  return toEffect(await owner.submit(actionId, expected))
}

export function releaseWrite(owner: OwnerInput, actionId: string): Promise<void> {
  return owner.releaseWrite(actionId)
}
