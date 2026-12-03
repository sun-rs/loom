// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/permissions/agent-permission-env.ts

/** The execution host supplies this; browser caches without a host use exact identity. */
export function agentPermissionHostPlatform(): NodeJS.Platform | undefined {
  return typeof process !== 'undefined' ? process.platform : undefined
}

export function permissionEnvNameMatches(
  left: string,
  right: string,
  platform: NodeJS.Platform | null | undefined
): boolean {
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}
