import type { DispatchContextRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from './dispatch-circuit-breaker'
import type { OrchestrationDb } from '../orchestration-db'
import { settleTaskAfterLostWorker } from './task-dispatch-reconciliation'
import { recordDispatchFailureFact } from '../../workers/reports/worker-failure-escalation'
import { settleWorkerForCompletedDispatch } from '../worker-dispatch/worker-dispatch-settlement'
import { transitionLifecycleWithDb } from '../lifecycle-transition'

export function settleActiveDispatchesForTask(
  db: OrchestrationDb,
  taskId: string,
  status: 'completed' | 'failed',
  failure?: string
): void {
  db.transaction(() => {
    const rows = db.db
      .prepare(
        `SELECT * FROM dispatch_contexts WHERE task_id = ? AND status IN ('pending', 'dispatched')`
      )
      .all(taskId) as DispatchContextRow[]
    for (const row of rows) {
      transitionLifecycleWithDb(db.db, {
        entity: 'dispatch',
        id: row.id,
        from: row.status,
        to: status,
        projection: {
          completed_at: row.completed_at ?? new Date().toISOString(),
          last_failure:
            status === 'failed'
              ? (failure ?? row.last_failure ?? 'Task marked failed')
              : row.last_failure
        }
      })
      if (status === 'failed') {
        recordDispatchFailureFact(db, row.id, failure ?? row.last_failure ?? 'Task marked failed')
      }
      settleWorkerForCompletedDispatch(db.db, row.id)
    }
  })
}

// Late heartbeats from settled Dispatches must not mask a hung retry.
export function recordHeartbeat(this: OrchestrationDb, dispatchId: string, at: string): void {
  this.db
    .prepare(
      "UPDATE dispatch_contexts SET last_heartbeat_at = ? WHERE id = ? AND status = 'dispatched'"
    )
    .run(at, dispatchId)
}

export function failDispatch(
  this: OrchestrationDb,
  ctxId: string,
  error: string,
  options: { workerProcessExited?: boolean; terminationReason?: string; workerStage?: string } = {}
): DispatchContextRow | undefined {
  // Reserve the WAL writer before reading to prevent SQLITE_BUSY_SNAPSHOT.
  return this.transaction(() => {
    const before = this.getDispatchContextById(ctxId)
    if (!before || !['pending', 'dispatched'].includes(before.status)) {
      return before
    }
    const worker = this.getWorkerDispatch(ctxId)
    if (
      !options.workerProcessExited &&
      worker &&
      !['failed', 'succeeded', 'stopped', 'abandoned'].includes(worker.state)
    ) {
      throw new OrchestrationError(
        'task_not_startable',
        `Dispatch ${ctxId} has an active supervised worker; stop it or settle its report first.`,
        { dispatchId: ctxId }
      )
    }
    const nextStatus =
      before.failure_count + 1 >= DISPATCH_CIRCUIT_BREAK_FAILURES ? 'circuit_broken' : 'failed'
    transitionLifecycleWithDb(this.db, {
      entity: 'dispatch',
      id: ctxId,
      from: before.status,
      to: nextStatus,
      projection: {
        failure_count: before.failure_count + 1,
        last_failure: error,
        termination_reason: options.terminationReason ?? before.termination_reason,
        completed_at: before.completed_at ?? new Date().toISOString()
      }
    })
    if (worker && options.workerProcessExited) {
      transitionLifecycleWithDb(this.db, {
        entity: 'worker',
        id: ctxId,
        from: worker.state,
        to: 'failed',
        projection: {
          stage: options.workerStage ?? 'process_exited',
          last_error: error,
          updated_at: new Date().toISOString()
        }
      })
    }

    // Retry as ready: pending tasks are promoted only when a dependency completes.
    settleTaskAfterLostWorker(this, before.task_id, nextStatus === 'circuit_broken' ? 'failed' : 'ready')
    recordDispatchFailureFact(this, ctxId, error)
    return this.getDispatchContextById(ctxId)
  })
}

export type DispatchCompletionMethods = {
  recordHeartbeat: typeof recordHeartbeat
  failDispatch: typeof failDispatch
}

export function attachDispatchCompletion(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordHeartbeat,
    failDispatch
  })
}
