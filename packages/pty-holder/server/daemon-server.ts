// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-server.ts

import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { setImmediate as waitForImmediate } from 'node:timers/promises'
import { DaemonClientConnections } from './daemon-client-connections'
import { createDaemonSessionStreams } from './daemon-session-streams'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { createNoopDaemonFileLog, type DaemonFileLog } from '../observability/daemon-file-log'
import { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'
import { DaemonRequestRouter } from './daemon-request-router'
import { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonServerOptions } from './daemon-server-options'
import type { DaemonSessionAttachments } from './daemon-session-attachments'
import { DaemonTerminalAdmission } from './daemon-terminal-admission'
import { checkPtySpawnHealth } from '../pty-subprocess/pty-subprocess'
import { TerminalHistorySeedTransferRegistry } from '../history/seed-transfer/terminal-history-seed-transfer-registry'
import { TerminalHost } from '../terminal-host/terminal-host'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '@loom/pty-holder-protocol/protocol/daemon-protocol-version'
import type { DaemonRequest } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import { answerDaemonControlRequest } from './daemon-control-request'
import { OwnerSessionInput } from '../owner-session-input'
import type { OwnerPromptAccess } from '../owner-input-port'
import { TERMINAL_SEND_METHOD, TERMINAL_SEND_RECEIPT_METHOD } from '../upstream/src/main/runtime/rpc/methods/terminal/terminal-send-method'

export class DaemonServer {
  private readonly log: DaemonFileLog
  readonly host: TerminalHost
  private readonly ownerInput: OwnerSessionInput
  private readonly ownerPrompt?: OwnerPromptAccess
  private readonly disposeOwnerInput: () => void
  private readonly streamDataBatcher: DaemonStreamDataBatcher
  private readonly attachments: DaemonSessionAttachments
  private readonly historySeedTransfers = new TerminalHistorySeedTransferRegistry()
  private readonly preparations: DaemonPtySpawnPreparations
  private readonly connections: DaemonClientConnections
  private readonly endpoint: DaemonEndpointLifecycle
  private readonly lifecycle: DaemonServerLifecycle
  private readonly admission: DaemonTerminalAdmission
  private readonly requestRouter: DaemonRequestRouter

  constructor(options: DaemonServerOptions) {
    this.log = options.log ?? createNoopDaemonFileLog()
    this.ownerPrompt = options.ownerPrompt
    this.disposeOwnerInput = options.disposeOwnerInput ?? (() => {})
    this.host = new TerminalHost({
      spawnSubprocess: options.spawnSubprocess,
      initializeSession: (session) => { this.ownerInput.port(session) },
      reportReadinessEvent: (event, details) => this.log.log(event, details),
      onSessionReaped: (sessionId) => {
        this.ownerInput.forget(sessionId)
        this.attachments.release(sessionId)
        this.streamDataBatcher.refreshSessionDroppability(sessionId)
        options.onPtySessionExit?.(sessionId)
        this.lifecycle.reevaluateIdleShutdown()
      }
    })
    this.ownerInput = new OwnerSessionInput(this.host, options.ownerInputFactory)
    const streams = createDaemonSessionStreams({
      host: this.host,
      connections: () => this.connections
    })
    this.attachments = streams.attachments
    this.streamDataBatcher = streams.streamDataBatcher
    this.preparations = new DaemonPtySpawnPreparations(
      options.preparePtySpawn ?? (() => Promise.resolve())
    )

    const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION
    const hasIdentity = protocolVersion >= CLEAN_DISCONNECT_PROTOCOL_VERSION
    const launchNonce = options.launchNonce ?? (hasIdentity ? randomUUID() : null)
    const startedAtMs =
      options.startedAtMs ?? (hasIdentity ? Date.now() - process.uptime() * 1000 : null)
    const token = randomUUID()

    this.connections = new DaemonClientConnections({
      token,
      mirrorTokens: options.mirrorTokens,
      terminalSendReceipts: this.ownerPrompt !== undefined,
      protocolVersion,
      identity: {
        launchNonce,
        startedAtMs,
        entryPath: options.entryPath ?? null,
        appVersion: options.appVersion ?? null,
        spawnerExecPath: options.spawnerExecPath ?? null
      },
      log: this.log,
      streamDataBatcher: this.streamDataBatcher,
      isAcceptingWork: () => this.lifecycle.isAcceptingWork(),
      onTransportChanged: () => this.lifecycle.reevaluateIdleShutdown(),
      onAuthenticatedPair: () => options.onAuthenticatedClientPair?.(),
      onControlRequest: (socket, clientId, request) => {
        // Unhandled request rejections are fatal to the daemon.
        this.handleRequest(socket, clientId, request).catch((error: unknown) => {
          this.log.log('client-request-failed', {
            error: error instanceof Error ? error.message : String(error)
          })
        })
      },
      onControlReplaced: (clientId) => this.releaseConnection(clientId),
      onClientDisconnected: (clientId) => this.releaseConnection(clientId),
      onStreamDisconnected: (clientId) => this.releaseConnection(clientId)
    })
    this.endpoint = new DaemonEndpointLifecycle({
      socketPath: options.socketPath,
      tokenPath: options.tokenPath,
      pidPath: options.pidPath ?? null,
      launchNonce,
      token,
      publishEndpointOwnership: options.publishEndpointOwnership ?? (() => {}),
      log: this.log,
      isServing: () => this.lifecycle.isAcceptingWork(),
      onOwnershipLost: () => {
        for (const connection of this.connections.values()) this.releaseConnection(connection.clientId)
        this.connections.dispose()
        this.lifecycle.onEndpointOwnershipLost()
      }
    })
    this.lifecycle = new DaemonServerLifecycle({
      endpoint: this.endpoint,
      log: this.log,
      isIdle: () => this.isIdle(),
      disposeResources: () => this.disposeResources(),
      onIdleShutdown: options.onIdleShutdown ?? (() => {}),
      onShutdownRequested: options.onShutdownRequested ?? (() => {})
    })
    this.admission = new DaemonTerminalAdmission({
      host: this.host,
      connections: this.connections,
      endpoint: this.endpoint,
      ownerInput: this.ownerInput,
      preparations: this.preparations,
      attachments: this.attachments,
      historySeedTransfers: this.historySeedTransfers,
      streamDataBatcher: this.streamDataBatcher,
      log: this.log,
      isAcceptingWork: () => this.lifecycle.isAcceptingWork(),
      requestEndpointRetirement: () => this.endpoint.requestRetirementForLoss(),
      reevaluateIdleShutdown: () => this.lifecycle.reevaluateIdleShutdown()
    })
    this.requestRouter = new DaemonRequestRouter({
      host: this.host,
      connections: this.connections,
      lifecycle: this.lifecycle,
      ownerInput: this.ownerInput,
      admission: this.admission,
      preparations: this.preparations,
      attachments: this.attachments,
      historySeedTransfers: this.historySeedTransfers,
      streamDataBatcher: this.streamDataBatcher,
      ptySpawnHealthCheck: options.ptySpawnHealthCheck ?? checkPtySpawnHealth,
      readAgent: options.readAgent,
      log: this.log
    })
  }

  private releaseConnection(clientId: string): void {
    const connection = this.connections.get(clientId)
    if (connection) this.ownerInput.disconnect(connection)
    this.preparations.cancelForClient(clientId)
    this.historySeedTransfers.clearOwner(clientId)
    this.streamDataBatcher.clear(clientId)
    this.attachments.detachClientSessions(clientId)
  }

  async start(): Promise<void> {
    await this.lifecycle.start((socket) => this.connections.accept(socket))
  }

  shutdown(): Promise<void> {
    return this.lifecycle.shutdown()
  }

  private isIdle(): boolean {
    const noClients = this.connections.transportCount === 0 && this.connections.size === 0
    return (
      this.admission.inFlight === 0 &&
      this.ownerInput.inFlight === 0 &&
      !this.host.hasLiveSessions() &&
      !this.host.hasPendingCreations() &&
      (this.endpoint.lost || noClients)
    )
  }

  private async disposeResources(): Promise<void> {
    this.endpoint.stopOwnershipWatch()
    this.preparations.cancelAll()
    const disposed = await Promise.allSettled([this.host.dispose()])
    this.disposeOwnerInput()
    const failure = disposed.find((result) => result.status === 'rejected')
    if (failure) {
      const error: unknown = failure.reason
      this.log.log('shutdown-dispose-failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
    this.streamDataBatcher.clear()
    this.historySeedTransfers.dispose()
    // Let canceled in-flight RPCs enqueue their protocol errors before transport destruction.
    await waitForImmediate()
    this.connections.dispose()
  }

  private async handleRequest(
    socket: Socket,
    clientId: string,
    request: DaemonRequest
  ): Promise<void> {
    return answerDaemonControlRequest(
      socket,
      request,
      async () => {
        const connection = this.connections.get(clientId)
        if (connection?.controlSocket !== socket) throw new Error('Control connection was replaced')
        const method: string = request.type
        if (method === TERMINAL_SEND_METHOD.name || method === TERMINAL_SEND_RECEIPT_METHOD.name) {
          const prompt = this.ownerPrompt
          if (connection.access !== 'owner' || !prompt) throw new Error('Terminal send is unavailable')
          const payload = 'payload' in request ? request.payload : undefined
          const runtime = {
            sendTerminalAgentPrompt: (params: Parameters<OwnerSessionInput['send']>[1]) =>
              this.ownerInput.send(connection, params, prompt),
            getTerminalSendReceipt: (sessionId: string, actionId: string) =>
              this.ownerInput.getSendReceipt(sessionId, actionId, prompt)
          }
          return method === TERMINAL_SEND_METHOD.name
            ? TERMINAL_SEND_METHOD.handler(TERMINAL_SEND_METHOD.params.parse(payload), { runtime })
            : TERMINAL_SEND_RECEIPT_METHOD.handler(TERMINAL_SEND_RECEIPT_METHOD.params.parse(payload), { runtime })
        }
        return this.requestRouter.route(clientId, request)
      },
      () => this.lifecycle.startPendingShutdownReply(clientId, request.id)
    )
  }
}
