import type { ActionReceipts, WriteReceipt } from '@loom/pty-holder-protocol/write-receipts'
import type { HolderSendResult } from '@loom/pty-holder-protocol/terminal-send-contract'

export type { HolderSendResult } from '@loom/pty-holder-protocol/terminal-send-contract'

export function isMissingWriteReceipt(receipt: WriteReceipt): boolean {
  return receipt.outcome === 'unknown' && receipt.reason === 'receipt_missing'
}

export function holderSendResult(actionId: string, receipts: ActionReceipts): HolderSendResult {
  const { paste, submit } = receipts
  let outcome: HolderSendResult['outcome'] = 'unknown'
  if (paste.outcome === 'full' && submit.outcome === 'full') outcome = 'submitted'
  else if (paste.outcome === 'full' && (submit.outcome === 'zero' || isMissingWriteReceipt(submit))) outcome = 'pasted'
  else if (paste.outcome === 'zero' && (submit.outcome === 'zero' || isMissingWriteReceipt(submit))) outcome = 'zero'
  return { actionId, outcome, ...receipts }
}
