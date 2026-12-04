import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { taskNotStartableError } from '../../coordinator/dispatch/task-dispatch-refusal'

/** Every local start passes this retry fence inside its caller's write transaction. */
export function claimTaskForStart(
  db: OrchestrationDb,
  task: TaskRow,
  start: { retryOf?: string }
): { priorFailures: number } {
  const latest = db.getDispatchContext(task.id)
  if (latest?.status === 'circuit_broken') {
    throw taskNotStartableError(
      db,
      `Task ${task.id} failed ${latest.failure_count} times (last error: ${latest.last_failure ?? 'unknown'}).`,
      task,
      latest.id,
      latest.failure_count
    )
  }
  if (start.retryOf !== undefined) {
    const prior = db.getDispatchContextById(start.retryOf)
    const priorWorker = db.getWorkerDispatch(start.retryOf)
    const priorSettled = priorWorker
      ? ['failed', 'stopped', 'abandoned'].includes(priorWorker.state)
      : prior?.status === 'failed'
    if (
      !prior ||
      prior.task_id !== task.id ||
      latest?.id !== prior.id ||
      !priorSettled ||
      !['failed', 'blocked', 'ready'].includes(task.status)
    ) {
      throw taskNotStartableError(db, `Task ${task.id} cannot retry from Dispatch ${start.retryOf}.`, task, start.retryOf)
    }
    return { priorFailures: prior.failure_count }
  }
  if (task.status !== 'ready') {
    throw taskNotStartableError(db, `Task ${task.id} is ${task.status}; only a ready Task can start.`, task)
  }
  return { priorFailures: latest?.failure_count ?? 0 }
}
