// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/process-scopes/daemon-cgroup-scope.ts

import { statSync } from 'node:fs'
import { join } from 'node:path'

// Resolve the per-UID runtime directory independently of service-hardened environment overrides.
const CANONICAL_USER_RUNTIME_DIR =
  typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null

// A leftover file or directory is not a user bus; check for a socket without connecting.
function hasReachableBus(runtimeDir: string): boolean {
  try {
    return statSync(join(runtimeDir, 'bus')).isSocket()
  } catch {
    return false
  }
}

// Prefer the real per-UID bus: service hardening may redirect XDG_RUNTIME_DIR to private scratch.
function resolveUserRuntimeDir(env: NodeJS.ProcessEnv, canonicalDir: string | null): string | null {
  if (canonicalDir && hasReachableBus(canonicalDir)) {
    return canonicalDir
  }
  if (env.XDG_RUNTIME_DIR && hasReachableBus(env.XDG_RUNTIME_DIR)) {
    return env.XDG_RUNTIME_DIR
  }
  return null
}

export function userManagerEnv(
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = CANONICAL_USER_RUNTIME_DIR
): NodeJS.ProcessEnv {
  const runtimeDir = resolveUserRuntimeDir(env, canonicalRuntimeDir)
  return runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : { ...env }
}
