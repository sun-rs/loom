// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/history/storage/history-paths.ts

export function getHistorySessionDirName(sessionId: string): string {
  // Encode session IDs containing slashes or colons into portable directory names.
  return encodeURIComponent(sessionId)
}
