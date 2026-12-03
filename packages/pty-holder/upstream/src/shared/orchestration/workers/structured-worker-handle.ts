// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/orchestration/workers/structured-worker-handle.ts

// Do not use term_: renderer-epoch/leaves validation would discard a main-minted terminal leaf on reload.
export const STRUCTURED_WORKER_HANDLE_PREFIX = 'structworker_'

export function isStructuredWorkerHandle(
  handle: string | null | undefined
): handle is `${typeof STRUCTURED_WORKER_HANDLE_PREFIX}${string}` {
  return typeof handle === 'string' && handle.startsWith(STRUCTURED_WORKER_HANDLE_PREFIX)
}
