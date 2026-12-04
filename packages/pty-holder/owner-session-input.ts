import { MirrorLeases } from './owner-mirror-leases'
import type { OwnerPromptAccess } from './owner-input-port'
import type { OwnerWriteFactory, WritePort } from '@loom/pty-holder-protocol/write-port'
import { isValidPtySize } from '@loom/pty-holder-protocol/protocol/daemon-pty-size'
import type { DaemonRequest } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { ConnectedDaemonClient } from './server/daemon-client-connections'
import type { Session } from './sessions/session'
import type { TerminalHost } from './terminal-host/terminal-host'
import type { TerminalSendParameters } from './upstream/src/main/runtime/rpc/methods/terminal/terminal-send-method'
import { OrcaPtyHost } from './orca-pty-host'
import { holderSendResult, isMissingWriteReceipt, type HolderSendResult } from './holder-send-result'
import { AgentPromptSubmissionQueue } from './upstream/src/main/runtime/terminal/input/terminal-agent-status-and-submission'
import { isTerminalQueryReply } from './upstream/src/shared/terminal/protocol/queries/terminal-query-reply'

/** Authenticated v68 requests use the attachment's incarnation, including after queueing. */
export class OwnerSessionInput {
  private readonly attached = new Map<ConnectedDaemonClient, Map<string, { incarnation: string }>>()
  private readonly leases = new MirrorLeases()
  private readonly ports = new WeakMap<Session, WritePort>()
  private readonly sendQueue = new AgentPromptSubmissionQueue()
  private readonly activeSends = new Map<string, Promise<HolderSendResult>>()

  constructor(
    private readonly host: TerminalHost,
    private readonly factory?: OwnerWriteFactory
  ) {}

  get inFlight(): number {
    return this.activeSends.size
  }

  authorize(connection: ConnectedDaemonClient, request: DaemonRequest): void {
    if (connection.access === 'owner') return
    if (!connection.streamSocket || connection.streamSocket.destroyed) {
      throw new Error('Daemon client connection is incomplete; reconnect')
    }
    switch (request.type) {
      case 'createOrAttach':
        if (request.payload.attachOnly === true &&
            !request.payload.agentSessionEnsure &&
            request.payload.historySeed === undefined &&
            request.payload.historySeedTransferId === undefined) return
        break
      case 'getSnapshot':
      case 'getSize':
        this.current(connection, request.payload.sessionId)
        return
      case 'ping':
      case 'listSessions':
      case 'detach':
        return
      case 'write':
      case 'resize':
        if (connection.access === 'manual') return
    }
    throw new Error('RPC is beyond this mirror connection’s authority')
  }

  attach(connection: ConnectedDaemonClient, sessionId: string, incarnation: string): void {
    const session = this.host.getSession(sessionId)
    this.port(session)
    const sessions = this.attached.get(connection) ?? new Map<string, { incarnation: string }>()
    sessions.set(sessionId, { incarnation })
    this.attached.set(connection, sessions)
  }

  detach(connection: ConnectedDaemonClient, sessionId: string): void {
    const sessions = this.attached.get(connection)
    sessions?.delete(sessionId)
    if (sessions?.size === 0) this.attached.delete(connection)
    this.leases.detach(connection, sessionId)
  }

  disconnect(connection: ConnectedDaemonClient): void {
    this.attached.delete(connection)
    this.leases.disconnect(connection)
  }

  forget(sessionId: string): void {
    for (const [connection, sessions] of this.attached) {
      if (sessions.has(sessionId)) this.detach(connection, sessionId)
    }
  }

  reportFocusLost(sessionId: string): void {
    const session = this.host.getSession(sessionId)
    this.port(session)?.invalidate()
    session.reportFocusLost()
  }

  async write(connection: ConnectedDaemonClient, sessionId: string, data: string): Promise<void> {
    const session = this.current(connection, sessionId)
    const admit = this.captureAdmission(connection, session)
    admit()
    const port = this.port(session)
    if (port) {
      const written = await port.manualWrite(data, admit)
      if (written !== Buffer.byteLength(data)) throw new Error('Manual PTY write was incomplete')
    } else {
      this.host.write(sessionId, data)
    }
  }

  async resize(connection: ConnectedDaemonClient, sessionId: string, cols: number, rows: number): Promise<void> {
    if (!isValidPtySize(cols, rows)) throw new Error('Invalid terminal size')
    const session = this.current(connection, sessionId)
    const port = this.port(session)
    if (connection.access === 'manual') {
      // Receipt of the attach snapshot lets the viewer verify its old incarnation before asking.
      this.leases.attach(connection, sessionId, session.incarnationId, 'manual', () => port?.invalidate())
    }
    const admit = this.captureAdmission(connection, session)
    admit()
    if (port) await port.resize(cols, rows, admit)
    else this.host.resize(sessionId, cols, rows)
  }

  async send(connection: ConnectedDaemonClient, params: TerminalSendParameters, prompt: OwnerPromptAccess) {
    const { terminal, expectedIncarnationId, actionId, text, expect } = params
    const session = this.current(connection, terminal)
    if (session.incarnationId !== expectedIncarnationId || prompt.launchNonce !== expect.binding.coreId ||
        expect.binding.address !== terminal || expect.binding.pid !== session.pid ||
        expect.binding.createdMs !== session.createdAt || expect.binding.cwd !== session.getCwd()) {
      throw new Error('Terminal send binding is not current')
    }
    const owner = this.ports.get(session)
    if (!owner) throw new Error('Terminal send owner is unavailable')
    const key = JSON.stringify([terminal, actionId])
    const inFlight = this.activeSends.get(key)
    if (inFlight) return inFlight
    const admit = this.captureAdmission(connection, session)
    const admitted = () => {
      try {
        return admit()
      } catch {
        return false
      }
    }
    const result = this.sendQueue.serializeAgentPromptSubmission(terminal, session.incarnationId, async () => {
      if (!admitted()) {
        const prior = owner.lookupReceipt(actionId)
        if (isMissingWriteReceipt(prior.paste) && isMissingWriteReceipt(prior.submit)) {
          await owner.skipWrite(actionId, 'paste', 'send_admission_expired')
          await owner.skipWrite(actionId, 'submit', 'send_admission_expired')
        }
        return holderSendResult(actionId, owner.lookupReceipt(actionId))
      }
      const adapter = new OrcaPtyHost({
        runtimeDir: prompt.runtimeDir, protocolVersion: prompt.protocolVersion, launchNonce: prompt.launchNonce,
        incarnationId: session.incarnationId, binding: expect.binding
      }, owner, admitted)
      try {
        return await adapter.send(terminal, actionId, text, expect)
      } finally {
        await adapter.dispose()
      }
    })
    this.activeSends.set(key, result)
    try {
      return await result
    } finally {
      this.activeSends.delete(key)
    }
  }

  async getSendReceipt(terminal: string, actionId: string, prompt: OwnerPromptAccess): Promise<HolderSendResult> {
    return this.activeSends.get(JSON.stringify([terminal, actionId])) ??
      holderSendResult(actionId, prompt.lookup(terminal, actionId))
  }

  private current(connection: ConnectedDaemonClient, sessionId: string, expected?: Session): Session {
    const session = this.host.getSession(sessionId)
    if (
      !connection.streamSocket || connection.streamSocket.destroyed ||
      session.isTerminating || (expected && expected !== session) ||
      this.attached.get(connection)?.get(sessionId)?.incarnation !== session.incarnationId
    ) {
      throw new Error('Current PTY attachment required')
    }
    return session
  }

  private captureAdmission(connection: ConnectedDaemonClient, session: Session): () => true {
    const { sessionId, incarnationId } = session
    const attachment = this.attached.get(connection)?.get(sessionId)
    const assertManual = connection.access === 'manual'
      ? this.leases.captureManual(connection, sessionId, incarnationId)
      : null
    return () => {
      this.current(connection, sessionId, session)
      if (attachment !== this.attached.get(connection)?.get(sessionId)) {
        throw new Error('Current PTY attachment required')
      }
      if (assertManual) {
        assertManual()
      } else if (this.leases.held(sessionId, incarnationId)) {
        throw new Error('Manual input lease already held')
      }
      return true
    }
  }

  port(session: Session): WritePort | undefined {
    let port = this.ports.get(session)
    if (!port && this.factory) {
      port = this.factory(session, () => this.leases.held(session.sessionId, session.incarnationId))
      this.ports.set(session, port)
      const input = port
      session.onParsedOutput(() => input.observeOutput())
      session.setAutomaticReply((data) => { void input.automaticReply(data, isTerminalQueryReply(data)).catch(() => {}) })
    }
    return port
  }
}
