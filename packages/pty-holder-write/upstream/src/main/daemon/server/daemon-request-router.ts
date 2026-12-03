// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/server/daemon-request-router.ts

import type { ResizeRequest, WriteRequest } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-rpc-contract.ts'

type WriteRouterOptions<Client> = {
  host: {
    write(sessionId: string, data: string): Promise<unknown>
    resize(sessionId: string, cols: number, rows: number): Promise<void>
  }
  attachments: {
    recordInput(sessionId: string): void
    clearInput(sessionId: string): void
  }
  isSessionNotFound(error: unknown): boolean
  sendSessionLostEvent(client: Client | undefined, sessionId: string): void
}

export class DaemonWriteRouter<Client> {
  constructor(privateOptions: WriteRouterOptions<Client>) {
    this.options = privateOptions
  }

  private readonly options: WriteRouterOptions<Client>

  async write(
    client: Client | undefined,
    sessionId: WriteRequest['payload']['sessionId'],
    data: WriteRequest['payload']['data']
  ): Promise<Record<string, never>> {
    try {
      this.options.attachments.recordInput(sessionId)
      await this.options.host.write(sessionId, data)
    } catch (error) {
      this.options.attachments.clearInput(sessionId)
      if (this.options.isSessionNotFound(error)) {
        this.options.sendSessionLostEvent(client, sessionId)
      }
      throw error
    }
    return {}
  }

  async resize(
    client: Client | undefined,
    sessionId: ResizeRequest['payload']['sessionId'],
    cols: ResizeRequest['payload']['cols'],
    rows: ResizeRequest['payload']['rows']
  ): Promise<Record<string, never>> {
    try {
      await this.options.host.resize(sessionId, cols, rows)
    } catch (error) {
      if (this.options.isSessionNotFound(error)) {
        this.options.sendSessionLostEvent(client, sessionId)
      }
      throw error
    }
    return {}
  }
}
