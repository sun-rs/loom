// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/errors/error-message.ts

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
