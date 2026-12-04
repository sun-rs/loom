import type { RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'

export function requireCurrentConsumer(
  this: OrchestrationDb,
  runId: string,
  consumerGeneration: number
): RunRow {
  const run = this.getRunRaw(runId)
  if (!run || run.consumer_generation !== consumerGeneration) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Another session now coordinates Run ${runId}; stop reading this mailbox.`
    )
  }
  return run
}

export type RunDeliveryMethods = {
  requireCurrentConsumer: typeof requireCurrentConsumer
}

export function attachRunDelivery(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { requireCurrentConsumer })
}
