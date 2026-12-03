import { createHash } from 'node:crypto'
import {
  sameFence,
  type DraftState,
  type PtySnapshot
} from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/pty-host-contract.ts'
import type { ResizeRequest, WriteRequest } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-rpc-contract.ts'
import type { TerminalVisibleProjectionSnapshot } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/terminal-snapshot.ts'
import type { TerminalCursorContext } from './upstream/src/shared/terminal/input/terminal-composer-draft.ts'
import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  isCompleteAgentPromptDraft,
  getTerminalPasteIngestMs
} from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'
import {
  writeTerminalAgentPromptPaste,
  writeTerminalAgentPromptSubmit
} from './upstream/src/main/runtime/terminal/input/terminal-agent-prompt.ts'
import { OwnerQueue } from './owner-queue.ts'
import { pasteText, preparePaste } from './paste-payload.ts'
import { readScreenDraft, type ScreenDraft } from './screen-draft.ts'
import {
  type ActionReceipts,
  type ReceiptLedger,
  type WriteReceipt,
  type WriteStage,
  unknownReceipt
} from './write-receipts.ts'

export type OwnerView = {
  status: PtySnapshot
  screen: TerminalVisibleProjectionSnapshot | null
  cursor: TerminalCursorContext | null
  /** Latest raw output waterline. Must equal the parsed screen waterline to permit a write. */
  observedOutputSequence: number
  focused: boolean
}

export type OwnerInputOptions = {
  receipts: ReceiptLedger
  /** Durable logical ID. An incarnation change invalidates custody, while prior receipts remain queryable. */
  sessionId: string
  /** Return one synchronous view coherent with the physical owner and foreground program. */
  readView(): OwnerView
  /** One nonblocking system write to the same master FD, returning its actual count. */
  writeSync(bytes: Buffer): number
  /** Optional synchronous route through the daemon’s existing manual-input admission. */
  manualWriteSync?(bytes: Buffer): number
  resizeSync(cols: number, rows: number): void
  manualInputHeld(): boolean
  onSubmitWritten?(actionId: string): void
}

type CompleteView = OwnerView & { screen: TerminalVisibleProjectionSnapshot }

type Pasted = {
  actionId: string
  text: string
  readyAt: number
  exactOutputSequence?: number
}

type Ticket = {
  lease: string
  fence: PtySnapshot
  outputSequence: number
  manualSequence: number
  resizeSequence: number
  cols: number
  rows: number
  alternateScreen: boolean
  pasted?: Pasted
}

type Admission = () => boolean | void

function currentScreen(view: OwnerView): view is CompleteView {
  return view.screen !== null && Number.isSafeInteger(view.observedOutputSequence) &&
    view.observedOutputSequence >= 0 && view.screen.outputSequence === view.observedOutputSequence
}

function snapshotFence(value: PtySnapshot): PtySnapshot {
  return { ...value, binding: { ...value.binding } }
}

function zero(requested: number, reason: string): WriteReceipt {
  return { outcome: 'zero', requested, written: 0, reason }
}

function countReceipt(requested: number, written: number): WriteReceipt {
  if (!Number.isSafeInteger(written) || written < 0 || written > requested) {
    return unknownReceipt('invalid_system_write_count', requested)
  }
  if (written === 0) return zero(requested, 'system_write_zero')
  if (written < requested) return { outcome: 'partial', requested, written, reason: 'partial_write' }
  return { outcome: 'full', requested, written }
}

/** One instance per live physical PTY. All sources reach the master through this instance. */
export class OwnerInput {
  private readonly queue = new OwnerQueue()
  private ticket: Ticket | undefined
  private generation = 0
  private manualSequence = 0
  private resizeSequence = 0

  constructor(private readonly options: OwnerInputOptions) {}

  /** Also valid at a synchronous attach, focus, lifecycle or output-gap boundary. */
  invalidate(): void {
    this.generation += 1
    this.ticket = undefined
  }

  /** Call at caught-up output boundaries so a short-lived modal revokes a paste ticket too. */
  observeOutput(): void {
    const ticket = this.ticket
    if (!ticket) return
    try {
      const view = this.options.readView()
      if (!this.matchesFence(view, ticket) || this.options.manualInputHeld()) {
        this.invalidate()
        return
      }
      if (!currentScreen(view)) return
      if (!this.matchesScreen(view, ticket)) {
        this.invalidate()
        return
      }
      const draft = this.draft(view, ticket.pasted?.text)
      if (draft.kind === 'blocked') {
        this.invalidate()
        return
      }
      const staged = ticket.pasted
      if (staged && draft.kind === 'draft' && view.observedOutputSequence > ticket.outputSequence) {
        if (isCompleteAgentPromptDraft(draft.text, staged.text)) {
          staged.exactOutputSequence = view.observedOutputSequence
        } else if (staged.exactOutputSequence !== undefined) {
          this.invalidate()
        }
      }
    } catch {
      this.invalidate()
    }
  }

  inspectDraft(lease: string, expected: PtySnapshot, pastedText?: string): Promise<DraftState> {
    return this.queue.run(() => {
      try {
        return this.inspectDraftNow(lease, expected, pastedText)
      } catch {
        if (this.ticket?.lease === lease) this.invalidate()
        return 'unknown'
      }
    })
  }

  paste(lease: string, actionId: string, expected: PtySnapshot, input: string): Promise<WriteReceipt> {
    const fence = snapshotFence(expected)
    return this.queue.run(() => {
      const paste = preparePaste(input)
      const requested = paste?.bytes.length ?? 0
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([fence.binding.programEpoch, paste !== null, paste?.text ?? input]))
        .digest('hex')
      return this.withReceipt(actionId, 'paste', fingerprint, requested, (write) => {
        const ticket = this.ticket
        if (!paste || !ticket || ticket.pasted) return zero(requested, 'paste_without_empty_ticket')
        let checked: CompleteView | null = null
        const written = writeTerminalAgentPromptPaste(paste.bytes, {
          assertWritable: () => {
            checked = this.checkTicket(ticket, lease, fence)
            if (!checked || checked.observedOutputSequence !== ticket.outputSequence ||
                this.inspectContent(checked) !== 'empty' || this.ticket !== ticket) {
              throw new Error('empty_composer_fence_changed')
            }
          },
          write
        })
        const receipt = countReceipt(requested, written)
        if (receipt.outcome === 'full' && checked && this.ticket === ticket) {
          ticket.pasted = {
            actionId,
            text: paste.text,
            readyAt: performance.now() + AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS +
              getTerminalPasteIngestMs(process.platform, requested)
          }
        }
        return receipt
      }, lease)
    })
  }

  submit(lease: string, actionId: string, expected: PtySnapshot): Promise<WriteReceipt> {
    const fence = snapshotFence(expected)
    return this.queue.run(() => {
      let writtenAndNotified = false
      const receipt = this.withReceipt(actionId, 'submit', fence.binding.programEpoch, 1, (write) => {
        const ticket = this.ticket
        const pasted = ticket?.pasted
        if (!ticket || !pasted || pasted.actionId !== actionId) {
          return zero(1, 'submit_without_paste_ticket')
        }
        let view: CompleteView | null = null
        let withheldFor: string | null = null
        const written = writeTerminalAgentPromptSubmit({
          assertWritable: () => {
            view = this.checkTicket(ticket, lease, fence)
          },
          checkSubmitHoldNow: () => {
            if (!view || performance.now() < pasted.readyAt ||
                view.observedOutputSequence <= ticket.outputSequence ||
                view.observedOutputSequence < (pasted.exactOutputSequence ?? 0) ||
                this.inspectContent(view, pasted.text) !== 'exact' || this.ticket !== ticket) {
              withheldFor = 'submit_composer_or_fence_changed'
            }
            return withheldFor
          },
          write,
          onSubmitWritten: () => { writtenAndNotified = true }
        })
        return withheldFor ? zero(1, withheldFor) : countReceipt(1, written)
      }, lease)
      if (writtenAndNotified && receipt.outcome === 'full') {
        try {
          this.options.onSubmitWritten?.(actionId)
        } catch {
          // The already-persisted physical receipt remains authoritative.
        }
      }
      return receipt
    })
  }

  releaseWrite(lease: string): Promise<void> {
    return this.queue.run(() => {
      if (this.ticket?.lease === lease) this.invalidate()
    })
  }

  lookupReceipt(actionId: string): ActionReceipts {
    try {
      return this.options.receipts.lookup(this.options.sessionId, actionId)
    } catch {
      return {
        paste: unknownReceipt('receipt_store_unavailable'),
        submit: unknownReceipt('receipt_store_unavailable')
      }
    }
  }

  manualWrite(data: WriteRequest['payload']['data'], admit?: Admission): Promise<number> {
    return this.queue.run(() => {
      if (admit?.() === false) throw new Error('manual_lease_not_current')
      this.manualSequence += 1
      this.invalidate()
      const bytes = Buffer.from(data, 'utf8')
      return this.options.manualWriteSync
        ? this.options.manualWriteSync(bytes)
        : this.options.writeSync(bytes)
    })
  }

  resize(cols: ResizeRequest['payload']['cols'], rows: ResizeRequest['payload']['rows'], admit?: Admission): Promise<void> {
    return this.queue.run(() => {
      if (admit?.() === false) throw new Error('manual_lease_not_current')
      this.resizeSequence += 1
      this.invalidate()
      this.options.resizeSync(cols, rows)
    })
  }

  automaticReply(data: string): Promise<number> {
    return this.queue.run(() => {
      this.invalidate()
      return this.options.writeSync(Buffer.from(data, 'utf8'))
    })
  }

  private inspectDraftNow(lease: string, expected: PtySnapshot, pastedText?: string): DraftState {
    let ticket = this.ticket
    const beforeRead = this.generation
    const view = this.options.readView()
    if (beforeRead !== this.generation) return 'unknown'
    if (ticket && !this.matchesFence(view, ticket)) {
      this.invalidate()
      ticket = undefined
    }
    if (ticket && ticket.lease !== lease) return 'blocked'
    if (!this.eligible(view, expected)) {
      if (ticket) this.invalidate()
      return view.status.state === 'blocked' || view.status.state === 'working' ? 'blocked' : 'unknown'
    }
    const generation = this.generation
    if (!currentScreen(view) || !view.screen.modes.bracketedPaste) return 'unknown'
    if (ticket && !this.matchesScreen(view, ticket)) {
      this.invalidate()
      return 'unknown'
    }
    const staged = ticket?.pasted
    if (pastedText !== undefined && staged?.text !== pasteText(pastedText)) return 'unknown'
    if (pastedText === undefined && staged) return 'blocked'
    const result = this.inspectContent(view, staged?.text)
    if (generation !== this.generation) return 'unknown'
    if (result === 'blocked') {
      if (ticket) this.invalidate()
      return 'blocked'
    }
    if (staged && ticket) {
      if (result !== 'exact' || view.observedOutputSequence <= ticket.outputSequence ||
          view.observedOutputSequence < (staged.exactOutputSequence ?? 0)) {
        if (staged.exactOutputSequence !== undefined && result !== 'unknown') this.invalidate()
        return 'unknown'
      }
      staged.exactOutputSequence = view.observedOutputSequence
      return performance.now() >= staged.readyAt ? 'exact' : 'unknown'
    }
    if (result !== 'empty') return result
    if (ticket && view.observedOutputSequence !== ticket.outputSequence) {
      this.invalidate()
      return 'unknown'
    }
    this.ticket ??= {
      lease,
      fence: snapshotFence(expected),
      outputSequence: view.observedOutputSequence,
      manualSequence: this.manualSequence,
      resizeSequence: this.resizeSequence,
      cols: view.screen.cols,
      rows: view.screen.rows,
      alternateScreen: view.screen.modes.alternateScreen
    }
    return 'empty'
  }

  private withReceipt(
    actionId: string, stage: WriteStage, fingerprint: string, requested: number,
    attempt: (write: (bytes: Buffer) => number) => WriteReceipt, lease: string
  ): WriteReceipt {
    const { receipts, sessionId } = this.options
    let result: WriteReceipt
    try {
      const claim = receipts.claim(sessionId, actionId, stage, fingerprint, requested)
      if (claim.kind === 'existing') return claim.receipt
      let systemWriteInvoked = false
      try {
        result = attempt((bytes) => {
          systemWriteInvoked = true
          return this.options.writeSync(bytes)
        })
      } catch {
        result = systemWriteInvoked
          ? unknownReceipt('system_write_threw', requested)
          : zero(requested, stage === 'submit' ? 'submit_preflight_failed' : 'paste_preflight_failed')
      }
      receipts.complete(sessionId, actionId, stage, result)
    } catch {
      result = unknownReceipt('receipt_store_unavailable', requested)
    }
    if ((stage === 'submit' || result.outcome !== 'full') && this.ticket?.lease === lease) {
      this.invalidate()
    }
    return result
  }

  private checkTicket(ticket: Ticket, lease: string, expected: PtySnapshot): CompleteView | null {
    if (ticket.lease !== lease || !sameFence(ticket.fence, expected)) return null
    const view = this.options.readView()
    return this.eligible(view, expected) && this.matchesFence(view, ticket) &&
      currentScreen(view) && this.matchesScreen(view, ticket) && this.ticket === ticket ? view : null
  }

  private eligible(view: OwnerView, expected: PtySnapshot): boolean {
    return view.focused && view.status.state === 'idle' && sameFence(view.status, expected) &&
      !this.options.manualInputHeld()
  }

  private matchesFence(view: OwnerView, ticket: Ticket): boolean {
    return view.focused && sameFence(view.status, ticket.fence) &&
      this.manualSequence === ticket.manualSequence && this.resizeSequence === ticket.resizeSequence
  }

  private matchesScreen(view: CompleteView, ticket: Ticket): boolean {
    return view.screen.modes.bracketedPaste && view.screen.cols === ticket.cols &&
      view.screen.rows === ticket.rows && view.screen.modes.alternateScreen === ticket.alternateScreen &&
      view.observedOutputSequence >= (ticket.pasted?.exactOutputSequence ?? ticket.outputSequence)
  }

  private draft(view: CompleteView, expectedText?: string): ScreenDraft {
    return readScreenDraft(view.status.binding.profile, view.screen, view.cursor, expectedText)
  }

  private inspectContent(view: CompleteView, expectedText?: string): DraftState {
    const draft = this.draft(view, expectedText)
    if (draft.kind !== 'draft') return draft.kind
    if (expectedText !== undefined) {
      return isCompleteAgentPromptDraft(draft.text, expectedText) ? 'exact' : 'unknown'
    }
    return draft.text === '' ? 'empty' : 'blocked'
  }
}
