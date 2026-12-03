// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/history/storage/terminal-history-file-reader.ts

import {
  readNodeFileSyncWithinLimit,
  readNodeFileWithinLimit
} from '../../../../shared/file-content/node-bounded-file-reader.ts'

export function readTerminalHistoryBuffer(filePath: string, maxBytes: number): Buffer {
  return readNodeFileSyncWithinLimit(filePath, maxBytes).buffer
}

export function readTerminalHistoryText(filePath: string, maxBytes: number): string {
  return readTerminalHistoryBuffer(filePath, maxBytes).toString('utf8')
}

// Byte bounds protect local checkpoints; structural pre-scans reject legitimate link-dense history.
export function readTerminalHistoryJson<T>(filePath: string, maxBytes: number): T {
  return JSON.parse(readTerminalHistoryText(filePath, maxBytes)) as T
}

// Cold-restore payload reads must yield the main thread while retaining the byte bound.
export async function readTerminalHistoryBufferAsync(
  filePath: string,
  maxBytes: number
): Promise<Buffer> {
  return (await readNodeFileWithinLimit(filePath, maxBytes)).buffer
}

export async function readTerminalHistoryTextAsync(
  filePath: string,
  maxBytes: number
): Promise<string> {
  return (await readTerminalHistoryBufferAsync(filePath, maxBytes)).toString('utf8')
}

export async function readTerminalHistoryJsonAsync<T>(
  filePath: string,
  maxBytes: number
): Promise<T> {
  return JSON.parse(await readTerminalHistoryTextAsync(filePath, maxBytes)) as T
}
