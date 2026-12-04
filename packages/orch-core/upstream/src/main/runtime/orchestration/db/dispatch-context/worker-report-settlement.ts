import type { WorkerReportOutcome, WorkerReportSettlement } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { settleTaskForAttemptResult } from './attempt-task-settlement'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { dispatchSessionAddress } from './dispatch-session-port'
import { recordDispatchFailureFact } from '../../workers/reports/worker-failure-escalation'
import {
  isWorkerStateIn,
  workerReportRefusal,
  SETTLEABLE_WORKER_STATES,
  UNPROVEN_WORKER_STATES
} from '../../workers/reports/worker-report-admission'

type WorkerReportSettlementParams = {
  taskId: string
  dispatchId: string
  outcome: WorkerReportOutcome
  result: string
  callerEvidence: unknown
}

type Rejection = Extract<WorkerReportSettlement, { action: 'rejected' }>

function reject(code: Rejection['code'], reason: string): Rejection {
  return { action: 'rejected', code, reason }
}

export function settleWorkerReport(
  this: OrchestrationDb,
  params: WorkerReportSettlementParams
): WorkerReportSettlement {
  return this.transaction(() => settleWorkerReportInTransaction(this, params))
}

function settleWorkerReportInTransaction(
  db: OrchestrationDb,
  params: WorkerReportSettlementParams
): WorkerReportSettlement {
  const task = db.getTask(params.taskId)
  if (!task) {
    return reject('unknown_task', `Unknown task ${params.taskId}.`)
  }
  const dispatch = db.getDispatchContextById(params.dispatchId)
  if (!dispatch) {
    return reject('unknown_dispatch', `Unknown dispatch ${params.dispatchId}.`)
  }
  if (dispatch.task_id !== params.taskId) {
    return reject('task_dispatch_mismatch', `Dispatch ${dispatch.id} belongs to task ${dispatch.task_id}.`)
  }
  if (db.getDispatchContext(task.id)?.id !== dispatch.id) {
    return reject('stale_dispatch', `Dispatch ${dispatch.id} is not the current dispatch for task ${task.id}.`)
  }

  const worker = db.getWorkerDispatch(dispatch.id)
  const caller = db.sessions?.authenticateCaller(params.callerEvidence)?.key
  const refusal = workerReportRefusal({
    dispatchId: dispatch.id,
    from: caller ? dispatchSessionAddress(caller) : 'Caller',
    workerState: worker?.state,
    processCurrent: !!caller?.openId &&
      caller.openId === dispatch.process_incarnation &&
      dispatchSessionAddress(caller) === dispatch.assignee_handle
  })
  if (refusal) {
    return reject(refusal.code === 'dispatch_inactive' ? 'inactive_dispatch' : refusal.code, refusal.reason)
  }

  if (dispatch.report_outcome !== null) {
    return dispatch.report_outcome === params.outcome && dispatch.report_result === params.result
      ? { action: 'settled', outcome: params.outcome, duplicate: true }
      : reject('report_conflict', `Dispatch ${dispatch.id} already has a different worker result.`)
  }

  const unproven = isWorkerStateIn(UNPROVEN_WORKER_STATES, worker?.state)
  const reconnectingWorker = task.status === 'blocked' && unproven
  const reportingStart = task.status === 'dispatched' && worker?.state === 'starting'
  if (
    (!reconnectingWorker && task.status !== 'dispatched') ||
    (dispatch.status !== 'dispatched' && !(dispatch.status === 'pending' && (reconnectingWorker || reportingStart))) ||
    (worker && !reportingStart && !isWorkerStateIn(SETTLEABLE_WORKER_STATES, worker.state))
  ) {
    return reject('inactive_dispatch', `Dispatch ${dispatch.id} or task ${task.id} is already settled.`)
  }

  const succeeded = params.outcome === 'succeeded'
  const now = new Date().toISOString()
  transitionLifecycleWithDb(db.db, {
    entity: 'dispatch',
    id: dispatch.id,
    from: dispatch.status,
    to: succeeded ? 'completed' : 'failed',
    projection: {
      completed_at: now,
      last_failure: succeeded ? dispatch.last_failure : params.result,
      report_outcome: params.outcome,
      report_result: params.result
    }
  })
  settleTaskForAttemptResult(db, {
    taskId: task.id,
    outcome: params.outcome,
    result: params.result,
    from: reconnectingWorker ? 'blocked' : 'dispatched'
  })
  if (worker) {
    if (succeeded && (unproven || reportingStart)) {
      transitionLifecycleWithDb(db.db, {
        entity: 'worker',
        id: dispatch.id,
        from: worker.state,
        to: 'ready',
        projection: { last_error: null }
      })
    }
    transitionLifecycleWithDb(db.db, {
      entity: 'worker',
      id: dispatch.id,
      from: succeeded ? 'ready' : worker.state,
      to: succeeded ? 'succeeded' : 'failed',
      projection: { stage: 'settled', updated_at: now, last_error: succeeded ? null : params.result }
    })
  }
  if (!succeeded) {
    recordDispatchFailureFact(db, dispatch.id, params.result)
  }
  return { action: 'settled', outcome: params.outcome, duplicate: false }
}

export type WorkerReportSettlementMethods = { settleWorkerReport: typeof settleWorkerReport }

export function attachWorkerReportSettlement(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { settleWorkerReport })
}
