// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/crash-reporting/process-exits/main-process-lifecycle-identity.ts

import { randomUUID } from 'node:crypto'

export type MainProcessLifecycleIdentity = Readonly<{
  mainProcessPid: number
  mainProcessLaunchId: string
  mainProcessStartedAt: string
}>

// Reloads share this identity; relaunches need a new ID even if the OS recycles the PID.
const mainProcessLifecycleIdentity: MainProcessLifecycleIdentity = Object.freeze({
  mainProcessPid: process.pid,
  mainProcessLaunchId: randomUUID(),
  mainProcessStartedAt: new Date(Date.now() - process.uptime() * 1_000).toISOString()
})

export function getMainProcessLifecycleIdentity(): MainProcessLifecycleIdentity {
  return mainProcessLifecycleIdentity
}
