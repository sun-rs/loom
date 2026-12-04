import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { stampQuestionTakes, type MailTaker } from './mail-taker'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { noteQuestionEdge } from './question-edges'
import type { SqliteRow } from '../../../../sqlite/sqlite-statement'

/** One orchestration message handed to a chat session: the agent-session operation id its send used. */
export type StructuredMailSendRow = {
  mailbox_handle: string
  message_id: string
  session_id: string
  operation_id: string
  minted_at_ms: number
  binding?: string
}

const SEND_COLUMNS = 'mailbox_handle, message_id, session_id, operation_id, minted_at_ms, binding'

/** A saved send, read column by column: a row whose values don't fit is not one this build wrote. */
function readStructuredMailSendRow(row: SqliteRow): StructuredMailSendRow | undefined {
  const { mailbox_handle, message_id, session_id, operation_id, minted_at_ms, binding } = row
  return typeof mailbox_handle === 'string' &&
    typeof message_id === 'string' &&
    typeof session_id === 'string' &&
    typeof operation_id === 'string' &&
    typeof minted_at_ms === 'number'
    ? { mailbox_handle, message_id, session_id, operation_id, minted_at_ms,
        ...(typeof binding === 'string' && { binding }) }
    : undefined
}

export function getStructuredMailSends(
  this: OrchestrationDb,
  mailboxHandle: string
): StructuredMailSendRow[] {
  return this.db
    .prepare(
      `SELECT ${SEND_COLUMNS} FROM structured_mail_sends WHERE mailbox_handle = ? ORDER BY minted_at_ms`
    )
    .all(mailboxHandle)
    .flatMap((row) => readStructuredMailSendRow(row) ?? [])
}

export function getStructuredMailSend(
  this: OrchestrationDb,
  mailboxHandle: string,
  messageId: string
): StructuredMailSendRow | undefined {
  const row = this.db
    .prepare(
      `SELECT ${SEND_COLUMNS} FROM structured_mail_sends WHERE mailbox_handle = ? AND message_id = ?`
    )
    .get(mailboxHandle, messageId)
  return row && readStructuredMailSendRow(row)
}

export function getStructuredMailSendsForMessages(
  this: OrchestrationDb,
  messageIds: readonly string[]
): StructuredMailSendRow[] {
  const result: StructuredMailSendRow[] = []
  for (let offset = 0; offset < messageIds.length; offset += 256) {
    const page = messageIds.slice(offset, offset + 256)
    result.push(
      ...this.db
        .prepare(
          `SELECT ${SEND_COLUMNS} FROM structured_mail_sends
           WHERE message_id IN (${page.map(() => '?').join(',')})
           ORDER BY message_id,mailbox_handle,session_id,operation_id`
        )
        .all(...page)
        .flatMap((row) => readStructuredMailSendRow(row) ?? [])
    )
  }
  return result
}

/** Whether a chat still holds any of this mailbox's mail: one row, never all of them. */
export function hasStructuredMailSend(this: OrchestrationDb, mailboxHandle: string): boolean {
  return (
    this.db
      .prepare('SELECT 1 AS held FROM structured_mail_sends WHERE mailbox_handle = ? LIMIT 1')
      .get(mailboxHandle) !== undefined
  )
}

/** Whether the lane still holds an attempt under this id, by the session index. */
export function holdsStructuredMailSendOperation(
  this: OrchestrationDb,
  sessionId: string,
  operationId: string
): boolean {
  return (
    this.db
      .prepare(
        'SELECT 1 AS held FROM structured_mail_sends WHERE session_id = ? AND operation_id = ? LIMIT 1'
      )
      .get(sessionId, operationId) !== undefined
  )
}

/** The mailboxes whose mail one session holds, by the session index: what its release can touch. */
export function getStructuredMailSendMailboxesForSession(
  this: OrchestrationDb,
  sessionId: string
): string[] {
  return this.db
    .prepare('SELECT DISTINCT mailbox_handle FROM structured_mail_sends WHERE session_id = ?')
    .all(sessionId)
    .flatMap(({ mailbox_handle }) => (typeof mailbox_handle === 'string' ? [mailbox_handle] : []))
}

export function getStructuredMailSendMailboxes(this: OrchestrationDb): string[] {
  return this.db
    .prepare('SELECT DISTINCT mailbox_handle FROM structured_mail_sends')
    .all()
    .flatMap(({ mailbox_handle }) => (typeof mailbox_handle === 'string' ? [mailbox_handle] : []))
}

/** Reserve a send before the host call. Admission may stamp delivery separately.
 *  `replacing` swaps the current attempt only, so two passes cannot both retry it. */
export function reserveStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow,
  replacing?: string,
  stampDelivered = false
): boolean {
  return runLifecycleWriteTransaction(this.db, 'reserve_structured_mail_send', () => {
    const existing = this.getStructuredMailSend(row.mailbox_handle, row.message_id)
    if (existing?.operation_id === row.operation_id) {
      if (existing.session_id !== row.session_id || existing.binding !== row.binding) {
        throw new OrchestrationError('idempotency_conflict', 'Send operation changed its session.')
      }
      return false
    }
    if (!this.areUnreadMessages(row.mailbox_handle, [row.message_id])) {
      return false
    }
    const reserved =
      replacing === undefined
        ? this.db
            .prepare(
              `INSERT INTO structured_mail_sends
                 (mailbox_handle, message_id, session_id, operation_id, minted_at_ms, binding)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(mailbox_handle, message_id) DO NOTHING`
            )
            .run(
              row.mailbox_handle,
              row.message_id,
              row.session_id,
              row.operation_id,
              row.minted_at_ms,
              row.binding ?? null
            ).changes === 1
        : this.db
            .prepare(
              `UPDATE structured_mail_sends
                  SET session_id = ?, operation_id = ?, minted_at_ms = ?, binding = ?
                WHERE mailbox_handle = ? AND message_id = ? AND operation_id = ?`
            )
            .run(
              row.session_id,
              row.operation_id,
              row.minted_at_ms,
              row.binding ?? null,
              row.mailbox_handle,
              row.message_id,
              replacing
            ).changes === 1
    if (reserved && stampDelivered) {
      this.markAsDelivered([row.message_id], row.mailbox_handle)
    }
    return reserved
  })
}

function deleteCurrentAttempt(db: OrchestrationDb, row: StructuredMailSendRow): boolean {
  const deleted =
    db.db
      .prepare(
        `DELETE FROM structured_mail_sends
          WHERE mailbox_handle = ? AND message_id = ? AND operation_id = ? AND session_id = ?`
      )
      .run(row.mailbox_handle, row.message_id, row.operation_id, row.session_id).changes === 1
  if (deleted) {
    noteQuestionEdge(db, { kind: 'mail', ids: [row.message_id] })
  }
  return deleted
}

/** Nothing reached the chat under this attempt: drop it and its reservation, so mail still unread is
 *  selected again by whoever owns the mailbox then. A newer attempt is left alone. */
export function releaseStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow
): boolean {
  return runLifecycleWriteTransaction(this.db, 'release_structured_mail_send', () => {
    const released = deleteCurrentAttempt(this, row)
    if (released) {
      this.markAsUndelivered([row.message_id])
    }
    return released
  })
}

/** The send ended: release its reservation and stamp delivery in the same transaction.
 *  Omit the ending when transport evidence or a stale consumer has already settled mailbox state.
 *  `read` means the recipient also consumed the message.
 *  `taker`: who the attempt handed a question to, read or not; null when it goes to another owner. */
export function retireStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow,
  ending?: { read: true; taker: MailTaker } | { read: false; taker: MailTaker | null }
): boolean {
  return runLifecycleWriteTransaction(this.db, 'retire_structured_mail_send', () => {
    const retired = deleteCurrentAttempt(this, row)
    if (!retired || !ending) return retired
    if (ending.read) {
      this.markAsReadAndDelivered([row.message_id], ending.taker)
    } else {
      if (ending.taker) {
        stampQuestionTakes(this, [row.message_id], ending.taker)
      }
      this.db
        .prepare(
          `UPDATE messages SET delivered_at = COALESCE(delivered_at, datetime('now'))
            WHERE id = ? AND to_handle = ?`
        )
        .run(row.message_id, row.mailbox_handle)
    }
    return retired
  })
}

export type StructuredMailSendStoreMethods = {
  getStructuredMailSendsForMessages: typeof getStructuredMailSendsForMessages
  getStructuredMailSends: typeof getStructuredMailSends
  getStructuredMailSend: typeof getStructuredMailSend
  getStructuredMailSendMailboxes: typeof getStructuredMailSendMailboxes
  hasStructuredMailSend: typeof hasStructuredMailSend
  holdsStructuredMailSendOperation: typeof holdsStructuredMailSendOperation
  getStructuredMailSendMailboxesForSession: typeof getStructuredMailSendMailboxesForSession
  reserveStructuredMailSend: typeof reserveStructuredMailSend
  releaseStructuredMailSend: typeof releaseStructuredMailSend
  retireStructuredMailSend: typeof retireStructuredMailSend
}

export function attachStructuredMailSendStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getStructuredMailSendsForMessages,
    getStructuredMailSends,
    getStructuredMailSend,
    getStructuredMailSendMailboxes,
    hasStructuredMailSend,
    holdsStructuredMailSendOperation,
    getStructuredMailSendMailboxesForSession,
    reserveStructuredMailSend,
    releaseStructuredMailSend,
    retireStructuredMailSend
  })
}
