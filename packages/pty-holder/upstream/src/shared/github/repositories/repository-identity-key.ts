// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/github/repositories/repository-identity-key.ts

import type { Repo } from '../../repository/repo-types'

// Share github.com/GHES detection across cache identity, quota scoping and execution routing.
export function isDefaultGitHubHost(host?: string): boolean {
  return !host?.trim() || host.trim().toLowerCase() === 'github.com'
}

// Include GHES hosts to prevent same-name collisions; omit github.com to preserve legacy keys.
export function githubRepoIdentityKey(repo: {
  owner: string
  repo: string
  host?: string
}): string {
  const slug = `${repo.owner.toLowerCase()}/${repo.repo.toLowerCase()}`
  const host = repo.host?.trim().toLowerCase()
  return host && !isDefaultGitHubHost(host) ? `${host}/${slug}` : slug
}

// Recover host scope for callers retaining only keys: three segments imply a host because owner/repo cannot contain /.
// Undefined means github.com, so unresolved keys must not be passed here.
export function githubHostFromIdentityKey(key: string | null | undefined): string | undefined {
  const segments = key?.split('/') ?? []
  return segments.length === 3 ? segments[0] : undefined
}

/** Fork-parent alias, or null if untrusted. Require resolved origin identity as host fallback for older upstream metadata, or GHES parents could collapse into github.com. */
export function repoUpstreamIdentityKey(
  repo: Pick<Repo, 'upstream'>,
  originIdentityKey: string | null | undefined
): string | null {
  const upstream = repo.upstream
  if (!upstream?.owner || !upstream.repo || !originIdentityKey) {
    return null
  }
  return githubRepoIdentityKey({
    ...upstream,
    host: upstream.host ?? githubHostFromIdentityKey(originIdentityKey)
  })
}
