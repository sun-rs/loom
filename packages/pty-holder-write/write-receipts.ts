import { closeSync, openSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'

import { DRAFT_CLEARED, retryReceiptId, type ActionReceipts, type WriteReceipt, type WriteStage } from '@loom/pty-holder-protocol/write-receipts'

export type { ActionReceipts, WriteReceipt, WriteStage } from '@loom/pty-holder-protocol/write-receipts'

type ReceiptRow = {
  fingerprint: string
  requested: number
  outcome: WriteReceipt['outcome'] | null
  written: number | null
  reason: string | null
}

export function unknownReceipt(reason: string, requested: number | null = null): WriteReceipt {
  return { outcome: 'unknown', requested, written: null, reason }
}

export function readActionReceipts(read: () => ActionReceipts): ActionReceipts {
  try {
    return read()
  } catch {
    return {
      paste: unknownReceipt('receipt_store_unavailable'),
      submit: unknownReceipt('receipt_store_unavailable')
    }
  }
}

function readReceipt(row: Omit<ReceiptRow, 'fingerprint'> | undefined): WriteReceipt {
  if (!row) return unknownReceipt('receipt_missing')
  if (row.outcome === null) return unknownReceipt('write_completion_unrecorded', row.requested)
  return {
    outcome: row.outcome,
    requested: row.requested,
    written: row.written,
    ...(row.reason === null ? {} : { reason: row.reason })
  } as WriteReceipt
}

type StagedRow = Omit<ReceiptRow, 'fingerprint'> & { stage: WriteStage }

type Claim = { kind: 'new' } | { kind: 'existing'; receipt: WriteReceipt }

/** The session owner opens this file in its private state directory and keeps it across reconnects. */
export class ReceiptLedger {
  private readonly db: DatabaseSync
  private readonly read: StatementSync
  private readonly readAction: StatementSync
  private readonly insert: StatementSync
  private readonly finish: StatementSync

  constructor(path: string) {
    if (!isAbsolute(path)) throw new Error('receipt_path_must_be_absolute')
    closeSync(openSync(path, 'a', 0o600))
    this.db = new DatabaseSync(path)
    try {
      this.db.exec(`
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = EXTRA;
        CREATE TABLE IF NOT EXISTS write_receipt (
          session_id TEXT NOT NULL,
          action_id TEXT NOT NULL,
          stage TEXT NOT NULL CHECK(stage IN ('paste', 'submit')),
          fingerprint TEXT NOT NULL,
          requested INTEGER NOT NULL CHECK(requested >= 0),
          outcome TEXT CHECK(outcome IN ('zero', 'full', 'partial', 'unknown')),
          written INTEGER,
          reason TEXT,
          PRIMARY KEY (session_id, action_id, stage),
          CHECK (CASE outcome
            WHEN 'full' THEN written IS requested AND written > 0 AND reason IS NULL
            WHEN 'zero' THEN written IS 0 AND reason IS NOT NULL
            WHEN 'partial' THEN written IS NOT NULL AND written > 0 AND written < requested
              AND reason IS 'partial_write'
            WHEN 'unknown' THEN written IS NULL AND reason IS NOT NULL
            ELSE written IS NULL AND reason IS NULL
          END)
        ) STRICT;
      `)
      this.read = this.db.prepare(`
        SELECT fingerprint, requested, outcome, written, reason
        FROM write_receipt WHERE session_id = ? AND action_id = ? AND stage = ?
      `)
      this.readAction = this.db.prepare(`
        SELECT stage, requested, outcome, written, reason
        FROM write_receipt WHERE session_id = ? AND action_id = ?
      `)
      this.insert = this.db.prepare(`
        INSERT INTO write_receipt
          (session_id, action_id, stage, fingerprint, requested, outcome, written, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, action_id, stage) DO NOTHING
      `)
      this.finish = this.db.prepare(`
        UPDATE write_receipt SET outcome = ?, written = ?, reason = ?
        WHERE session_id = ? AND action_id = ? AND stage = ? AND outcome IS NULL
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  claim(sessionId: string, actionId: string, stage: WriteStage, fingerprint: string, requested: number): Claim {
    // SQLite commits the intent before this returns. A concurrent opener can only read it.
    const inserted = this.insert.run(sessionId, actionId, stage, fingerprint, requested, null, null, null)
    if (inserted.changes === 1) return { kind: 'new' }
    const row = this.row(sessionId, actionId, stage)
    return {
      kind: 'existing',
      receipt: row?.fingerprint === fingerprint
        ? readReceipt(row)
        : unknownReceipt('action_id_conflict', requested)
    }
  }

  recordSkip(sessionId: string, actionId: string, stage: WriteStage, reason: string): WriteReceipt {
    const requested = stage === 'paste' ? 0 : 1
    this.insert.run(sessionId, actionId, stage, 'skipped', requested, 'zero', 0, reason)
    return readReceipt(this.row(sessionId, actionId, stage))
  }

  complete(sessionId: string, actionId: string, stage: WriteStage, receipt: WriteReceipt): void {
    const result = this.finish.run(
      receipt.outcome, receipt.written, 'reason' in receipt ? receipt.reason : null,
      sessionId, actionId, stage
    )
    if (result.changes !== 1) throw new Error('receipt_intent_missing_or_closed')
  }

  lookup(sessionId: string, actionId: string): ActionReceipts {
    let rows = this.readAction.all(sessionId, actionId) as StagedRow[]
    if (rows.some((row) => row.stage === 'submit' && row.outcome === 'zero' && row.reason === DRAFT_CLEARED)) {
      const retry = this.readAction.all(sessionId, retryReceiptId(actionId)) as StagedRow[]
      if (retry.length) rows = retry
    }
    return {
      paste: readReceipt(rows.find((row) => row.stage === 'paste')),
      submit: readReceipt(rows.find((row) => row.stage === 'submit'))
    }
  }

  close(): void {
    this.db.close()
  }

  private row(sessionId: string, actionId: string, stage: WriteStage): ReceiptRow | undefined {
    return this.read.get(sessionId, actionId, stage) as ReceiptRow | undefined
  }
}
