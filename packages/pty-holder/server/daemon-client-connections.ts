// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-client-connections.ts

import { daemonHelloResizeModel } from '@loom/pty-holder-protocol/protocol/daemon-history-replay-pty'
import type { Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { isDaemonRequestFrame, isHelloFrame } from './daemon-client-frame-guards'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import {
  createNdjsonParser,
  encodeNdjson
} from '@loom/pty-holder-protocol/upstream/src/shared/json-stream/main-process-ndjson-framer'
import {
  BINARY_STREAM_FRAMING,
  type DaemonStreamFraming
} from '@loom/pty-holder-protocol/transport/framing/daemon-stream-binary-framing'
import type { DaemonRequest } from '@loom/pty-holder-protocol/protocol/daemon-rpc-contract'
import type { HelloMessage } from '@loom/pty-holder-protocol/protocol/daemon-hello-protocol'
import { retryableHelloRefusal } from './daemon-hello-fence'

// Kernel probe timing can exceed this idle delay; producer-stall recovery has its own bound.
const STREAM_SOCKET_KEEPALIVE_DELAY_MS = 30_000

export type ConnectionAccess = 'owner' | 'observe' | 'manual'

export type ConnectedDaemonClient = {
  access: ConnectionAccess
  clientId: string
  controlSocket: Socket
  streamSocket: Socket | null
  /** Set per stream socket by its hello; absent means NDJSON. */
  streamFraming?: DaemonStreamFraming
  authenticatedPairEstablished: boolean
}

type DaemonClientConnectionOptions = {
  token: string
  mirrorTokens?: { observe: string; manual: string }
  terminalSendReceipts?: boolean
  protocolVersion: number
  identity: {
    launchNonce: string | null
    startedAtMs: number | null
    entryPath: string | null
    appVersion: string | null
    spawnerExecPath: string | null
  }
  log: DaemonFileLog
  streamDataBatcher: DaemonStreamDataBatcher
  isAcceptingWork: () => boolean
  onTransportChanged: () => void
  onAuthenticatedPair: () => void
  onControlRequest: (socket: Socket, clientId: string, request: DaemonRequest) => void
  onControlReplaced: (clientId: string) => void
  onClientDisconnected: (clientId: string) => void
  onStreamDisconnected: (clientId: string) => void
}

export class DaemonClientConnections {
  private readonly clients = new Map<string, ConnectedDaemonClient>()
  private readonly transportSockets = new Set<Socket>()

  constructor(private readonly options: DaemonClientConnectionOptions) {}

  accept(socket: Socket): void {
    this.transportSockets.add(socket)
    socket.once('close', () => {
      if (this.transportSockets.delete(socket)) {
        this.options.onTransportChanged()
      }
    })
    socket.on('error', () => socket.destroy())

    if (!this.options.isAcceptingWork()) {
      socket.end(retryableHelloRefusal())
      return
    }
    const decoder = new StringDecoder('utf8')
    const parser = createNdjsonParser(
      (message) => this.handleFirstMessage(socket, message),
      () => socket.destroy()
    )
    socket.on('data', (chunk) => parser.feed(decoder.write(chunk)))
  }

  get(clientId: string): ConnectedDaemonClient | undefined {
    return this.clients.get(clientId)
  }

  values(): IterableIterator<ConnectedDaemonClient> {
    return this.clients.values()
  }

  get size(): number {
    return this.clients.size
  }

  get transportCount(): number {
    return this.transportSockets.size
  }

  hasOnlyTransportsFor(client: ConnectedDaemonClient): boolean {
    return [...this.transportSockets].every(
      (transport) => transport === client.controlSocket || transport === client.streamSocket
    )
  }

  dispose(): void {
    for (const client of this.clients.values()) {
      client.controlSocket.destroy()
      client.streamSocket?.destroy()
    }
    this.clients.clear()
    for (const socket of this.transportSockets) {
      socket.destroy()
    }
    this.transportSockets.clear()
  }

  private handleFirstMessage(socket: Socket, message: unknown): void {
    if (!isHelloFrame(message)) {
      this.options.log.log('client-hello-rejected', { reason: 'expected-hello' })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Expected hello' }))
      socket.destroy()
      return
    }
    const hello = message
    if (hello.version !== this.options.protocolVersion) {
      this.options.log.log('client-hello-rejected', {
        reason: 'protocol-mismatch',
        clientVersion: hello.version
      })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Protocol version mismatch' }))
      socket.destroy()
      return
    }
    const access = hello.token === this.options.token
      ? 'owner'
      : hello.token === this.options.mirrorTokens?.observe
        ? 'observe'
        : hello.token === this.options.mirrorTokens?.manual ? 'manual' : null
    if (!access) {
      this.options.log.log('client-hello-rejected', { reason: 'invalid-token', role: hello.role })
      socket.write(encodeNdjson({ type: 'hello', ok: false, error: 'Invalid token' }))
      socket.destroy()
      return
    }
    if (hello.role !== 'control' && hello.role !== 'stream') {
      this.options.log.log('client-hello-rejected', {
        reason: 'invalid-role',
        role: hello.role
      })
      socket.end(encodeNdjson({ type: 'hello', ok: false, error: 'Invalid role' }))
      return
    }
    const existing = this.clients.get(hello.clientId)
    if ((existing && existing.access !== access) || (hello.role === 'stream' && !existing)) {
      socket.end(encodeNdjson({ type: 'hello', ok: false, error: 'Connection role mismatch' }))
      return
    }
    this.acceptHello(socket, hello, access)
  }

  private acceptHello(socket: Socket, hello: HelloMessage, access: ConnectionAccess): void {
    const streamFraming: DaemonStreamFraming =
      hello.role === 'stream' && hello.streamFraming === BINARY_STREAM_FRAMING
        ? BINARY_STREAM_FRAMING
        : 'ndjson'
    this.options.log.log('client-hello-accepted', {
      role: hello.role,
      clientId: hello.clientId,
      ...(hello.role === 'stream' ? { streamFraming } : {})
    })
    const identity = this.options.identity
    socket.write(
      encodeNdjson({
        type: 'hello',
        ok: true,
        // Negotiate on the last NDJSON line before the client switches to binary frames.
        ...(streamFraming === BINARY_STREAM_FRAMING ? { streamFraming } : {}),
        ...daemonHelloResizeModel(),
        ...(hello.role === 'control' ? { visibleProjectionSnapshots: true } : {}),
        ...(hello.role === 'control' && access === 'owner' && this.options.terminalSendReceipts
          ? { terminalSendReceipts: true }
          : {}),
        ...(identity.launchNonce && identity.startedAtMs
          ? {
              daemonIdentity: {
                pid: process.pid,
                startedAtMs: identity.startedAtMs,
                launchNonce: identity.launchNonce,
                ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
                ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
                ...(identity.spawnerExecPath ? { spawnerExecPath: identity.spawnerExecPath } : {})
              }
            }
          : {})
      })
    )

    if (hello.role === 'control') {
      this.installControlSocket(socket, hello.clientId, access)
      return
    }
    if (hello.role === 'stream') {
      const client = this.clients.get(hello.clientId)
      if (!client) {
        socket.destroy()
        return
      }
      this.installStreamSocket(socket, client, streamFraming)
      client.authenticatedPairEstablished = true
      this.options.onAuthenticatedPair()
      return
    }
    socket.destroy()
  }

  private installControlSocket(socket: Socket, clientId: string, access: ConnectionAccess): void {
    const previous = this.clients.get(clientId)
    const client: ConnectedDaemonClient = {
      access,
      clientId,
      controlSocket: socket,
      streamSocket: null,
      authenticatedPairEstablished: false
    }
    if (previous) {
      this.options.onControlReplaced(clientId)
    }
    this.clients.set(clientId, client)
    this.setupControlParser(socket, clientId)
    previous?.streamSocket?.destroy()
    previous?.controlSocket.destroy()
  }

  private setupControlParser(socket: Socket, clientId: string): void {
    const decoder = new StringDecoder('utf8')
    const parser = createNdjsonParser(
      (message) => {
        if (isDaemonRequestFrame(message)) {
          this.options.onControlRequest(socket, clientId, message)
          return
        }
        this.options.log.log('client-frame-rejected', { clientId })
        socket.destroy()
      },
      () => {}
    )
    socket.removeAllListeners('data')
    socket.on('data', (chunk) => parser.feed(decoder.write(chunk)))
    socket.on('close', () => {
      const client = this.clients.get(clientId)
      if (client?.controlSocket !== socket) {
        return
      }
      this.options.onClientDisconnected(clientId)
      client.streamSocket?.destroy()
      this.clients.delete(clientId)
      this.options.onTransportChanged()
    })
  }

  private installStreamSocket(
    socket: Socket,
    client: ConnectedDaemonClient,
    streamFraming: DaemonStreamFraming
  ): void {
    const previous = client.streamSocket
    if (previous && previous !== socket) {
      this.options.onStreamDisconnected(client.clientId)
    }
    socket.removeAllListeners('data')
    // Probe half-open TCP peers; local pipes and SSH relay stalls still need the producer watchdog.
    socket.setKeepAlive(true, STREAM_SOCKET_KEEPALIVE_DELAY_MS)
    client.streamSocket = socket
    client.streamFraming = streamFraming
    socket.on('drain', () => this.options.streamDataBatcher.flush(client.clientId))
    const cleanup = (): void => {
      socket.removeListener('close', cleanup)
      socket.removeListener('error', cleanup)
      if (this.clients.get(client.clientId) !== client || client.streamSocket !== socket) {
        return
      }
      this.options.onStreamDisconnected(client.clientId)
      client.streamSocket = null
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
    if (previous && previous !== socket) {
      previous.destroy()
    }
  }
}
