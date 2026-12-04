import { noteQuestionEdge } from './question-edges'
import type {
  MessageType,
  MessagePriority,
  MessageDeliveryContract,
  MessageRow
} from '../orchestration-records'
import { generateId } from '../generated-id'
import { exposeMessageTimestamps } from '../utc-timestamp'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { OrchestrationError } from '../../orchestration-error'

const WORKER_DONE_MESSAGE_SAVEPOINT = 'worker_done_message_commit'

export type MessageInsert = {
  id?: string
  from: string
  to: string
  subject: string
  body?: string
  type?: MessageType
  priority?: MessagePriority
  threadId?: string
  payload?: string
  senderPaneKey?: string
  runId: string
  answerSenderSnapshot?: string
  /** The message this answers: what settles that ask, whatever thread or mailbox the reply lands in. */
  replyTo?: string
  deliveryContract?: MessageDeliveryContract
  /** The Dispatch whose worker sent this, as the sender's own check found it; names it on every card. */
  senderDispatchId?: string
}


export function insertMessage(this: OrchestrationDb, msg: MessageInsert): MessageRow {
  return this.transaction(() => {
    const type = msg.type ?? 'status'
    const id = msg.id ?? generateId('msg')
    this.requireRun(msg.runId)
    if (msg.replyTo !== undefined && this.getMessageById(msg.replyTo)?.run_id !== msg.runId) {
      throw new OrchestrationError('invalid_reply', 'Reply target must be in the same Run.')
    }
    const fields = {
      run_id: msg.runId,
      delivery_contract: msg.deliveryContract ?? 'current_delivery',
      from_handle: msg.from,
      to_handle: msg.to,
      subject: msg.subject,
      body: msg.body ?? '',
      type,
      priority: msg.priority ?? 'normal',
      thread_id: msg.threadId ?? null,
      payload: msg.payload ?? null,
      sender_pane_key: msg.senderPaneKey ?? null,
      answer_sender_snapshot: msg.answerSenderSnapshot ?? null,
      reply_to: msg.replyTo ?? null,
      sender_dispatch_id: msg.senderDispatchId ?? null
    }
    const existing = this.getMessageById(id)
    if (existing) {
      if (Object.entries(fields).some(([key, value]) => existing[key as keyof typeof fields] !== value)) {
        throw new OrchestrationError('idempotency_conflict', `Message ${id} has a different payload.`)
      }
      return existing
    }
    // Heartbeats only record liveness: they never reach a mailbox or wake it.
    const handled = type === 'heartbeat' ? 1 : 0
    const values = Object.values(fields)
    this.db.prepare(`
      INSERT INTO messages (id, ${Object.keys(fields).join(', ')}, read, delivered_at)
      VALUES (?, ${values.map(() => '?').join(', ')}, ?, CASE WHEN ? = 1 THEN datetime('now') END)
    `).run(id, ...values, handled, handled)
    if (handled === 0) {
      noteQuestionEdge(this, { kind: 'mail', ids: [id] })
    }
    return exposeMessageTimestamps(
      this.db.prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE id = ?`).get(id) as MessageRow
    )
  })
}

export function insertMessages(this: OrchestrationDb, messages: MessageInsert[]): MessageRow[] {
  return this.transaction(() => messages.map((message) => this.insertMessage(message)))
}

export function commitWorkerDoneMessageMutation<T>(this: OrchestrationDb, mutation: () => T): T {
  return runLifecycleWriteTransaction(this.db, WORKER_DONE_MESSAGE_SAVEPOINT, mutation)
}

export type MessageInsertMethods = {
  insertMessage: typeof insertMessage
  insertMessages: typeof insertMessages
  commitWorkerDoneMessageMutation: typeof commitWorkerDoneMessageMutation
}

export function attachMessageInsert(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    insertMessage,
    insertMessages,
    commitWorkerDoneMessageMutation
  })
}
