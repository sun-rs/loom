import { OrchestrationError } from '../../orchestration-error'
import type { TaskRow, TaskStatus } from '../orchestration-records'
import { getActiveDispatchForTask } from '../dispatch-context/task-dispatch-reconciliation'
import { settleActiveDispatchesForTask } from '../dispatch-context/dispatch-completion'
import type { OrchestrationDb } from '../orchestration-db'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction,
  transitionLifecycleWithDb
} from '../lifecycle-transition'

const UPDATE_TASK_STATUS_SAVEPOINT = 'update_task_status'

export function updateTaskStatus(
  this: OrchestrationDb,
  id: string,
  status: TaskStatus,
  result?: string
): TaskRow | undefined {
  const terminalStatus = status === 'completed' || status === 'failed'
  // Reserve the WAL writer before lifecycle reads to avoid a stale snapshot.
  const transaction = beginLifecycleWriteTransaction(this.db, UPDATE_TASK_STATUS_SAVEPOINT)
  try {
    const task = this.getTask(id)
    if (!task) {
      commitLifecycleWriteTransaction(this.db, transaction)
      return undefined
    }
    if (task.status === 'completed' && status !== 'completed') {
      throw new OrchestrationError(
        'task_not_startable',
        `Completed Task ${id} cannot move to ${status}.`,
        { taskId: id }
      )
    }
    const active = getActiveDispatchForTask(this, id)
    if (status === 'dispatched' && !active) {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${id} cannot move to dispatched without an active Dispatch.`,
        { taskId: id }
      )
    }
    if (active && status !== task.status) {
      const worker = this.getWorkerDispatch(active.id)
      if (!terminalStatus || worker) {
        throw new OrchestrationError(
          'task_not_startable',
          `Task ${id} cannot move to ${status} while ${worker ? 'supervised ' : ''}Dispatch ${active.id} is active.`,
          { taskId: id, dispatchId: active.id }
        )
      }
    }
    const settled = !active ? this.getDispatchContext(id) : undefined
    if (settled?.report_outcome) {
      if (task.status !== status || (result !== undefined && task.result !== result)) {
        throw new OrchestrationError(
          'task_not_startable',
          `Task ${id} already has an accepted result for Dispatch ${settled.id}.`,
          { taskId: id, dispatchId: settled.id }
        )
      }
      commitLifecycleWriteTransaction(this.db, transaction)
      return task
    }
    if (task.status === status && result === undefined) {
      commitLifecycleWriteTransaction(this.db, transaction)
      return task
    }
    try {
      transitionLifecycleWithDb(this.db, {
        entity: 'task',
        id,
        from: task.status,
        to: status,
        projection: {
          result: result ?? task.result,
          completed_at: terminalStatus ? new Date().toISOString() : task.completed_at
        }
      })
    } catch (error) {
      if (!(error instanceof OrchestrationError) || error.code !== 'lifecycle_conflict') {
        throw error
      }
      const current = this.getTask(id)
      // A concurrent identical update is idempotent; invalid lifecycle edges still fail.
      if (!current || current.status !== status) {
        throw error
      }
      commitLifecycleWriteTransaction(this.db, transaction)
      return current
    }
    if (terminalStatus) {
      settleActiveDispatchesForTask(this, id, status, result)
    }
    if (status === 'completed') {
      this.promoteReadyTasks(id)
    }
    const updatedTask = this.getTask(id)
    commitLifecycleWriteTransaction(this.db, transaction)
    return updatedTask
  } catch (error) {
    rollbackLifecycleWriteTransaction(this.db, transaction)
    throw error
  }
}

export type TaskStatusTransitionMethods = {
  updateTaskStatus: typeof updateTaskStatus
}

export function attachTaskStatusTransition(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { updateTaskStatus })
}
