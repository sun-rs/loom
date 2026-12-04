import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeMessageListTimestamps } from '../utc-timestamp'
import { NO_STRUCTURED_MAIL_RESERVATION } from './undelivered-inbox-query'

export function loadMailboxMessagesByIds(
  db: OrchestrationDb,
  ids: readonly string[],
  unreservedOnly = false
): MessageRow[] {
  if (ids.length === 0) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over messages returns the MessageRow schema shape.
  const rows = db.db
    .prepare(`SELECT * FROM messages WHERE id IN (${ids.map(() => '?').join(',')})
      ${unreservedOnly ? `AND read = 0 AND ${NO_STRUCTURED_MAIL_RESERVATION}` : ''}`)
    .all(...ids) as MessageRow[]
  const byId = new Map(rows.map((row) => [row.id, row]))
  return exposeMessageListTimestamps(
    ids.map((id) => byId.get(id)).filter((row): row is MessageRow => row !== undefined)
  )
}

export function selectUnfilteredMailboxMessageIds(
  db: OrchestrationDb,
  params: { runId: string; mailboxHandle: string; wakeTypes?: MessageType[] },
  limit: number
): string[] {
  const eligible = `run_id = ? AND to_handle = ? AND read = 0
    AND delivery_contract = 'current_delivery' AND ${NO_STRUCTURED_MAIL_RESERVATION}`
  if (params.wakeTypes?.length) {
    const placeholders = params.wakeTypes.map(() => '?').join(',')
    const matching = db.db
      .prepare(
        `SELECT 1 FROM messages WHERE ${eligible} AND type IN (${placeholders}) LIMIT 1`
      )
      .get(params.runId, params.mailboxHandle, ...params.wakeTypes)
    if (!matching) {
      return []
    }
  }
  return db.db
    .prepare(
      `SELECT id FROM messages WHERE ${eligible} ORDER BY sequence ASC LIMIT ?`
    )
    .all(params.runId, params.mailboxHandle, limit)
    .flatMap((row) => (typeof row?.id === 'string' ? [row.id] : []))
}
