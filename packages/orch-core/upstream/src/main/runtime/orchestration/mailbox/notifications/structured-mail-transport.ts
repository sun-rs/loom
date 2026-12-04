import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import { listenForQuestionEdges } from '../../db/messages/question-edges'
import { sessionMailTaker } from '../../db/messages/mail-taker'
import { runOwnsCoordinatorAddress } from '../../db/runs/run-coordinator-orca-session'
import type { OrchEventInput } from '../../db/orchestration-events'

export type MailBaseline = { openId: string; cursor: number; durable: boolean }
export type MailAttempt = { inputId: string; prompt: string; baseline: MailBaseline }
export type MailReceipt = { at: number; inputId: string; openId: string; cursor?: number; seq?: number }
type Absent = { kind: 'absent'; reason: string; retryable: boolean }
export type MailWrite = { kind: 'accepted' | 'unknown'; reason?: string } | { kind: 'unknown'; reason: string; stalled: true } | Absent
export type MailEvidence = {
  accepted?: MailReceipt; observed?: MailReceipt; started?: MailReceipt
  completion?: MailReceipt & { outcome: { kind: string }; finalAnswer?: string }
  refusal?: Absent & { drop?: MailReceipt }; gap: boolean; replaced: boolean
  stalled?: string
}

export interface StructuredMailTransport {
  sessionId: string
  baseline(): MailBaseline
  available(): boolean
  send(attempt: MailAttempt): Promise<MailWrite>
  inspect(attempt: MailAttempt): MailEvidence
  watch(wake: () => void, signal: AbortSignal): Promise<void>
}

function address(handle: string) {
  let tuple: unknown
  try { tuple = JSON.parse(handle) } catch { return }
  if (Array.isArray(tuple) && tuple.length === 2 && tuple.every(part => typeof part === 'string')) {
    const [runtime, nativeId] = tuple as [string, string]
    return { runtime, nativeId }
  }
}

function owner(db: OrchestrationDb, handle: string, sessionId: string, openId: string) {
  if (handle.startsWith('run:')) {
    const run = db.getRun(handle.slice(4))
    if (run && runOwnsCoordinatorAddress(run, sessionId)) return run
  }
  if (handle.startsWith('dispatch:')) {
    const dispatch = db.getDispatchContextById(handle.slice(9))
    if (dispatch?.assignee_handle === sessionId && dispatch.process_incarnation === openId &&
        (dispatch.status === 'pending' || dispatch.status === 'dispatched')) return dispatch
  }
}

type Frozen = { baseline: MailBaseline; prompt: string; generation: number }
type EventType = 'mail.accepted' | 'mail.received' | 'turn.started' | 'turn.completed' | 'mail.stalled'

function reconcile(db: OrchestrationDb, row: StructuredMailSendRow, frozen: Frozen,
  evidence: MailEvidence, write: MailWrite | undefined, confirmMs: number) {
  return db.transaction(() => {
    const { mailbox_handle: mailbox, message_id: id, operation_id: inputId, session_id: sessionId } = row
    if (db.getStructuredMailSend(mailbox, id)?.operation_id !== inputId) return
    const message = db.getMessageById(id)!
    const current = owner(db, mailbox, sessionId, frozen.baseline.openId)?.consumer_generation === frozen.generation
    const eventId = (type: EventType) => JSON.stringify([type, id, inputId])
    const seen = (type: EventType) =>
      db.db.prepare('SELECT 1 FROM orch_events WHERE event_id = ?').get(eventId(type)) !== undefined
    const dispatchId = mailbox.startsWith('dispatch:') ? mailbox.slice(9) : message.sender_dispatch_id ?? undefined
    const taskId = dispatchId ? db.getDispatchContextById(dispatchId)?.task_id : undefined
    const to = address(sessionId), from = address(message.from_handle)
    const emit = (type: EventType, proof: MailReceipt & { reason?: string; outcome?: { kind: string } }) => {
      if (seen(type)) return false
      const event: OrchEventInput & { evidence: MailReceipt } = {
        eventId: eventId(type), type, objectId: id, at: proof.at, runId: message.run_id,
        dispatchId, taskId, generation: frozen.generation, openId: frozen.baseline.openId, cursor: proof.cursor,
        attemptId: inputId, to, from, status: type === 'mail.stalled' ? 'stalled' : proof.outcome?.kind, reason: proof.reason,
        evidence: proof
      }
      db.events.append(event)
      return true
    }
    const proof = { inputId, openId: frozen.baseline.openId, at: Date.now() }
    const accepted = evidence.accepted ?? (write?.kind === 'accepted' ? proof : undefined)
    if (accepted && emit('mail.accepted', accepted) && current) db.markAsDelivered([id], mailbox)
    if (evidence.observed && emit('mail.received', evidence.observed) && current) {
      db.markAsReadAndDelivered([id], sessionMailTaker(sessionId))
    }
    if (evidence.started) emit('turn.started', evidence.started)
    if (evidence.completion) {
      emit('turn.completed', evidence.completion)
      if (db.getMessageById(id)?.read) db.retireStructuredMailSend(row)
      return
    }
    const drop = evidence.refusal?.drop
    const refusal = drop || write?.kind !== 'absent' ? evidence.refusal : write
    if (refusal && !evidence.gap && (drop ? drop.inputId === inputId : !seen('mail.accepted')) &&
        !seen('mail.received') && !seen('turn.started') && !seen('turn.completed')) {
      if (drop) emit('mail.stalled', { ...drop, reason: refusal.reason })
      if (drop || refusal.retryable) {
        db.releaseStructuredMailSend(row)
        return 'retry'
      }
      emit('mail.stalled', { ...proof, reason: refusal.reason })
      db.retireStructuredMailSend(row, current ? { read: false, taker: null } : undefined)
      return 'refused'
    }
    if (seen('mail.stalled')) return
    const started = seen('turn.started')
    const reason = refusal?.reason ?? evidence.stalled ?? (write?.kind === 'unknown' ? write.reason ?? 'write_unconfirmed' : undefined) ??
      (evidence.gap ? 'history_gap' : evidence.replaced ? 'incarnation_replaced' : !current ? 'consumer_changed' :
        !started && proof.at >= row.minted_at_ms + confirmMs ? 'confirmation_timeout' : undefined)
    if (reason) emit('mail.stalled', { ...proof, reason })
    else if (!started) return row.minted_at_ms + confirmMs
  })
}

function envelope(message: MessageRow, mailbox: string): string {
  const header = JSON.stringify({ messageId: message.id, from: message.from_handle, subject: message.subject,
    dispatchId: mailbox.startsWith('dispatch:') ? mailbox.slice(9) : message.sender_dispatch_id,
    replyTo: message.reply_to })
  return `[Orca mail ${header}]\n${message.body}`
}

export function connectStructuredMail(db: OrchestrationDb, transport: StructuredMailTransport,
  { confirmMs = 30_000, retryMs = 500, onError = (error: unknown) => process.emitWarning(String(error)),
    format = (prompt: string, _inputId: string, _message: MessageRow) => prompt,
    onRefused }: { confirmMs?: number; retryMs?: number; onError?: (error: unknown) => void;
      format?: (prompt: string, inputId: string, message: MessageRow) => string; onRefused?: (inputId: string) => void } = {}) {
  const { sessionId } = transport
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  let retryAt = 0
  let scheduled = false
  const inspect = (row: StructuredMailSendRow, frozen: Frozen, write?: MailWrite) => {
    const result = reconcile(db, row, frozen, transport.inspect({ inputId: row.operation_id, ...frozen }), write, confirmMs)
    if (result === 'retry' || result === 'refused') onRefused?.(row.operation_id)
    return result
  }
  function pump() {
    clearTimeout(timer)
    const baseline = transport.baseline()
    let next = Infinity
    const holds = db.db.prepare('SELECT * FROM structured_mail_sends WHERE session_id = ? AND binding IS NOT NULL')
      .all(sessionId) as StructuredMailSendRow[]
    for (const row of holds) {
      const result = inspect(row, JSON.parse(row.binding!) as Frozen)
      if (result === 'retry') retryAt = Date.now() + retryMs
      if (typeof result === 'number') next = Math.min(next, result)
    }
    if (retryAt > Date.now()) next = Math.min(next, retryAt)
    else if (!pending && transport.available()) {
      const reserved = db.transaction(() => {
        // Released retries have no hold. A stalled hold parks admission for this recipient until reconciliation.
        if (db.db.prepare(`SELECT 1 FROM structured_mail_sends AS send
          JOIN orch_events AS stalled ON stalled.event_id = json_array('mail.stalled', send.message_id, send.operation_id)
          WHERE send.session_id = ? AND send.binding IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM orch_events WHERE event_id = json_array('turn.completed', send.message_id, send.operation_id)
          ) LIMIT 1`).get(sessionId)) return
        for (const mailbox of db.getUndeliveredUnreadMailboxHandles()) {
          const recipient = owner(db, mailbox, sessionId, baseline.openId)
          if (!recipient) continue
          const runId = 'run_id' in recipient ? recipient.run_id : recipient.id
          const excludeIds = db.getOutstandingMailboxDelivery(runId, mailbox)?.messageIds
          const message = db.getUndeliveredUnreadMessages(mailbox, undefined, { limit: 1, excludeIds })[0]
          if (!message || message.run_id !== runId) continue
          const now = Date.now()
          const operationId = randomUUID()
          const frozen: Frozen = { baseline, prompt: format(envelope(message, mailbox), operationId, message), generation: recipient.consumer_generation }
          const row = { mailbox_handle: mailbox, message_id: message.id, session_id: sessionId,
            operation_id: operationId, minted_at_ms: now, binding: JSON.stringify(frozen) }
          if (db.reserveStructuredMailSend(row)) return { row, frozen }
        }
      })
      if (reserved) {
        const { row, frozen } = reserved
        next = Math.min(next, row.minted_at_ms + confirmMs)
        pending = Promise.try(() => transport.send({ inputId: row.operation_id, ...frozen }))
          .catch((): MailWrite => ({ kind: 'unknown' }))
          .then(write => { if (inspect(row, frozen, write) === 'retry') retryAt = Date.now() + retryMs })
          .catch(onError).finally(() => { pending = undefined; wake() })
      }
    }
    if (Number.isFinite(next)) timer = setTimeout(wake, Math.max(0, next - Date.now())).unref()
  }
  function wake() {
    if (scheduled || stop.signal.aborted) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (!stop.signal.aborted) try { pump() } catch (error) { onError(error) }
    })
  }
  const unlisten = listenForQuestionEdges(db, wake)
  const unsubscribe = db.events.subscribe(wake)
  const watcher = transport.watch(wake, stop.signal).catch(onError)
  wake()
  return () => { stop.abort(); unlisten(); unsubscribe(); clearTimeout(timer); return Promise.all([pending, watcher]) }
}
