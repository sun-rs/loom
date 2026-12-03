// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/errors/errno-code.ts

// Node/libuv errno codes (`EACCES`, `E2BIG`); anchored and capped so a code can't carry a path.
export const ERRNO_CODE_PATTERN = /^E[A-Z0-9]{1,15}$/

export function errnoCodeOrUnknown(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return typeof code === 'string' && ERRNO_CODE_PATTERN.test(code) ? code : 'unknown'
}
