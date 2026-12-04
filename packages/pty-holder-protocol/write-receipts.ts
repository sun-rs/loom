export type WriteStage = 'paste' | 'submit'

export type WriteReceipt =
  | { outcome: 'full'; requested: number; written: number }
  | { outcome: 'zero'; requested: number; written: 0; reason: string }
  | { outcome: 'partial'; requested: number; written: number; reason: 'partial_write' }
  | { outcome: 'unknown'; requested: number | null; written: null; reason: string }

export type ActionReceipts = Readonly<Record<WriteStage, WriteReceipt>>

export const DRAFT_CLEARED = 'submit_preflight_failed_draft_cleared'

/** RPC action IDs are at most 128 characters. Keep the second physical receipt private. */
export const retryReceiptId = (actionId: string): string => ':'.repeat(128) + actionId
