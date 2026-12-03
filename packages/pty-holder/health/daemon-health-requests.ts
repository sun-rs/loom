// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/health/daemon-health-requests.ts

import { ptySpawnHealthPlatformCoverage } from './daemon-health-identity'
import { checkDaemonAsyncIo } from './daemon-async-io-probe'
import type { DaemonFileLog } from '../observability/daemon-file-log'

export type PingRequest = {
  id: string
  type: 'ping'
}

export type SystemResolverHealthRequest = {
  id: string
  type: 'systemResolverHealth'
}

export type PtySpawnHealthRequest = {
  id: string
  type: 'ptySpawnHealth'
}

export type AsyncIoHealthRequest = {
  id: string
  type: 'asyncIoHealth'
}

export type FullDiskAccessStatusRequest = {
  id: string
  type: 'fullDiskAccessStatus'
}

type HealthRequest =
  | PingRequest
  | PtySpawnHealthRequest
  | AsyncIoHealthRequest

export class DaemonHealthRequests {
  private asyncIoStalled = false

  constructor(
    private readonly ptySpawnHealthCheck: () => Promise<void>,
    private readonly log: Pick<DaemonFileLog, 'log'>
  ) {}

  async handle(request: HealthRequest): Promise<unknown> {
    switch (request.type) {
      case 'ping':
        return { pong: true }
      case 'ptySpawnHealth':
        await this.ptySpawnHealthCheck()
        return { healthy: true, coverage: ptySpawnHealthPlatformCoverage() }
      case 'asyncIoHealth': {
        const health = await checkDaemonAsyncIo()
        const stalled = health.state === 'stalled'
        if (stalled !== this.asyncIoStalled) {
          this.asyncIoStalled = stalled
          this.log.log(stalled ? 'async-io-stalled' : 'async-io-recovered', {
            pendingMs: health.pendingMs
          })
        }
        return health
      }
    }
  }
}
