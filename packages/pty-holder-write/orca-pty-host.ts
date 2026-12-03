import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  DraftState,
  PtyBinding,
  PtyEffect,
  PtyHost,
  PtyObservation,
  PtySnapshot
} from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/pty-host-contract.ts'
import type { OwnerInput } from './owner-input.ts'
import { preparePaste } from './paste-payload.ts'
import { getTerminalPasteIngestMs } from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'
import type { ActionReceipts, WriteReceipt } from './write-receipts.ts'

type ReadSide = Pick<PtyHost, 'binding' | 'status' | 'subscribe' | 'nativeSessionFile' | 'dispose'>

type WriteScope = {
  actionId: string
  lease: string
  inspected: boolean
}

function toEffect(receipt: WriteReceipt): PtyEffect {
  switch (receipt.outcome) {
    case 'full': return { kind: 'accepted' }
    case 'zero': return { kind: 'refused', reason: receipt.reason }
    default: return { kind: 'unknown', reason: receipt.reason }
  }
}

/** Owner-local PtyHost. A connection may reconcile a prior action by its durable caller ID. */
export class OrcaPtyHost implements PtyHost {
  readonly conditionalInterrupt = false
  readonly binding: PtyBinding
  private scope?: WriteScope
  private lastActionId?: string
  private disposed = false

  constructor(private readonly owner: OwnerInput, private readonly read: ReadSide) {
    this.binding = Object.freeze({ ...read.binding })
  }

  get actionId(): string | undefined {
    return this.lastActionId
  }

  /** Supply the caller's durable action ID before using PtyHost's unchanged write methods. */
  beginWrite(actionId: string): void {
    if (this.disposed || this.scope || !actionId) throw new Error('write_scope_unavailable')
    this.scope = { actionId, lease: randomUUID(), inspected: false }
    this.lastActionId = actionId
  }

  status(): Promise<PtySnapshot> {
    return this.read.status()
  }

  subscribe(observer: (observation: PtyObservation) => void): () => void {
    return this.read.subscribe(observer)
  }

  async inspectDraft(expected: PtySnapshot, pastedText?: string): Promise<DraftState> {
    if (this.disposed) return 'unknown'
    if (pastedText === undefined) {
      const scope = this.getWriteScope()
      scope.inspected = true
      return this.owner.inspectDraft(scope.lease, expected)
    }
    const scope = this.scope
    const paste = preparePaste(pastedText)
    if (!scope || !paste) return 'unknown'
    const deadline = performance.now() + 2_000 + getTerminalPasteIngestMs(process.platform, paste.bytes.length)
    // Presentation can lag the write. Wait outside the input queue so human input and resize still run.
    while (this.scope === scope && !this.disposed) {
      const draft = await this.owner.inspectDraft(scope.lease, expected, pastedText)
      if (draft !== 'unknown' || performance.now() >= deadline) return draft
      await delay(25)
    }
    return 'unknown'
  }

  async paste(expected: PtySnapshot, text: string): Promise<PtyEffect> {
    if (this.disposed) return { kind: 'refused', reason: 'write_scope_unavailable' }
    const scope = this.getWriteScope()
    if (!scope.inspected) await this.inspectDraft(expected)
    return toEffect(await this.owner.paste(scope.lease, scope.actionId, expected, text))
  }

  async submit(expected: PtySnapshot): Promise<PtyEffect> {
    const scope = this.scope
    if (!scope || this.disposed) return { kind: 'refused', reason: 'write_scope_unavailable' }
    return toEffect(await this.owner.submit(scope.lease, scope.actionId, expected))
  }

  lookupReceipt(actionId: string): ActionReceipts {
    return this.owner.lookupReceipt(actionId)
  }

  async releaseWrite(): Promise<void> {
    const scope = this.scope
    this.scope = undefined
    if (scope) await this.owner.releaseWrite(scope.lease)
  }

  async interrupt(_expected: PtySnapshot): Promise<PtyEffect> {
    return { kind: 'refused', reason: 'conditional_interrupt_unavailable' }
  }

  nativeSessionFile(): Promise<string | null> {
    return this.read.nativeSessionFile()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.releaseWrite()
    await this.read.dispose?.()
  }

  private getWriteScope(): WriteScope {
    if (!this.scope) this.beginWrite(randomUUID())
    return this.scope!
  }
}
