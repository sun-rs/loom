import { writeSync } from 'node:fs'
import type { PtySnapshot } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/pty-host-contract.ts'
import { OwnerInput, type OwnerView } from './owner-input.ts'
import type { ReceiptLedger } from './write-receipts.ts'

export type OwnerSession = {
  readonly sessionId: string
  readonly pid: number
  readonly incarnationId: string
  readonly isTerminating: boolean
  getMasterFd(): number | null
  readOwnerWriteScreen(): Pick<OwnerView, 'screen' | 'cursor' | 'observedOutputSequence'>
  write(data: string, sink: (data: string) => number): number
  resize(cols: number, rows: number): void
}

export type OwnerInputFactoryOptions = {
  receipts: ReceiptLedger
  /** Supply only an owner-verified foreground program, connection and focus observation. */
  readAuthority?(session: OwnerSession): { status: PtySnapshot; focused: boolean } | null
  onSubmitWritten?(sessionId: string, actionId: string): void
}

type Factory = {
  (session: OwnerSession, manualInputHeld: () => boolean): OwnerInput
  get(session: OwnerSession): OwnerInput | undefined
}

export function createOwnerInputFactory(options: OwnerInputFactoryOptions): Factory {
  const inputs = new WeakMap<OwnerSession, OwnerInput>()

  function create(session: OwnerSession, manualInputHeld: () => boolean): OwnerInput {
    const existing = inputs.get(session)
    if (existing) return existing

    const writeMaster = (bytes: Buffer): number => {
      const fd = session.getMasterFd()
      if (fd === null || session.isTerminating) throw new Error('pty_master_unavailable')
      return writeSync(fd, bytes)
    }
    const input = new OwnerInput({
      receipts: options.receipts,
      sessionId: session.sessionId,
      manualInputHeld,
      readView() {
        const authority = options.readAuthority?.(session)
        if (!authority || authority.status.binding.pid !== session.pid ||
            authority.status.binding.address !== session.sessionId ||
            session.isTerminating || session.getMasterFd() === null) {
          throw new Error('owner_write_authority_unavailable')
        }
        return { ...session.readOwnerWriteScreen(), ...authority }
      },
      writeSync: writeMaster,
      manualWriteSync(bytes) {
        const text = bytes.toString('utf8')
        return session.write(text, (admitted) =>
          writeMaster(admitted === text ? bytes : Buffer.from(admitted, 'utf8'))
        )
      },
      resizeSync: (cols, rows) => session.resize(cols, rows),
      onSubmitWritten: (actionId) => options.onSubmitWritten?.(session.sessionId, actionId)
    })
    inputs.set(session, input)
    return input
  }

  return Object.assign(create, { get: (session: OwnerSession) => inputs.get(session) })
}
