import type { ActionReceipts } from './write-receipts'

export type HolderSendResult = ActionReceipts & {
  actionId: string
  outcome: 'zero' | 'pasted' | 'submitted' | 'unknown'
}
