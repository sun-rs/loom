import type { DispatchContextRow, TaskRow, WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { claimDispatch, type DispatchClaim } from '../dispatch-context/dispatch-context-store'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'

export function createStartingWorkerDispatch(
  this: OrchestrationDb,
  params: DispatchClaim & {
    taskId?: string
    taskSpec?: string
    taskRunId?: string
    taskTitle?: string
    taskDeps?: string[]
    taskParentId?: string
    startOptions: unknown
    mutationReceipt?: Parameters<OrchestrationDb['beginMutationReceipt']>[0]
  }
): { dispatch: DispatchContextRow; worker: WorkerDispatchRow; task: TaskRow } {
  return this.transaction(() => {
    const receipt = params.mutationReceipt
    if (receipt && this.beginMutationReceipt(receipt).disposition !== 'started') {
      throw new OrchestrationError(
        'operation_unknown',
        `Mutation ${receipt.requestId} already has a durable acceptance record.`
      )
    }
    const task = params.taskId
      ? this.getTask(params.taskId)
      : params.taskSpec && params.taskRunId
        ? this.createTask({
            spec: params.taskSpec,
            taskTitle: params.taskTitle,
            deps: params.taskDeps,
            parentId: params.taskParentId,
            runId: params.taskRunId
          })
        : undefined
    if (!task) {
      const taskId = params.taskId ?? ''
      throw taskNotFoundError(`Task ${taskId} was not found.`, { taskId })
    }

    const dispatch = claimDispatch(this, task, params, true)
    this.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage, start_options)
         VALUES (?, 'starting', 'accepted', ?)`
      )
      .run(dispatch.id, JSON.stringify(params.startOptions))
    if (receipt) {
      this.checkpointPendingMutationReceipt({
        ...receipt,
        receipt: JSON.stringify({ accepted: { taskId: task.id, dispatchId: dispatch.id } })
      })
    }
    return {
      dispatch,
      worker: this.getWorkerDispatch(dispatch.id) as WorkerDispatchRow,
      task: this.getTask(task.id) as TaskRow
    }
  })
}

export type WorkerDispatchStartMethods = {
  createStartingWorkerDispatch: typeof createStartingWorkerDispatch
}

export function attachWorkerDispatchStart(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { createStartingWorkerDispatch })
}
