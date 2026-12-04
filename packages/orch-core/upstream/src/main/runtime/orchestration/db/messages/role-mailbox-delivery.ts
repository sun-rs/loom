import { noteQuestionEdge } from './question-edges'
import {
  finalizeMailboxDelivery,
  markDeliveryAcknowledged,
  requireDeliveryRaw
} from './mailbox-delivery-finalization'
export { finalizeMailboxDelivery } from './mailbox-delivery-finalization'
import type { DeliveryRow, MessageRow, MessageType } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeDeliveryTimestamps } from '../utc-timestamp'
import { requireMailboxConsumer } from './mailbox-consumer'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'
import { DELIVERY_COLUMN_LIST } from '../row-column-lists'
import { mailTakerKey, type MailTaker } from './mail-taker'
import {
  loadMailboxMessagesByIds,
  selectUnfilteredMailboxMessageIds
} from './role-mailbox-filtered-selection'

const OUTSTANDING_IN_MAILBOX = 'run_id = ? AND mailbox_handle = ?'

export function getDeliveryRaw(this: OrchestrationDb, id: string): DeliveryRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
  return this.db.prepare(`SELECT ${DELIVERY_COLUMN_LIST} FROM deliveries WHERE id = ?`).get(id) as
    | DeliveryRow
    | undefined
}

export function getDeliveryMessages(this: OrchestrationDb, delivery: DeliveryRow): MessageRow[] {
  return loadMailboxMessagesByIds(this, JSON.parse(delivery.message_ids) as string[])
}

export type MailboxDeliveryParams = {
  runId: string
  mailboxHandle: string
  consumerGeneration: number
  limit?: number
  wakeTypes?: MessageType[]
}

export type MailboxDeliveryBatch = {
  delivery: DeliveryRow
  messages: MessageRow[]
  replayed: boolean
}

export function getOrCreateMailboxDelivery(
  this: OrchestrationDb,
  params: MailboxDeliveryParams
): MailboxDeliveryBatch | undefined {
  return this.transaction(() => {
    requireMailboxConsumer(this, params)
    return selectMailboxDelivery(this, params)
  })
}

// A consuming read hands over its batch and records the caller's receipt in the same commit.
export function takeMailboxDelivery(
  this: OrchestrationDb,
  params: MailboxDeliveryParams & {
    /** Stable id for retrying a consuming read after a lost response. */
    operationId?: string
    recordTaken?: (batch: MailboxDeliveryBatch) => void
    /** Who this read hands its questions to. */
    taker: MailTaker
  }
): MailboxDeliveryBatch | undefined {
  return this.transaction(() => {
    requireMailboxConsumer(this, params)
    const operationId = params.operationId
    const operationPayload = JSON.stringify([
      batchLimit(params.limit), [...new Set(params.wakeTypes)].sort(), mailTakerKey(params.taker)
    ])
    if (operationId !== undefined) {
      if (!operationId.trim()) {
        throw new OrchestrationError('invalid_operation', 'Take operation id must be nonempty.')
      }
      const existing = this.db.prepare(
        'SELECT id FROM deliveries WHERE run_id = ? AND mailbox_handle = ? AND operation_id = ?'
      ).get(params.runId, params.mailboxHandle, operationId)
      if (typeof existing?.id === 'string') {
        const delivery = requireDeliveryRaw(this, existing.id)
        requireDeliveryGeneration(delivery, params.consumerGeneration)
        if (delivery.operation_payload !== operationPayload) {
          throw new OrchestrationError('idempotency_conflict', `Take ${operationId} has a different payload.`)
        }
        return {
          delivery: exposeDeliveryTimestamps(delivery),
          messages: this.getDeliveryMessages(delivery),
          replayed: true
        }
      }
    }
    const selected = selectMailboxDelivery(this, params, operationId !== undefined)
    if (!selected) {
      return undefined
    }
    // Orca's final check-mail reconciliation filters the original claim under the write lock.
    const messages = selected.messages.flatMap((original) => {
      const current = this.getMessageById(original.id)
      return current &&
        !current.read &&
        current.to_handle === params.mailboxHandle &&
        current.run_id === params.runId
        ? [current]
        : []
    })
    const finalized = this.finalizeMailboxDelivery({ ...params, claim: selected, messages })
    if (!finalized) {
      return undefined
    }
    this.db.prepare('UPDATE deliveries SET operation_id = ?, operation_payload = ? WHERE id = ?')
      .run(operationId ?? null, operationId === undefined ? null : operationPayload, finalized.delivery.id)
    const delivery = requireDeliveryRaw(this, finalized.delivery.id)
    const batch = {
      ...finalized,
      delivery: exposeDeliveryTimestamps(delivery),
      messages: this.getDeliveryMessages(delivery)
    }
    if (params.recordTaken) {
      this.transaction(() => params.recordTaken?.(batch))
    }
    return batch
  })
}

function batchLimit(limit = ORCHESTRATION_DELIVERY_BATCH_LIMIT): number {
  return Math.min(Math.max(Math.floor(limit), 1), ORCHESTRATION_DELIVERY_BATCH_LIMIT)
}

function selectMailboxDelivery(
  db: OrchestrationDb,
  params: MailboxDeliveryParams,
  recordEmpty = false
): MailboxDeliveryBatch | undefined {
  const limit = batchLimit(params.limit)
  // Lazy fencing also covers implicit unbinds and worker consumer changes.
  db.db.prepare(
    `UPDATE deliveries SET status = 'fenced'
     WHERE ${OUTSTANDING_IN_MAILBOX} AND status = 'outstanding' AND consumer_generation <> ?`
  ).run(params.runId, params.mailboxHandle, params.consumerGeneration)
  const outstanding = db.db
    .prepare(`SELECT id FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX}`)
    .get(params.runId, params.mailboxHandle)
  if (typeof outstanding?.id === 'string') {
    const existing = requireDeliveryRaw(db, outstanding.id)
    return {
      delivery: exposeDeliveryTimestamps(existing),
      messages: loadMailboxMessagesByIds(db, JSON.parse(existing.message_ids) as string[], true),
      replayed: true
    }
  }
  const messageIds = selectUnfilteredMailboxMessageIds(db, params, limit)
  if (messageIds.length === 0 && !recordEmpty) {
    return undefined
  }
  const deliveryId = generateId('delivery')
  db.db
    .prepare(
      `INSERT INTO deliveries (
         id, run_id, mailbox_handle, consumer_generation, message_ids
       ) VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      deliveryId,
      params.runId,
      params.mailboxHandle,
      params.consumerGeneration,
      JSON.stringify(messageIds)
    )
  const delivery = requireDeliveryRaw(db, deliveryId)
  const messages = db.getDeliveryMessages(delivery)
  return {
    delivery: exposeDeliveryTimestamps(delivery),
    messages,
    replayed: false
  }
}

export function acknowledgeMailboxDelivery(
  this: OrchestrationDb,
  params: {
    runId: string
    mailboxHandle: string
    consumerGeneration: number
    deliveryId: string
    /** Who this acknowledgement hands its questions to. */
    taker: MailTaker
  }
): { delivery: DeliveryRow; duplicate: boolean } {
  return this.transaction(() => {
    requireMailboxConsumer(this, params)
    const delivery = this.getDeliveryRaw(params.deliveryId)
    if (
      !delivery ||
      delivery.run_id !== params.runId ||
      delivery.mailbox_handle !== params.mailboxHandle
    ) {
      throw staleDelivery(this, params.deliveryId)
    }
    requireDeliveryGeneration(delivery, params.consumerGeneration)
    if (delivery.status === 'acknowledged') {
      return { delivery: exposeDeliveryTimestamps(delivery), duplicate: true }
    }
    const acknowledged = markDeliveryAcknowledged(this, delivery, params.taker)
    return { delivery: exposeDeliveryTimestamps(acknowledged), duplicate: false }
  })
}

function requireDeliveryGeneration(delivery: DeliveryRow, generation: number): void {
  if (delivery.consumer_generation !== generation || delivery.status === 'fenced') {
    throw new OrchestrationError(
      'consumer_fenced',
      'This mailbox Delivery belongs to a fenced consumer generation.'
    )
  }
}

export function staleDelivery(db: OrchestrationDb, deliveryId: string): OrchestrationError {
  return new OrchestrationError(
    'stale_delivery',
    !db.getDeliveryRaw(deliveryId) && db.getMessageById(deliveryId)
      ? `${deliveryId} is a message id, not a delivery id. Acknowledge the batch with the deliveryId field from the check response; process the entire batch before acknowledging.`
      : `Delivery ${deliveryId} does not belong to this mailbox. --ack requires a delivery_* ID returned by orchestration check; process the entire batch before acknowledging.`
  )
}

export function hasOutstandingMailboxDelivery(
  this: OrchestrationDb,
  runId: string,
  mailboxHandle: string
): boolean {
  return Boolean(
    this.db
      .prepare(`SELECT 1 FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX} LIMIT 1`)
      .get(runId, mailboxHandle)
  )
}

export function getOutstandingMailboxDelivery(
  this: OrchestrationDb,
  runId: string,
  mailboxHandle: string
): { id: string; messageIds: string[] } | undefined {
  const row = this.db
    .prepare(
      `SELECT id, message_ids FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX} LIMIT 1`
    )
    .get(runId, mailboxHandle)
  if (typeof row?.id !== 'string' || typeof row.message_ids !== 'string') {
    return undefined
  }
  const messageIds: unknown = JSON.parse(row.message_ids)
  return Array.isArray(messageIds) && messageIds.every((id): id is string => typeof id === 'string')
    ? { id: row.id, messageIds }
    : undefined
}

export function fenceUnacknowledgedMailboxDeliveries(
  this: OrchestrationDb,
  runId: string,
  mailboxHandle: string
): void {
  this.db
    .prepare(
      `UPDATE deliveries SET status = 'fenced' WHERE ${OUTSTANDING_IN_MAILBOX} AND status = 'outstanding'`
    )
    .run(runId, mailboxHandle)
  // Who reads this mailbox changed: a question its mail held for the old reader is decided again.
  noteQuestionEdge(this, { kind: 'mailbox', mailbox: mailboxHandle })
}

export type RoleMailboxDeliveryMethods = {
  finalizeMailboxDelivery: typeof finalizeMailboxDelivery
  getDeliveryRaw: typeof getDeliveryRaw
  getDeliveryMessages: typeof getDeliveryMessages
  getOrCreateMailboxDelivery: typeof getOrCreateMailboxDelivery
  acknowledgeMailboxDelivery: typeof acknowledgeMailboxDelivery
  takeMailboxDelivery: typeof takeMailboxDelivery
  hasOutstandingMailboxDelivery: typeof hasOutstandingMailboxDelivery
  getOutstandingMailboxDelivery: typeof getOutstandingMailboxDelivery
  fenceUnacknowledgedMailboxDeliveries: typeof fenceUnacknowledgedMailboxDeliveries
}

export function attachRoleMailboxDelivery(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    finalizeMailboxDelivery,
    getDeliveryRaw,
    getDeliveryMessages,
    getOrCreateMailboxDelivery,
    acknowledgeMailboxDelivery,
    takeMailboxDelivery,
    hasOutstandingMailboxDelivery,
    getOutstandingMailboxDelivery,
    fenceUnacknowledgedMailboxDeliveries
  })
}
