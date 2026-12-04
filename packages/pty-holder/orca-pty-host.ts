import { randomUUID } from 'node:crypto'
import type { WritePort } from '@loom/pty-holder-protocol/write-port'
import { DRAFT_CLEARED, retryReceiptId } from '@loom/pty-holder-protocol/write-receipts'
import { sameBinding, sameFence, type DraftState, type PtyBinding, type PtyEffect, type PtyHost, type PtyObservation, type PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { DaemonEvent, DataEvent } from '@loom/pty-holder-protocol/protocol/daemon-stream-events'
import type { TerminalSnapshot } from '@loom/pty-holder-protocol/protocol/terminal-snapshot'
import { getDaemonSocketPath, getMirrorTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'
import { ensureDaemonSocketDir } from '@loom/pty-holder-protocol/endpoint/publication/daemon-socket-endpoint-path'
import { providerSequenceFromCreateOrAttach } from './providers/adapter/daemon-pty-provider-sequence'
import { removeDaemonListener, notifyDaemonAuditListeners } from './observability/daemon-listener-registry'
import { DaemonClient } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { writeTerminalAgentPrompt } from './upstream/src/main/runtime/terminal/input/terminal-agent-prompt'
import { holderSendResult, isMissingWriteReceipt, type HolderSendResult } from './holder-send-result'
import { createHolderAgentPromptPort } from './holder-agent-prompt-port'
import { throwIfSignalAborted, waitForPromiseWithSignal } from './upstream/src/shared/concurrency/abort-signal-reason'
import type { AgentHistory } from './managed/state'

export type OrcaObservationTarget = {
  runtimeDir: string
  protocolVersion: number
  launchNonce: string
  tokenPath?: string
  incarnationId: string
  binding: PtyBinding
  transcriptPath?: string
}

type Observer = (observation: PtyObservation) => void
type AttachCut = { status: PtySnapshot; terminal: TerminalSnapshot }

/** One adapter observes a bound daemon incarnation and delegates writes to its local owner. */
export class OrcaPtyHost implements PtyHost {
  readonly conditionalInterrupt = false
  readonly binding: PtyBinding
  private readonly client: DaemonClient
  private readonly observers: Observer[] = []
  private connection = 0
  private cut?: AttachCut
  private current?: PtySnapshot
  private attempt?: Promise<PtySnapshot>
  private buffered?: DaemonEvent[]
  private bufferedBytes = 0
  private watermark = 0
  private lastGap?: string
  private retry?: ReturnType<typeof setTimeout>
  private disposed = false
  private agentPoll?: ReturnType<typeof setInterval>
  private writeScope?: { actionId: string; inspected: boolean }

  constructor(
    private readonly target: OrcaObservationTarget,
    private readonly owner?: WritePort,
    private readonly admitOwnerWrite?: () => boolean
  ) {
    if (target.binding.coreId !== target.launchNonce || !target.incarnationId || !target.launchNonce) {
      throw new Error('An exact PTY owner and incarnation are required')
    }
    this.binding = Object.freeze({ ...target.binding })
    const socketPath = getDaemonSocketPath(target.runtimeDir, target.protocolVersion)
    ensureDaemonSocketDir(socketPath)
    this.client = new DaemonClient({
      socketPath,
      tokenPath: target.tokenPath ?? getMirrorTokenPath(target.runtimeDir, 'observe', target.protocolVersion),
      protocolVersion: target.protocolVersion
    })
    this.client.onEvent((event) => this.receive(event as DaemonEvent))
    this.client.onDisconnected(() => {
      if (this.current?.state !== 'closed') this.coverageGap('PTY owner disconnected')
    })
  }

  get nativeInterrupt(): boolean { return !!this.target.transcriptPath }
  readonly durableSendReceipts = true

  status(): Promise<PtySnapshot> {
    if (this.disposed) return Promise.reject(new Error('PTY observation is disposed'))
    if (this.current) {
      if (this.current.state === 'closed') return Promise.resolve(this.current)
      try {
        this.verifyOwner()
        return Promise.resolve(this.current)
      } catch {
        this.coverageGap('PTY owner identity changed')
      }
    }
    if (!this.attempt) {
      this.attempt = this.open().catch((error: unknown) => {
        this.coverageGap(error instanceof Error ? error.message : 'PTY attachment failed')
        throw error
      }).finally(() => {
        this.attempt = undefined
        this.scheduleRetry()
      })
    }
    return this.attempt
  }

  subscribe(observer: Observer): () => void {
    if (this.disposed) {
      observer({ kind: 'gap', reason: 'PTY observation is disposed' })
      return () => {}
    }
    // Register separately so disposing one subscription does not remove another.
    const registration: Observer = (event) => observer(event)
    this.observers.push(registration)
    if (this.current) this.notify(registration, { kind: 'snapshot', snapshot: this.current })
    else if (this.lastGap) this.notify(registration, { kind: 'gap', reason: this.lastGap })
    void this.status().catch(() => {})
    return () => {
      removeDaemonListener(this.observers, registration)
      if (!this.observers.length) {
        clearTimeout(this.retry)
        this.retry = undefined
      }
    }
  }

  /** The full terminal snapshot and initial lifecycle observation from one attachment boundary. */
  getAttachCut(): AttachCut | undefined {
    return this.cut
  }

  get outputSequence(): number | undefined {
    return this.current ? this.watermark : undefined
  }

  beginWrite(actionId: string): void {
    if (this.disposed || !this.owner || this.writeScope || !actionId) {
      throw new Error('PTY write scope is unavailable')
    }
    this.writeScope = { actionId, inspected: false }
  }

  async inspectDraft(expected: PtySnapshot, pastedText?: string): Promise<DraftState> {
    if (!this.owner || !this.writeFenceIsCurrent(expected)) return 'unknown'
    if (pastedText === undefined && !this.writeScope) this.beginWrite(randomUUID())
    const scope = this.writeScope
    if (!scope) return 'unknown'
    if (pastedText === undefined) scope.inspected = true
    return this.owner.inspectDraft(scope.actionId, expected, pastedText,
      () => this.writeScope === scope && this.writeFenceIsCurrent(expected))
  }

  async paste(expected: PtySnapshot, text: string): Promise<PtyEffect> {
    if (!this.owner || !this.writeFenceIsCurrent(expected)) {
      return { kind: 'refused', reason: 'PTY write authority is unavailable' }
    }
    if (!this.writeScope) this.beginWrite(randomUUID())
    const scope = this.writeScope!
    if (!scope.inspected && await this.inspectDraft(expected) !== 'empty') {
      return { kind: 'refused', reason: 'PTY draft is unverified' }
    }
    if (this.writeScope !== scope || !this.writeFenceIsCurrent(expected)) {
      return { kind: 'refused', reason: 'PTY write scope expired' }
    }
    return this.owner.paste(scope.actionId, expected, text, () => this.writeScope === scope && this.writeFenceIsCurrent(expected))
  }

  async submit(expected: PtySnapshot): Promise<PtyEffect> {
    const scope = this.writeScope
    if (!this.owner || !scope || !this.writeFenceIsCurrent(expected)) {
      return { kind: 'refused', reason: 'PTY write authority is unavailable' }
    }
    return this.owner.submit(scope.actionId, expected, () => this.writeScope === scope && this.writeFenceIsCurrent(expected))
  }

  async releaseWrite(): Promise<void> {
    const scope = this.writeScope
    this.writeScope = undefined
    if (this.owner && scope) await this.owner.releaseWrite(scope.actionId)
  }

  async send(sessionId: string, actionId: string, text: string, expect: PtySnapshot): Promise<HolderSendResult> {
    if (this.disposed || sessionId !== this.binding.address || !sameBinding(this.binding, expect.binding)) {
      throw new Error('Terminal send binding is not current')
    }
    if (!this.owner) {
      await this.status()
      if (!this.client.supportsTerminalSend()) throw new Error('Terminal send capability is unavailable')
      const result = await this.client.request<{ send: HolderSendResult }>('terminal.send', {
        terminal: sessionId, expectedIncarnationId: this.target.incarnationId,
        actionId, text, enter: true, agentPrompt: true, expect
      })
      return result.send
    }
    const owner = this.owner
    const prior = owner.lookupReceipt(actionId)
    if (!isMissingWriteReceipt(prior.paste) || !isMissingWriteReceipt(prior.submit)) {
      return holderSendResult(actionId, prior)
    }
    const run = async (writeId: string) => {
      this.beginWrite(writeId)
      try {
        await writeTerminalAgentPrompt(text, createHolderAgentPromptPort(
          (pastedText) => this.inspectDraft(expect, pastedText),
          (prompt) => this.paste(expect, prompt),
          () => this.submit(expect),
          (stage, reason) => owner.skipWrite(writeId, stage, reason, () => this.writeFenceIsCurrent(expect)),
          () => this.writeFenceIsCurrent(expect) ? null : 'submit_preflight_failed',
          text, expect.binding.profile === 'agy'
        ))
      } finally {
        await this.releaseWrite()
      }
    }
    await run(actionId)
    let receipts = owner.lookupReceipt(actionId)
    if (receipts.paste.outcome === 'full' && receipts.submit.outcome === 'zero' && receipts.submit.reason === DRAFT_CLEARED) {
      await run(retryReceiptId(actionId))
      receipts = owner.lookupReceipt(actionId)
    }
    return holderSendResult(actionId, receipts)
  }

  async getSendReceipt(sessionId: string, actionId: string, signal?: AbortSignal): Promise<HolderSendResult> {
    if (this.disposed || sessionId !== this.binding.address) throw new Error('Terminal receipt binding is invalid')
    throwIfSignalAborted(signal)
    if (this.owner) return holderSendResult(actionId, this.owner.lookupReceipt(actionId))
    await waitForPromiseWithSignal(this.client.ensureConnected(), signal)
    if (!this.client.supportsTerminalSend()) throw new Error('Terminal send capability is unavailable')
    const result = await this.client.request<{ send: HolderSendResult }>(
      'terminal.sendReceipt', { terminal: sessionId, actionId }, undefined, signal
    )
    return result.send
  }

  private writeFenceIsCurrent(expected: PtySnapshot): boolean {
    if (this.admitOwnerWrite) return this.admitOwnerWrite() && sameBinding(this.binding, expected.binding)
    return !!this.current && sameFence(expected, this.current)
  }

  lookupReceipt(actionId: string) {
    return this.owner?.lookupReceipt(actionId)
  }

  async interrupt(): Promise<PtyEffect> {
    if (!this.nativeInterrupt) return { kind: 'refused', reason: 'Native interruption is unavailable' }
    await this.status()
    if ((await this.readAgent()).snapshots.at(-1)?.state !== 'working') {
      return { kind: 'refused', reason: 'Native PTY is no longer working' }
    }
    await this.client.request('write', { sessionId: this.binding.address, data: '\x1b' })
    return { kind: 'accepted' }
  }

  async nativeSessionFile(): Promise<string | null> {
    return this.target.transcriptPath ?? null
  }

  async dispose(): Promise<void> {
    this.disposed = true
    clearTimeout(this.retry)
    clearInterval(this.agentPoll)
    this.client.disconnect()
    this.observers.length = 0
    this.cut = undefined
    this.current = undefined
    await this.releaseWrite()
  }

  private async open(): Promise<PtySnapshot> {
    this.buffered = []
    this.bufferedBytes = 0
    await this.client.ensureConnected()
    this.verifyOwner()
    const { sessions } = await this.client.request<ListSessionsResult>('listSessions', undefined)
    const session = sessions.find((candidate) => candidate.sessionId === this.binding.address)
    if (!session?.isAlive || session.state === 'exiting' || session.incarnationId !== this.target.incarnationId ||
        session.pid !== this.binding.pid || session.createdAt !== this.binding.createdMs ||
        session.cwd !== this.binding.cwd) {
      throw new Error('Bound PTY identity could not be confirmed')
    }
    const result = await this.client.request<DaemonCreateOrAttachResult>('createOrAttach', {
      sessionId: this.binding.address, attachOnly: true, cols: session.cols, rows: session.rows
    })
    this.verifyOwner()
    const seq = providerSequenceFromCreateOrAttach(result)?.value
    if (this.disposed || !this.buffered || result.isNew || result.pid !== this.binding.pid ||
        result.incarnationId !== session.incarnationId || !result.snapshot ||
        typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
      throw new Error('PTY attachment identity or waterline changed')
    }
    const status: PtySnapshot = (this.target.transcriptPath ? (await this.readAgent()).snapshots.at(-1) : undefined) ?? Object.freeze({
      binding: this.binding,
      connection: ++this.connection,
      seq: 0,
      turn: 0,
      state: 'unknown',
      reason: result.inputClosed ? 'PTY input is closed' : 'Native program state is unverified',
      observedAt: Date.now()
    })
    const buffered = this.buffered
    this.buffered = undefined
    this.lastGap = undefined
    this.watermark = seq
    this.cut = { status, terminal: result.snapshot }
    this.current = status
    this.publish({ kind: 'snapshot', snapshot: status })
    if (this.target.transcriptPath) this.agentPoll = setInterval(() => {
      void this.readAgent().then(({ snapshots }) => {
        for (const next of snapshots) if (this.current && this.current.state !== 'closed' && next.seq > this.current.seq) {
          this.current = next
          this.publish({ kind: 'event', snapshot: next })
        }
      }).catch(() => { if (this.current?.state !== 'closed') this.coverageGap('Agent state unavailable') })
    }, 100).unref()
    for (const event of buffered) {
      if (!this.current) break
      this.apply(event)
    }
    if (!this.current) throw new Error(this.lastGap)
    return this.current
  }

  private verifyOwner(): void {
    const identity = this.client.getDaemonIdentity()
    if (identity?.launchNonce !== this.target.launchNonce) {
      throw new Error('PTY owner incarnation changed')
    }
  }

  private async readAgent(): Promise<AgentHistory> {
    const { agent } = await this.client.request<{ agent?: AgentHistory }>('getSnapshot', { sessionId: this.binding.address, scrollbackRows: 0 })
    if (!agent || agent.path !== this.target.transcriptPath || !sameBinding(agent.binding, this.binding)) throw new Error('Agent binding changed')
    return agent
  }

  private receive(event: DaemonEvent): void {
    if (this.disposed || event.type !== 'event' || event.sessionId !== this.binding.address) return
    if (!this.buffered) {
      if (this.current) this.apply(event)
      return
    }
    this.bufferedBytes += event.event === 'data' ? event.payload.data.length : 1
    if (this.bufferedBytes > 2 * 1024 * 1024 || this.buffered.length >= 8192) {
      this.coverageGap('PTY output arrived faster than the attach snapshot')
    } else {
      this.buffered.push(event)
    }
  }

  private apply(event: DaemonEvent): void {
    const current = this.current
    if (!current || current.state === 'closed') return
    switch (event.event) {
      case 'data': {
        if (!this.advance(event.payload)) this.coverageGap('PTY output sequence is discontinuous')
        break
      }
      case 'dataGap':
        this.coverageGap('PTY owner dropped stream output')
        break
      case 'inputClosed':
        this.coverageGap('PTY input authority expired')
        break
      case 'exit':
        if (event.payload.incarnationId !== this.target.incarnationId ||
            (event.payload.cause?.kind === 'unknown' && event.payload.cause.reason === 'host_lost')) {
          this.coverageGap('PTY exit identity could not be confirmed')
          return
        }
        this.current = Object.freeze({
          ...current,
          state: 'closed',
          seq: current.seq + 1,
          reason: 'PTY process exited',
          observedAt: Date.now(),
          exitCode: event.payload.code
        })
        this.publish({ kind: 'event', snapshot: this.current })
        break
    }
  }

  private advance(payload: DataEvent['payload']): boolean {
    const length = payload.rawLength ?? payload.sequenceChars ?? payload.data.length
    const end = payload.seq
    if (length === 0 && end === undefined) return payload.data.length === 0
    if (end === undefined || !Number.isSafeInteger(end) || !Number.isSafeInteger(length) ||
        length < 0 || length > end) return false
    if (end <= this.watermark) return true
    if (end - length !== this.watermark) return false
    this.watermark = end
    return true
  }

  private coverageGap(reason: string): void {
    if (this.disposed) return
    this.owner?.invalidate()
    void this.releaseWrite().catch(() => {})
    this.cut = undefined
    this.current = undefined
    this.buffered = undefined
    clearInterval(this.agentPoll)
    this.client.disconnect()
    if (this.lastGap !== reason) {
      this.lastGap = reason
      this.publish({ kind: 'gap', reason })
    }
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    if (this.disposed || this.attempt || this.current || this.retry || !this.observers.length) return
    this.retry = setTimeout(() => {
      this.retry = undefined
      void this.status().catch(() => {})
    }, 500)
    this.retry.unref()
  }

  private publish(observation: PtyObservation): void {
    notifyDaemonAuditListeners(this.observers, observation)
  }

  private notify(observer: Observer, observation: PtyObservation): void {
    try {
      observer(observation)
    } catch {
      // One observer cannot interrupt another's coverage.
    }
  }
}
