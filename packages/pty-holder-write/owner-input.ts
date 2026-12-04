import { createHash } from 'node:crypto'
import {
  sameFence,
  type DraftState,
  type PtySnapshot
} from '@loom/pty-holder-protocol/pty-host-contract'
import type { TerminalVisibleProjectionSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import type { OwnerWriteSession } from '@loom/pty-holder-protocol/write-port'
import { DRAFT_CLEARED } from '@loom/pty-holder-protocol/write-receipts'
import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  isCompleteAgentPromptDraft,
  isFoldedAgentPromptDraft,
  getTerminalPasteIngestMs
} from './upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts'
import {
  writeTerminalAgentPromptPaste,
  writeTerminalAgentPromptSubmit
} from './upstream/src/main/runtime/terminal/input/terminal-agent-prompt.ts'
import { isHeadlessScreenLagging } from './upstream/src/main/runtime/terminal/wait/blocked-tail-screen-clear.ts'
import { AGENT_TUI_CLEAR_INPUT_MAX, buildAgentTuiClearInputForText } from './upstream/src/shared/agent-launch/startup/agent-tui-input-clear.ts'
import { waitForAgentPromptDelay } from './upstream/src/main/runtime/terminal/input/agent-prompt-signals.ts'
import { readTerminalComposerTypedText } from './upstream/src/shared/terminal/input/terminal-composer-draft.ts'
import { OwnerQueue } from './owner-queue.ts'
import { pasteText, preparePaste } from './paste-payload.ts'
import { readScreenDraft } from './screen-draft.ts'
import {
  type ActionReceipts,
  type ReceiptLedger,
  type WriteReceipt,
  type WriteStage,
  readActionReceipts,
  unknownReceipt
} from './write-receipts.ts'

/** The raw output waterline must match the parsed screen waterline before writing. */
export type OwnerView = ReturnType<OwnerWriteSession['readOwnerWriteScreen']> & {
  status: PtySnapshot
  focused: boolean
}

export type OwnerInputOptions = {
  receipts: ReceiptLedger
  /** Durable logical ID. An incarnation change invalidates custody, while prior receipts remain queryable. */
  sessionId: string
  /** Return one synchronous view coherent with the physical owner and foreground program. */
  readView(): OwnerView
  rawInputReady?: () => Promise<boolean>
  /** One nonblocking system write to the same master FD, returning its actual count. */
  writeSync(bytes: Buffer): number
  /** Optional synchronous route through the daemon’s existing manual-input admission. */
  manualWriteSync?(bytes: Buffer): number
  resizeSync(cols: number, rows: number): void
  onSubmitWritten?(actionId: string): void
}

type CompleteView = OwnerView & { screen: TerminalVisibleProjectionSnapshot }

type Ticket = Pick<TerminalVisibleProjectionSnapshot, 'cols' | 'rows'> & {
  actionId: string
  fence: PtySnapshot
  outputSequence: number
  generation: number
  alternateScreen: boolean
  pasted?: { text: string; readyAt: number; exactOutputSequence?: number; clearing?: boolean; queryInterleaved?: boolean }
}

type Admission = () => boolean | void

// Orca's bracketed-paste quiet rule, with a window covering the recorded post-trust redraws.
const CLAUDE_STARTUP_QUIET_MS = 2_500

function currentScreen(view: OwnerView): view is CompleteView {
  return view.screen !== null && Number.isSafeInteger(view.observedOutputSequence) &&
    view.observedOutputSequence >= 0 && !isHeadlessScreenLagging(view.screen, view.observedOutputSequence)
}

function snapshotFence(value: PtySnapshot): PtySnapshot {
  return { ...value, binding: { ...value.binding } }
}

function matchesFence(view: OwnerView, expected: PtySnapshot): boolean {
  return view.focused && view.status.state === 'idle' && !view.status.approval && sameFence(view.status, expected)
}

function matchesScreen(view: CompleteView, ticket?: Ticket): boolean {
  const { cols, rows, modes } = view.screen
  if (!ticket) return modes.bracketedPaste
  const output = view.observedOutputSequence
  const matchesOutput = ticket.pasted
    ? output >= (ticket.pasted.exactOutputSequence ?? ticket.outputSequence)
    : output === ticket.outputSequence
  return matchesOutput && modes.bracketedPaste && cols === ticket.cols &&
    rows === ticket.rows && modes.alternateScreen === ticket.alternateScreen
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
  // One watermark for revocations, including human input and resize.
  private generation = 0
  private lastOutputAt = performance.now()
  private hasSubmitted = false

  constructor(private readonly options: OwnerInputOptions) {}

  /** Also valid at a synchronous attach, focus, lifecycle or output-gap boundary. */
  invalidate(): void {
    this.generation += 1
    this.ticket = undefined
  }

  /** Call at caught-up output boundaries so a short-lived modal revokes a paste ticket too. */
  observeOutput(): void {
    this.lastOutputAt = performance.now()
    const ticket = this.ticket
    if (!ticket) return
    try {
      const view = this.options.readView()
      if (ticket.generation !== this.generation) return
      if (!matchesFence(view, ticket.fence)) {
        this.invalidate()
        return
      }
      if (!currentScreen(view)) return
      if (!matchesScreen(view, ticket)) {
        this.invalidate()
        return
      }
      const draft = readScreenDraft(view.status.binding.profile, view.screen, view.cursor, ticket.pasted?.text)
      if (draft.kind === 'blocked') {
        this.invalidate()
        return
      }
      const staged = ticket.pasted
      if (staged && !staged.clearing && draft.kind === 'draft' && view.observedOutputSequence > ticket.outputSequence) {
        if (isCompleteAgentPromptDraft(draft.text, staged.text) || isFoldedAgentPromptDraft(draft.text, staged.text)) {
          staged.exactOutputSequence = view.observedOutputSequence
        } else if (staged.exactOutputSequence !== undefined) {
          this.invalidate()
        }
      }
    } catch {
      this.invalidate()
    }
  }

  async inspectDraft(actionId: string, expected: PtySnapshot, pastedText?: string, requireStartupQuiet = false): Promise<DraftState> {
    if (requireStartupQuiet && !this.startupIsQuiet) return 'unknown'
    if (pastedText === undefined && expected.binding.profile === 'claude' && this.options.rawInputReady &&
        !await this.options.rawInputReady()) return 'unknown'
    return this.queue.run(() => {
      try {
        return this.inspectDraftNow(actionId, expected, pastedText, requireStartupQuiet)
      } catch {
        if (this.ticket?.actionId === actionId) this.invalidate()
        return 'unknown'
      }
    })
  }

  async paste(actionId: string, expected: PtySnapshot, input: string, isCurrent?: () => boolean): Promise<WriteReceipt> {
    const fence = snapshotFence(expected)
    return this.queue.run(() => {
      const paste = preparePaste(input)
      const requested = paste?.bytes.length ?? 0
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([fence.binding.programEpoch, paste !== null, paste?.text ?? input]))
        .digest('hex')
      return this.withReceipt(actionId, 'paste', fingerprint, requested, async (write) => {
        const ticket = this.ticket
        if (!paste || !ticket || ticket.pasted) return zero(requested, 'paste_without_empty_ticket')
        const staged = ticket.pasted = { text: paste.text, readyAt: Infinity }
        const written = await writeTerminalAgentPromptPaste(paste.text, {
          assertWritable: (written) => {
            const checked = this.checkTicket(ticket, actionId, fence)
            const current = this.ticket === ticket && isCurrent?.() !== false
            if (written > 0 && current && !checked) return false
            if (!checked || !current ||
                (written > 0 ? this.inspectContent(checked, paste.text) === 'blocked' :
                  checked.observedOutputSequence !== ticket.outputSequence || this.inspectContent(checked) !== 'empty')) {
              throw new Error('empty_composer_fence_changed')
            }
          },
          write
        })
        const receipt = countReceipt(requested, written)
        if (receipt.outcome === 'full' && this.ticket === ticket)
          staged.readyAt = performance.now() + AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS +
            getTerminalPasteIngestMs(process.platform, requested)
        return receipt
      })
    })
  }

  async submit(actionId: string, expected: PtySnapshot, isCurrent?: () => boolean): Promise<WriteReceipt> {
    const fence = snapshotFence(expected)
    return this.queue.run(async () => {
      let writtenAndNotified = false
      const receipt = await this.withReceipt(actionId, 'submit', fence.binding.programEpoch, 1, async (write) => {
        const ticket = this.ticket
        const pasted = ticket?.pasted
        if (!ticket || !pasted) {
          return zero(1, 'submit_without_paste_ticket')
        }
        let view: CompleteView | null = null
        let withheldFor: string | null = null
        const written = writeTerminalAgentPromptSubmit({
          assertWritable: () => {
            view = isCurrent?.() !== false ? this.checkTicket(ticket, actionId, fence) : null
          },
          checkSubmitHoldNow: () => {
            if (!view || pasted.queryInterleaved || performance.now() < pasted.readyAt ||
                view.observedOutputSequence <= ticket.outputSequence ||
                this.inspectContent(view, pasted.text) !== 'exact' || this.ticket !== ticket) {
              withheldFor = 'submit_composer_or_fence_changed'
            }
            return withheldFor
          },
          write,
          onSubmitWritten: () => { writtenAndNotified = true }
        })
        return withheldFor ? zero(1, await this.discardDraft(actionId, withheldFor, isCurrent)) : countReceipt(1, written)
      })
      if (writtenAndNotified && receipt.outcome === 'full') {
        this.hasSubmitted = true
        try {
          this.options.onSubmitWritten?.(actionId)
        } catch {
          // The already-persisted physical receipt remains authoritative.
        }
      }
      return receipt
    })
  }

  releaseWrite(actionId: string): Promise<void> {
    return this.queue.run(() => {
      if (this.ticket?.actionId === actionId) this.invalidate()
    })
  }

  private get startupIsQuiet(): boolean {
    return this.hasSubmitted || performance.now() - this.lastOutputAt >= CLAUDE_STARTUP_QUIET_MS
  }

  skipWrite(actionId: string, stage: WriteStage, reason: string, isCurrent?: () => boolean): Promise<WriteReceipt> {
    return this.queue.run(async () => {
      try {
        const settled = stage === 'submit' && reason === 'submit_preflight_failed'
          ? await this.discardDraft(actionId, reason, isCurrent) : reason
        return this.options.receipts.recordSkip(this.options.sessionId, actionId, stage, settled)
      } catch {
        return unknownReceipt('receipt_store_unavailable', stage === 'paste' ? 0 : 1)
      }
    })
  }

  lookupReceipt(actionId: string): ActionReceipts {
    return readActionReceipts(() => this.options.receipts.lookup(this.options.sessionId, actionId))
  }

  manualWrite(data: string, admit?: Admission): Promise<number> {
    return this.queue.run(() => {
      if (admit?.() === false) throw new Error('input_not_admitted')
      this.invalidate()
      const bytes = Buffer.from(data, 'utf8')
      return this.options.manualWriteSync
        ? this.options.manualWriteSync(bytes)
        : this.options.writeSync(bytes)
    })
  }

  resize(cols: number, rows: number, admit?: Admission): Promise<void> {
    return this.queue.run(() => {
      if (admit?.() === false) throw new Error('input_not_admitted')
      this.invalidate()
      this.options.resizeSync(cols, rows)
    })
  }

  automaticReply(data: string, terminalQueryReply = false): Promise<number> {
    return this.queue.run(() => {
      const ticket = this.ticket
      const staged = ticket?.pasted
      // A terminal response still revokes Enter. Keep custody solely to clear our own full Claude paste.
      const canClear = terminalQueryReply && !/[\r\n]/.test(data) && ticket?.fence.binding.profile === 'claude'
      if (!canClear || !staged || staged.readyAt === Infinity) {
        this.invalidate()
      } else {
        staged.queryInterleaved = true
      }
      const bytes = Buffer.from(data, 'utf8')
      try {
        const written = this.options.writeSync(bytes)
        if (written !== bytes.length) this.invalidate()
        return written
      } catch (error) {
        this.invalidate()
        throw error
      }
    })
  }

  private inspectDraftNow(actionId: string, expected: PtySnapshot, pastedText: string | undefined, requireStartupQuiet: boolean): DraftState {
    const beforeRead = this.generation
    const view = this.options.readView()
    if (beforeRead !== this.generation) return 'unknown'
    if (this.ticket && !matchesFence(view, this.ticket.fence)) this.invalidate()
    const ticket = this.ticket
    if (ticket && ticket.actionId !== actionId) return 'blocked'
    if (!matchesFence(view, expected)) {
      if (ticket) this.invalidate()
      return view.status.state === 'blocked' || view.status.state === 'working' ? 'blocked' : 'unknown'
    }
    if (!currentScreen(view)) return 'unknown'
    if (!matchesScreen(view, ticket)) {
      if (ticket) this.invalidate()
      return 'unknown'
    }

    const staged = ticket?.pasted
    if (pastedText !== undefined && staged?.text !== pasteText(pastedText)) return 'unknown'
    if (pastedText === undefined && staged) return 'blocked'
    const result = this.inspectContent(view, staged?.text)
    if (result === 'blocked' && ticket) this.invalidate()
    if (result === 'blocked') return result
    if (ticket && staged) {
      if (staged.queryInterleaved || result !== 'exact' || view.observedOutputSequence <= ticket.outputSequence) return 'unknown'
      staged.exactOutputSequence = view.observedOutputSequence
      return performance.now() >= staged.readyAt ? 'exact' : 'unknown'
    }
    if (result !== 'empty') return result
    if (requireStartupQuiet && !this.startupIsQuiet) return 'unknown'
    const { cols, rows, modes } = view.screen
    this.ticket ??= {
      actionId, fence: snapshotFence(expected), generation: this.generation,
      outputSequence: view.observedOutputSequence, cols, rows, alternateScreen: modes.alternateScreen
    }
    return 'empty'
  }

  private async discardDraft(actionId: string, reason: string, isCurrent?: () => boolean): Promise<string> {
    const ticket = this.ticket
    const pasted = ticket?.pasted
    if (!isCurrent || !ticket || !pasted || pasted.readyAt === Infinity || !['claude', 'agy'].includes(ticket.fence.binding.profile)) return reason
    pasted.clearing = true
    let clearSequence = Infinity
    try {
      for (let attempt = 0; attempt <= 2; attempt++) {
        const view = isCurrent() && this.checkTicket(ticket, actionId, ticket.fence)
        if (!view || this.ticket !== ticket) break
        const draft = readScreenDraft(ticket.fence.binding.profile, view.screen, view.cursor, pasted.text)
        if (draft.kind === 'blocked' || (draft.kind === 'unknown' && !readTerminalComposerTypedText(view.cursor))) break
        if (draft.kind === 'draft' && !draft.text && view.observedOutputSequence > clearSequence) return DRAFT_CLEARED
        if (attempt === 2) break
        const keys = Buffer.from(attempt === 0 ? buildAgentTuiClearInputForText(pasted.text) : AGENT_TUI_CLEAR_INPUT_MAX)
        if (this.options.writeSync(keys) !== keys.length) break
        clearSequence = view.observedOutputSequence
        // Orca sends clear keys separately and confirms them after the composer has handled them.
        await waitForAgentPromptDelay(140)
      }
    } catch {
      // A failed read or clear cannot certify an empty composer.
    }
    return 'submit_preflight_failed_draft_unconfirmed'
  }

  private async withReceipt(actionId: string, stage: WriteStage, fingerprint: string, requested: number,
    attempt: (write: (bytes: Buffer) => number) => WriteReceipt | Promise<WriteReceipt>): Promise<WriteReceipt> {
    const { receipts, sessionId } = this.options
    let result: WriteReceipt
    try {
      const claim = receipts.claim(sessionId, actionId, stage, fingerprint, requested)
      if (claim.kind === 'existing') return claim.receipt
      let systemWriteInvoked = false
      try {
        const pending = attempt((bytes) => {
          systemWriteInvoked = true
          return this.options.writeSync(bytes)
        })
        result = pending instanceof Promise ? await pending : pending
      } catch {
        result = systemWriteInvoked
          ? unknownReceipt('system_write_threw', requested)
          : zero(requested, stage === 'submit' ? 'submit_preflight_failed' : 'paste_preflight_failed')
      }
      receipts.complete(sessionId, actionId, stage, result)
    } catch {
      result = unknownReceipt('receipt_store_unavailable', requested)
    }
    if ((stage === 'submit' || result.outcome !== 'full') && this.ticket?.actionId === actionId) {
      this.invalidate()
    }
    return result
  }

  private checkTicket(ticket: Ticket, actionId: string, expected: PtySnapshot): CompleteView | null {
    if (ticket.actionId !== actionId || !sameFence(ticket.fence, expected)) return null
    const view = this.options.readView()
    return ticket.generation === this.generation && matchesFence(view, ticket.fence) &&
      currentScreen(view) && matchesScreen(view, ticket) ? view : null
  }

  private inspectContent(view: CompleteView, expectedText?: string): DraftState {
    const draft = readScreenDraft(view.status.binding.profile, view.screen, view.cursor, expectedText)
    if (draft.kind !== 'draft') return draft.kind
    if (expectedText === undefined) return draft.text === '' ? 'empty' : 'blocked'
    return isCompleteAgentPromptDraft(draft.text, expectedText) || isFoldedAgentPromptDraft(draft.text, expectedText) ? 'exact' : 'unknown'
  }
}
