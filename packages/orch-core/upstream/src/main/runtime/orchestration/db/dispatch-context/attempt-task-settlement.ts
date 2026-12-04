import type { WorkerReportOutcome } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'

/**
 * The Task takes the attempt's result and its dependents become ready. An authenticated
 * report also proves a previously unobserved start.
 */
export function settleTaskForAttemptResult(
  db: OrchestrationDb,
  params: {
    taskId: string
    outcome: WorkerReportOutcome
    result: string
    from: 'dispatched' | 'blocked'
  }
): boolean {
  const now = new Date().toISOString()
  if (params.from === 'blocked') {
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: params.taskId,
      from: 'blocked',
      to: 'dispatched'
    })
  }
  const settled = transitionLifecycleWithDb(db.db, {
    entity: 'task',
    id: params.taskId,
    from: 'dispatched',
    to: params.outcome === 'succeeded' ? 'completed' : 'failed',
    projection: { result: params.result, completed_at: now }
  })
  if (!settled.changed) {
    return false
  }
  if (params.outcome === 'succeeded') {
    db.promoteReadyTasks(params.taskId)
  }
  return true
}
