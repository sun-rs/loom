import { getMailDispatch } from '../../mailbox/routing/local-dispatch-mail'
import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
// Validate inside the delivery transaction, so another connection cannot replace the consumer mid-check.
export function requireMailboxConsumer(
  db: OrchestrationDb,
  params: {
    runId: string
    mailboxHandle: string
    consumerGeneration: number
  }
): void {
  if (params.mailboxHandle === `run:${params.runId}`) {
    db.requireCurrentConsumer(params.runId, params.consumerGeneration)
    return
  }
  const dispatchId = params.mailboxHandle.startsWith('dispatch:')
    ? params.mailboxHandle.slice('dispatch:'.length)
    : ''
  const consumer = getMailDispatch(db, dispatchId)
  if (
    (consumer?.status !== 'pending' && consumer?.status !== 'dispatched') ||
    consumer?.run_id !== params.runId ||
    consumer.consumer_generation !== params.consumerGeneration
  ) {
    throw new OrchestrationError('consumer_fenced', 'This mailbox consumer has been replaced.')
  }
}
