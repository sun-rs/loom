// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-server-lifecycle.ts

import { createServer, type Server, type Socket } from 'node:net'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import type { DaemonFileLog } from '../observability/daemon-file-log'

type PendingShutdownReply = { start: () => void }

type DaemonServerLifecycleOptions = {
  endpoint: DaemonEndpointLifecycle
  log: DaemonFileLog
  isIdle: () => boolean
  disposeResources: () => Promise<void>
  onIdleShutdown: () => void
  onShutdownRequested: () => void
}

export class DaemonServerLifecycle {
  private static readonly SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS = 1_000
  private server: Server | null = null
  private startupFailure: Error | null = null
  private state: 'running' | 'idle-shutdown-pending' | 'shutting-down' = 'running'
  private retirementRequested = false
  private shutdownPromise: Promise<void> | null = null
  private ordinaryShutdownServerClose: Promise<void> | null = null
  private readonly pendingShutdownReplies = new Map<string, PendingShutdownReply>()

  constructor(private readonly options: DaemonServerLifecycleOptions) {}

  isAcceptingWork(): boolean {
    return this.state === 'running'
  }

  async start(handleConnection: (socket: Socket) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = createServer(handleConnection)
      let startupSettled = false
      const onServerError = (error: Error): void => {
        if (startupSettled) {
          this.options.log.log('server-error', { message: error.message })
          console.warn(`[daemon] Socket server error: ${error.message}`)
          return
        }
        startupSettled = true
        this.startupFailure = error
        reject(error)
      }
      this.server.on('error', onServerError)
      const bindPath = this.options.endpoint.bindPath()
      this.server.listen(bindPath, () => {
        this.options.endpoint.secureBindPath(bindPath)
        const abandonStartup = (error: unknown): void => {
          startupSettled = true
          const server = this.server
          this.server = null
          reject(error)
          server?.close()
          this.options.endpoint.abandonBindPath(bindPath)
        }
        void this.options.endpoint.publish(bindPath).then(() => {
          if (this.startupFailure) {
            this.options.endpoint.retireUnstarted()
            abandonStartup(this.startupFailure)
            return
          }
          this.options.endpoint.startOwnershipWatch()
          startupSettled = true
          resolve()
        }, abandonStartup)
      })
    })
  }

  shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      const serverClose = this.beginOrdinaryShutdownFence()
      this.shutdownPromise = this.finishOrdinaryShutdown(serverClose)
    }
    return this.shutdownPromise
  }

  onEndpointOwnershipLost(): void {
    this.retirementRequested = true
    this.reevaluateIdleShutdown()
  }

  reevaluateIdleShutdown(): void {
    if (this.state !== 'running') {
      return
    }
    if (this.retirementRequested && this.options.isIdle()) {
      this.beginIdleShutdown()
    }
  }

  beginOrdinaryShutdownFence(): Promise<void> {
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    this.ordinaryShutdownServerClose ??= this.beginServerClose()
    return this.ordinaryShutdownServerClose
  }

  retireAfterIdleReply(clientId: string, requestId: string, socket: Socket): void {
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    this.retirementRequested = false
    const serverClose = this.beginServerClose()
    this.deferShutdownUntilReply(clientId, requestId, socket, () =>
      this.finishIdleShutdown(serverClose)
    )
  }

  startPendingShutdownReply(clientId: string, requestId: string): void {
    this.pendingShutdownReplies.get(this.shutdownReplyKey(clientId, requestId))?.start()
  }


  private beginIdleShutdown(): void {
    if (this.state !== 'running') {
      return
    }
    this.state = 'idle-shutdown-pending'
    if (!this.options.isIdle()) {
      this.state = 'running'
      this.reevaluateIdleShutdown()
      return
    }
    this.options.onShutdownRequested()
    this.state = 'shutting-down'
    const serverClose = this.beginServerClose()
    this.shutdownPromise = this.finishIdleShutdown(serverClose)
  }

  private async finishOrdinaryShutdown(serverClose: Promise<void>): Promise<void> {
    this.options.endpoint.unlinkOwnedArtifacts()
    await this.disposeResources()
    await serverClose
  }

  private async finishIdleShutdown(serverClose: Promise<void>): Promise<void> {
    this.options.endpoint.unlinkOwnedArtifacts()
    await this.disposeResources()
    await serverClose
    this.options.onIdleShutdown()
  }

  private async disposeResources(): Promise<void> {
    await this.options.disposeResources()
    this.pendingShutdownReplies.clear()
  }

  private beginServerClose(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private deferShutdownUntilReply(
    clientId: string,
    requestId: string,
    socket: Socket,
    finish: () => Promise<void>
  ): void {
    const key = this.shutdownReplyKey(clientId, requestId)
    let started = false
    let timer: ReturnType<typeof setTimeout>
    const start = (): void => {
      if (started) {
        return
      }
      started = true
      clearTimeout(timer)
      socket.off('close', start)
      socket.off('error', start)
      this.pendingShutdownReplies.delete(key)
      this.shutdownPromise ??= finish()
    }
    timer = setTimeout(start, DaemonServerLifecycle.SHUTDOWN_REPLY_FLUSH_TIMEOUT_MS)
    timer.unref()
    socket.once('close', start)
    socket.once('error', start)
    this.pendingShutdownReplies.set(key, { start })
  }

  private shutdownReplyKey(clientId: string, requestId: string): string {
    return `${clientId}\u0000${requestId}`
  }
}
