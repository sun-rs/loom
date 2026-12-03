// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/daemon/daemon-async-io-health.ts

export type DaemonAsyncIoHealth = {
  state: 'healthy' | 'stalled'
  pendingMs: number
}

export type DaemonAsyncIoStatus = DaemonAsyncIoHealth | { state: 'unsupported' | 'unverifiable' }
