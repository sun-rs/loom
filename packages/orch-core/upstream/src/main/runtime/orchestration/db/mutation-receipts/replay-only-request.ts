import { OrchestrationError } from '../../orchestration-error'

/** Refuse before any effect: the original may already have taken effect, so it must not run again. */
export function retryNotReplayable(
  requestId: string | undefined,
  reason: 'receipt_absent' | 'route_keeps_no_receipt'
): OrchestrationError {
  const subject = requestId ? `Mutation request ${requestId}` : 'This retry'
  return new OrchestrationError(
    'retry_not_replayable',
    reason === 'receipt_absent'
      ? `${subject} has no receipt to replay; it may already have taken effect, so it was not run again.`
      : `${subject} cannot be replayed on this route; it may already have taken effect, so it was not run again.`,
    { ...(requestId ? { requestId } : {}), reason, effectsApplied: false }
  )
}
