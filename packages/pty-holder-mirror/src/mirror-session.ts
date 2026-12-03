import { setTimeout as delay } from 'node:timers/promises'
import type { ListSessionsResult } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { DaemonCreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import { DaemonConnectionLostError, DaemonRequestTimeoutError, SessionNotFoundError, TerminalSessionOwnerUnverifiedError, isDaemonEndpointGoneError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import { DaemonClient, type DaemonClientOptions } from '@loom/pty-holder-protocol/transport/client/daemon-client'
import { confirmPreservedEndpointLoss } from '../vendor/src/main/daemon/providers/adapter/daemon-preserved-endpoint-loss.ts'
import { setupEventRouting } from '../vendor/src/main/daemon/providers/adapter/daemon-pty-adapter.ts'
import { DaemonPtyInputClosedIncarnations } from '../vendor/src/main/daemon/providers/adapter/daemon-pty-input-closed-incarnations.ts'
import { providerSequenceFromCreateOrAttach } from '../vendor/src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts'
import { indexDaemonOwnerInventory, resolveDaemonInventoryOwner, resolveDaemonInventoryTerminationOwner } from '../vendor/src/main/daemon/providers/routing/daemon-session-owner-inventory.ts'
import { spawnDaemonAttachOnly } from '../vendor/src/main/daemon/providers/routing/daemon-session-owner-attach.ts'
import { appendPendingMultiplexOutput, getOutputAfterSnapshotSeq } from '../vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-replay.ts'
import type { TerminalOutputChunk } from '../vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-types.ts'
import { paintTerminalSnapshot, TerminalDisplayFilter } from './terminal-display.ts'

export type MirrorOptions = {
  sessionId: string
  endpoints: () => DaemonClientOptions[] | Promise<DaemonClientOptions[]>
  observe: boolean
  size: () => { cols: number; rows: number }
  render: (ansi: string) => boolean
  waitForDrain: (signal: AbortSignal) => Promise<void>
}

class Resync extends Error {}
const timeout = 4_000
const retryable = (error: unknown) => error instanceof Resync || error instanceof DaemonConnectionLostError ||
  error instanceof DaemonRequestTimeoutError || error instanceof TerminalSessionOwnerUnverifiedError ||
  isDaemonEndpointGoneError(error)

export class MirrorSession {
  private readonly stop = new AbortController()
  private readonly startup = Promise.withResolvers<void>()
  private readonly completion = Promise.withResolvers<{ exitCode: number; error?: unknown }>()
  readonly finished = this.completion.promise
  private connection?: DaemonClient
  private input?: DaemonClient
  private incarnation?: string
  private sequence = 0

  constructor(private readonly options: MirrorOptions) {}
  get readyForInput(): boolean { return this.input !== undefined }
  get inputGeneration(): string | null { return this.input?.clientId ?? null }

  async start(): Promise<void> {
    void this.run()
    await Promise.race([this.startup.promise, this.finished])
  }

  private async run(): Promise<void> {
    const { signal } = this.stop
    while (!signal.aborted) {
      const expires = Date.now() + 30_000
      await confirmPreservedEndpointLoss({
        connect: async () => {
          await this.options.waitForDrain(signal)
          await this.attach()
        },
        shouldContinue: () => !signal.aborted,
        processExited: () => false,
        retryOn: (error) => Date.now() < expires && retryable(error) &&
          (this.incarnation !== undefined || !(error instanceof TerminalSessionOwnerUnverifiedError)),
        delaysMs: [0, 100, 250, 1_000],
        sleep: (ms) => delay(ms, undefined, { signal })
      }).catch((error: unknown) => { if (!signal.aborted) this.end(1, error) })
    }
  }

  private async findOwner() {
    const endpoints = (await this.options.endpoints()).map((options) => new DaemonClient(options))
    let selected: DaemonClient | undefined
    try {
      const entries = await Promise.all(endpoints.map(async (provider) => {
        try {
          await provider.ensureConnectedWithin(timeout)
          const { sessions } = await provider.request<ListSessionsResult>('listSessions', undefined, timeout, this.stop.signal)
          const processes = sessions.filter((session) => session.isAlive)
            .map((session) => ({ id: session.sessionId, incarnationId: session.incarnationId }))
          return { provider, processes }
        } catch {
          return { provider, processes: null }
        }
      }))
      this.stop.signal.throwIfAborted()
      const inventory = indexDaemonOwnerInventory(entries)
      const id = this.options.sessionId
      const owner = this.incarnation
        ? resolveDaemonInventoryTerminationOwner(inventory, id, this.incarnation)
        : resolveDaemonInventoryOwner(inventory, id)
      if (owner.kind === 'replaced') throw new Error('The session now has a different PTY incarnation')
      if (owner.kind === 'absent' && !this.incarnation) throw new SessionNotFoundError(id)
      if (owner.kind !== 'owner' || !owner.incarnationId) throw new TerminalSessionOwnerUnverifiedError(id)
      selected = owner.provider
      return { client: selected, incarnation: owner.incarnationId }
    } finally {
      for (const client of endpoints) {
        if (client !== selected) client.disconnect()
      }
    }
  }

  private async attach(): Promise<void> {
    const { client, incarnation } = await this.findOwner()
    const { sessionId, observe, size, render, waitForDrain } = this.options
    const signal = this.stop.signal
    this.connection = client
    const ended = Promise.withResolvers<void>()
    const pending = { pendingOutput: [] as TerminalOutputChunk[], pendingOutputBytes: 0, pendingOutputOverflowed: false }
    const inputClosed = new DaemonPtyInputClosedIncarnations()
    const display = new TerminalDisplayFilter()
    let live = false
    let exitCode: number | undefined
    const lose = () => { this.input = undefined; this.connection = undefined; client.disconnect() }
    const consume = (chunk: TerminalOutputChunk): void => {
      const { rawLength = chunk.data.length, seq = this.sequence + rawLength, transformed } = chunk.meta ?? {}
      const tail = getOutputAfterSnapshotSeq({ ...chunk, meta: { seq, rawLength, transformed } }, this.sequence)
      if (seq - rawLength > this.sequence || (!tail && seq > this.sequence)) return lose()
      this.sequence = Math.max(this.sequence, seq)
      if (tail && !render(display.accept(tail.data))) lose()
    }
    client.onConnectionClosed(() => ended.resolve())
    setupEventRouting(client, sessionId, (event) => {
      if (this.connection !== client || signal.aborted) return
      if (event.event === 'dataGap') lose()
      if (event.event === 'terminalError') this.end(1, new Error(event.payload.message))
      if (event.event === 'inputClosed') {
        inputClosed.record(sessionId, event.payload.incarnationId)
        if (event.payload.incarnationId === incarnation) this.input = undefined
      }
      if (event.event === 'exit' && event.payload.incarnationId === incarnation) {
        exitCode = event.payload.code
        if (live) this.end(exitCode)
      }
      if (event.event === 'data') {
        const { data, ...meta } = event.payload
        if (live) consume({ data, meta, bytes: 0 })
        else appendPendingMultiplexOutput(pending, data, meta)
        if (pending.pendingOutputOverflowed) lose()
      }
    })
    try {
      const provider = { spawn: async () => {
        const result = await client.request<DaemonCreateOrAttachResult>('createOrAttach', { sessionId, attachOnly: true, ...size() }, timeout, signal)
        return { id: sessionId, isReattach: !result.isNew, incarnationId: result.incarnationId, result }
      } }
      type Spawn = Awaited<ReturnType<typeof provider.spawn>>
      const { result } = await spawnDaemonAttachOnly<Spawn, typeof provider>({ sessionId, signal }, [provider], new Map(), new Map(), {
        resolve: async () => ({ kind: 'unknown' }), recordRoute: () => {}, forgetRoute: () => {}
      }).catch((error: unknown) => {
        if (error instanceof SessionNotFoundError) throw new TerminalSessionOwnerUnverifiedError(sessionId)
        throw error
      })
      if (result.isNew || result.incarnationId !== incarnation) throw new Error('The PTY incarnation changed during attach')
      const baseline = providerSequenceFromCreateOrAttach(result)?.value
      if (!result.snapshot || baseline === undefined || !Number.isSafeInteger(baseline) || baseline < this.sequence) throw new Resync()
      this.incarnation = incarnation
      this.sequence = baseline
      inputClosed.sync(sessionId, result)
      const manual = !observe && !inputClosed.isClosed(sessionId, incarnation) && exitCode === undefined
      if (manual) await client.request('resize', { sessionId, ...size() }, timeout, signal)
      if (!render(paintTerminalSnapshot(result.snapshot, display))) await waitForDrain(signal)
      if (!client.isConnected()) throw new Resync()
      for (const chunk of pending.pendingOutput.splice(0)) {
        consume(chunk)
        if (!client.isConnected()) throw new Resync()
      }
      live = true
      this.input = manual && !inputClosed.isClosed(sessionId, incarnation) ? client : undefined
      this.startup.resolve()
      if (exitCode !== undefined) this.end(exitCode)
      await ended.promise
    } finally {
      lose()
    }
  }

  async write(data: string): Promise<void> { await this.requestInput('write', { data }) }
  async resize(): Promise<void> { await this.requestInput('resize', this.options.size()) }

  private async requestInput(type: 'write' | 'resize', payload: object): Promise<void> {
    const client = this.input
    if (!client) return
    try {
      await client.request(type, { sessionId: this.options.sessionId, ...payload }, timeout, this.stop.signal)
    } catch (error) {
      if (this.input !== client) return
      if (retryable(error)) client.disconnect()
      else this.end(1, error)
    }
  }

  async close(): Promise<void> {
    const client = this.connection
    this.input = undefined
    this.stop.abort()
    await client?.request('detach', { sessionId: this.options.sessionId }, 500).catch(() => {})
    this.end(0)
  }

  private end(exitCode: number, error?: unknown): void {
    this.stop.abort()
    this.input = undefined
    this.connection?.disconnect()
    this.completion.resolve({ exitCode, error })
  }
}
