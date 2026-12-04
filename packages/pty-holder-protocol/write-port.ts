import type { DraftState, PtyEffect, PtySnapshot } from './pty-host-contract'
import type { TerminalVisibleProjectionSnapshot } from './protocol/terminal-snapshot'
import type { TerminalCursorContext } from './terminal-cursor-context'
import type { ActionReceipts, WriteReceipt, WriteStage } from './write-receipts'

export type OwnerWriteSession = {
  readonly sessionId: string
  readonly pid: number
  readonly incarnationId: string
  readonly isTerminating: boolean
  readonly rawInputReady?: () => Promise<boolean>
  getMasterFd(): number | null
  readOwnerWriteScreen(): {
    screen: TerminalVisibleProjectionSnapshot | null
    cursor: TerminalCursorContext | null
    observedOutputSequence: number
  }
  write(data: string, sink: (data: string) => number): number
  resize(cols: number, rows: number): void
}

export interface WritePort {
  manualWrite(data: string, admit?: () => boolean): Promise<number>
  resize(cols: number, rows: number, admit?: () => boolean): Promise<void>
  automaticReply(data: string, terminalQueryReply?: boolean): Promise<number>
  observeOutput(): void
  invalidate(): void
  inspectDraft(actionId: string, expect: PtySnapshot, pastedText?: string, isCurrent?: () => boolean): Promise<DraftState>
  paste(actionId: string, expect: PtySnapshot, text: string, isCurrent?: () => boolean): Promise<PtyEffect>
  submit(actionId: string, expect: PtySnapshot, isCurrent?: () => boolean): Promise<PtyEffect>
  releaseWrite(actionId: string): Promise<void>
  skipWrite(actionId: string, stage: WriteStage, reason: string, isCurrent?: () => boolean): Promise<WriteReceipt>
  lookupReceipt(actionId: string): ActionReceipts
}

export type OwnerWriteFactory = (session: OwnerWriteSession, manualInputHeld: () => boolean) => WritePort
