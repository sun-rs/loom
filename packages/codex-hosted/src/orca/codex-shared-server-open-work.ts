import type { CodexAppServerConnection } from './codex-app-server-connection-types.ts'
import { readRecord } from './codex-item-field-readers.ts'

export const CODEX_SHARED_METADATA_READS = 4
const READ_TIMEOUT_MS = 5_000
type Reads = Pick<CodexAppServerConnection, 'request'>

/** A fresh native thread snapshot is authoritative for subscription reconciliation. */
export async function readCodexSharedThread(reads: Reads, threadId: string): Promise<Record<string, unknown>> {
  const thread = readRecord(
    readRecord(
      await reads.request(
        'thread/read',
        { threadId, includeTurns: false },
        { timeoutMs: READ_TIMEOUT_MS }
      )
    ).thread
  )
  return thread
}
