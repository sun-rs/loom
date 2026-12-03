import type { ActionReceipts } from '@loom/pty-holder-protocol/write-receipts'

export type OwnerPromptAccess = {
  runtimeDir: string
  protocolVersion: number
  launchNonce: string
  lookup(sessionId: string, actionId: string): ActionReceipts
}
