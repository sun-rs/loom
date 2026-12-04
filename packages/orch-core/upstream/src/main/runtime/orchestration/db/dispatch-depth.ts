import { OrchestrationError } from '../orchestration-error'
import { dispatchSessionAddress } from './dispatch-context/dispatch-session-port'
import type { OrchestrationDb } from './orchestration-db'
import type { DispatchContextRow } from './orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from './runs/run-coordinator-orca-session'

/** System is for the trusted host. Session callers must present current roster authority. */
export type DispatchCreator = { kind: 'system' } | { kind: 'session'; evidence: unknown; runGeneration: number }

export function resolveDispatchCreator(
  db: OrchestrationDb,
  runId: string,
  creator: DispatchCreator,
  maxDepth: number
): { creatorHandle: string | null; creatorDispatchId: string | null; depth: number } {
  let creatorHandle: string | null = null
  let parent: DispatchContextRow | undefined
  if (creator.kind === 'session') {
    const run = db.requireCurrentConsumer(runId, creator.runGeneration)
    const caller = db.sessions?.authenticateCaller(creator.evidence)?.key
    if (!caller?.openId) {
      throw new OrchestrationError('consumer_fenced', 'Dispatch creator is not a current authorized session.')
    }
    creatorHandle = dispatchSessionAddress(caller)
    const active = db.findActiveDispatchForAssignee(creatorHandle)
    if (active?.run_id === runId && active.process_incarnation === caller.openId) {
      parent = active
    } else if (currentRunCoordinatorOrcaSessionId(run) !== creatorHandle) {
      throw new OrchestrationError('consumer_fenced', 'Dispatch creator has no authority in this Run.')
    }
  }
  const depth = (parent?.depth ?? 0) + 1
  if (!(depth <= maxDepth)) {
    throw new OrchestrationError('dispatch_depth_exceeded', `Dispatch depth ${depth} exceeds ${maxDepth}.`)
  }
  return { creatorHandle, creatorDispatchId: parent?.id ?? null, depth }
}
