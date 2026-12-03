// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/routing/daemon-session-owner-inventory.ts

import { chooseSessionOwner, type OwnerCandidate } from './daemon-session-owner-choice.ts'

type InventoryProcess = { id: string; incarnationId?: string }
type DaemonSessionOwnerResolution<T> =
  | { kind: 'owner'; provider: T; incarnationId?: string }
  | { kind: 'absent' | 'unknown' }

export type ProviderInventory<T> = {
  provider: T
  processes: InventoryProcess[] | null
}

export type OwnerInventory<T> = {
  candidatesBySessionId: Map<string, OwnerCandidate<T>[]>
  complete: boolean
}

export function indexDaemonOwnerInventory<T>(entries: ProviderInventory<T>[]): OwnerInventory<T> {
  const candidatesBySessionId = new Map<string, OwnerCandidate<T>[]>()
  let complete = true
  for (const entry of entries) {
    if (!entry.processes) {
      complete = false
      continue
    }
    for (const process of entry.processes) {
      const candidates = candidatesBySessionId.get(process.id) ?? []
      candidates.push({ provider: entry.provider, process })
      candidatesBySessionId.set(process.id, candidates)
    }
  }
  return { candidatesBySessionId, complete }
}

function selectInventoryOwner<T>(
  candidates: readonly OwnerCandidate<T>[],
  complete: boolean,
  expectedIncarnationId?: string,
  expectedIncarnationIsAuthoritative = false
): OwnerCandidate<T> | undefined {
  const owner = chooseSessionOwner({
    candidates,
    inventoryComplete: complete,
    expectedIncarnationId,
    expectedIncarnationIsAuthoritative
  })
  if (!owner || (expectedIncarnationId && owner.process.incarnationId === expectedIncarnationId)) {
    return owner
  }
  return candidates.every(({ process }) => process.incarnationId === owner.process.incarnationId)
    ? owner
    : undefined
}

export function resolveDaemonInventoryOwner<T>(
  inventory: OwnerInventory<T>,
  sessionId: string,
  expectedIncarnationId?: string,
  expectedIncarnationIsAuthoritative = false
): DaemonSessionOwnerResolution<T> {
  const candidates = inventory.candidatesBySessionId.get(sessionId) ?? []
  const owner = selectInventoryOwner(
    candidates,
    inventory.complete,
    expectedIncarnationId,
    expectedIncarnationIsAuthoritative
  )
  if (owner) {
    return { kind: 'owner', provider: owner.provider, incarnationId: owner.process.incarnationId }
  }
  return inventory.complete && candidates.length === 0
    ? { kind: 'absent' }
    : { kind: 'unknown' }
}

export function resolveDaemonInventoryTerminationOwner<T>(
  inventory: OwnerInventory<T>,
  sessionId: string,
  incarnationId: string
) {
  const resolution = resolveDaemonInventoryOwner(
    inventory,
    sessionId,
    incarnationId,
    true
  )
  const candidates = inventory.candidatesBySessionId.get(sessionId) ?? []
  return resolution.kind === 'unknown' &&
    inventory.complete &&
    candidates.length > 0 &&
    candidates.every(
      ({ process }) => process.incarnationId && process.incarnationId !== incarnationId
    )
    ? { kind: 'replaced' as const }
    : resolution
}
