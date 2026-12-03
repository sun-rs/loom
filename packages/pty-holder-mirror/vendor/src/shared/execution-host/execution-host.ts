// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/execution-host/execution-host.ts

export const LOCAL_EXECUTION_HOST_ID = 'local'

export type ExecutionHostId = typeof LOCAL_EXECUTION_HOST_ID | `ssh:${string}` | `runtime:${string}`

export type ParsedExecutionHost =
  | { kind: 'local'; id: typeof LOCAL_EXECUTION_HOST_ID }
  | { kind: 'ssh'; id: `ssh:${string}`; targetId: string }
  | { kind: 'runtime'; id: `runtime:${string}`; environmentId: string }

/** Trims a stored id; blank is absent, since no write path normalizes it. */
export function normalizeHostPart(value: string | null | undefined): string | null {
  return value?.trim() || null
}

const LOCAL_PARSED_EXECUTION_HOST: ParsedExecutionHost = Object.freeze({
  kind: 'local',
  id: LOCAL_EXECUTION_HOST_ID
})
const PARSED_EXECUTION_HOST_CACHE_LIMIT = 256
const parsedExecutionHostCache = new Map<string, ParsedExecutionHost>()

function parsePrefixedExecutionHost(normalized: string): ParsedExecutionHost | null {
  const isSsh = normalized.startsWith('ssh:')
  if (!isSsh && !normalized.startsWith('runtime:')) {
    return null
  }
  const encoded = normalized.slice(isSsh ? 4 : 8)
  // An unencoded | would rebind composeWorktreeHostIdentity’s first-delimiter alias to another host.
  if (!encoded || encoded.includes('|')) {
    return null
  }
  try {
    const decoded = decodeURIComponent(encoded)
    if (!decoded) {
      return null
    }
    return Object.freeze(
      isSsh
        ? { kind: 'ssh', id: `ssh:${encoded}` as const, targetId: decoded }
        : { kind: 'runtime', id: `runtime:${encoded}` as const, environmentId: decoded }
    )
  } catch {
    return null
  }
}

export function parseExecutionHostId(value: string | null | undefined): ParsedExecutionHost | null {
  if (value === LOCAL_EXECUTION_HOST_ID) {
    return LOCAL_PARSED_EXECUTION_HOST
  }
  if (typeof value !== 'string') {
    return null
  }
  const exactCached = parsedExecutionHostCache.get(value)
  if (exactCached) {
    return exactCached
  }
  const normalized = normalizeHostPart(value)
  if (!normalized) {
    return null
  }
  if (normalized === LOCAL_EXECUTION_HOST_ID) {
    return LOCAL_PARSED_EXECUTION_HOST
  }
  const cached = normalized !== value ? parsedExecutionHostCache.get(normalized) : undefined
  if (cached) {
    return cached
  }
  const parsed = parsePrefixedExecutionHost(normalized)
  if (!parsed) {
    return null
  }
  if (parsedExecutionHostCache.size >= PARSED_EXECUTION_HOST_CACHE_LIMIT) {
    const oldest = parsedExecutionHostCache.keys().next().value
    if (oldest !== undefined) {
      parsedExecutionHostCache.delete(oldest)
    }
  }
  parsedExecutionHostCache.set(normalized, parsed)
  return parsed
}

/** Conflict sentinel uses runtime spelling to prevent local treatment; no environment owns it and it must never be dialed. */
export const UNRESOLVED_OWNER_HOST_ID = 'runtime:unresolved-owner' satisfies ExecutionHostId

/** {@link parseExecutionHostId} for transports: the unresolved-owner sentinel is not a host. */
export function parseRoutableExecutionHostId(
  value: string | null | undefined
): ParsedExecutionHost | null {
  const parsed = parseExecutionHostId(value)
  return parsed?.id === UNRESOLVED_OWNER_HOST_ID ? null : parsed
}
