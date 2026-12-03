import type { Session } from './sessions/session'

export type OwnerInputPort = {
  manualWrite(data: string, admit?: () => boolean): Promise<number>
  resize(cols: number, rows: number, admit?: () => boolean): Promise<unknown>
  automaticReply(data: string): Promise<unknown>
  observeOutput(): void
  invalidate(): void
}

export type OwnerInputFactory = (
  session: Session,
  manualInputHeld: () => boolean
) => OwnerInputPort
