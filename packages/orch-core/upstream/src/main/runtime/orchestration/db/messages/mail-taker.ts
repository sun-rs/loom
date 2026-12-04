// Who took an agent question: the party whose read commit took it, recorded once on the question's own
// row. A later read never moves it, so it names the actual taker even after mailboxes change hands.
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from './question-edges'

export type MailTaker =
  /** A chat, by its /clear lineage root. */
  | { kind: 'session'; sessionId: string }
  /** A terminal agent, by its handle: one terminal can show in two panes. */
  | { kind: 'terminal'; handle: string }
  /** A caller that is neither a chat nor a terminal agent. */
  | { kind: 'shell' }
  /** Read by answering it. */
  | { kind: 'reply' }
  /** Read by Orca itself: answer mail, rejections, the Run scheduler. */
  | { kind: 'orca' }
  /** Never read by its receiver: a person withdrew it, or it was dropped. */
  | { kind: 'dropped'; why: string }

/** A session taker, keyed by the stable identity supplied by the caller. */
export function sessionMailTaker(sessionId: string): MailTaker {
  return { kind: 'session', sessionId }
}

export function mailTakerKey(taker: MailTaker): string {
  switch (taker.kind) {
    case 'session':
      return `session:${taker.sessionId}`
    case 'terminal':
      return `terminal:${taker.handle}`
    case 'dropped':
      return `dropped:${taker.why}`
    case 'shell':
    case 'reply':
    case 'orca':
      return taker.kind
  }
}

/** Stamps the first taker while the mail is still unread, inside the caller's write. */
export function stampQuestionTakes(
  db: OrchestrationDb,
  ids: readonly string[],
  taker: MailTaker
): void {
  if (ids.length === 0) {
    return
  }
  const key = mailTakerKey(taker)
  const changes = db.db.prepare(
    `UPDATE question_threads SET taken_by = ?,
       awaiting = CASE WHEN status = 'pending' AND told IS NULL THEN 1 END
     WHERE taken_by IS NULL AND message_id IN (
       SELECT id FROM messages WHERE id IN (SELECT value FROM json_each(?)) AND read = 0)`
  ).run(key, JSON.stringify(ids)).changes
  if (changes > 0) {
    noteQuestionEdge(db, { kind: 'take', taker: key })
  }
}

export function getQuestionTaker(db: OrchestrationDb, messageId: string): string | null {
  const row = db.db.prepare('SELECT taken_by FROM question_threads WHERE message_id = ?').get(messageId)
  return typeof row?.taken_by === 'string' ? row.taken_by : null
}
