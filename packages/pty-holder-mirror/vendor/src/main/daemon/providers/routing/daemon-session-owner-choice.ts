// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/routing/daemon-session-owner-choice.ts

export type OwnerCandidate<T> = { provider: T; process: { incarnationId?: string } }

export function chooseSessionOwner<T>(args: {
  candidates: readonly OwnerCandidate<T>[]
  inventoryComplete: boolean
  expectedIncarnationId?: string
  expectedIncarnationIsAuthoritative: boolean
}): OwnerCandidate<T> | undefined {
  const { candidates, expectedIncarnationId } = args
  const exact = expectedIncarnationId
    ? candidates.filter(({ process }) => process.incarnationId === expectedIncarnationId)
    : []
  // Unique spawn incarnations prove an exact owner even when unrelated inventories fail (#30486).
  if (new Set(exact.map(({ provider }) => provider)).size === 1) {
    return exact[0]
  }
  const providers = new Set(candidates.map(({ provider }) => provider))
  return !args.expectedIncarnationIsAuthoritative && args.inventoryComplete && providers.size === 1
    ? candidates[0]
    : undefined
}
