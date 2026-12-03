// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/health/daemon-health-requests.ts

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
