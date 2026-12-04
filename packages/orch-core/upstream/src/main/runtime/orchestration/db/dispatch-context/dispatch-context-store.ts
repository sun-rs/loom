import type { DispatchContextRow, TaskRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import { claimDispatchContextRow } from '../dispatch-row-writer'
import { resolveDispatchCreator, type DispatchCreator } from '../dispatch-depth'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { taskNotFoundError, taskNotStartableError } from '../../coordinator/dispatch/task-dispatch-refusal'
import { claimTaskForStart } from '../tasks/task-start-claim'
import { requireDispatchTarget, type DispatchSessionKey } from './dispatch-session-port'

export type DispatchClaim = {
  target: DispatchSessionKey
  creator: DispatchCreator
  maxDepth: number
  retryOf?: string
}

export function createDispatchContext(
  this: OrchestrationDb,
  params: DispatchClaim & { taskId: string }
): DispatchContextRow {
  return this.transaction(() => {
    const task = this.getTask(params.taskId)
    if (!task) {
      throw taskNotFoundError(`Task not found: ${params.taskId}`, { taskId: params.taskId })
    }
    return claimDispatch(this, task, params)
  })
}

/** Called under the writer reservation shared with Task, worker and receipt writes. */
export function claimDispatch(
  db: OrchestrationDb,
  task: TaskRow,
  params: DispatchClaim,
  pending = false
): DispatchContextRow {
  const { priorFailures } = claimTaskForStart(db, task, params)
  const target = requireDispatchTarget(db.sessions, params.target)
  const creator = resolveDispatchCreator(db, task.run_id, params.creator, params.maxDepth)
  const id = generateId('ctx')
  const inserted = claimDispatchContextRow(db.db, {
    ...target,
    ...creator,
    id,
    priorFailures,
    taskId: task.id,
    taskStatus: task.status,
    pending,
    retryOf: params.retryOf
  })
  if (inserted.changes !== 1) {
    const occupied = db.findActiveDispatchForAssignee(target.assigneeHandle)
    if (occupied) {
      throw new OrchestrationError('dispatch_target_occupied', `Session already has active Dispatch ${occupied.id}.`)
    }
    throw taskNotStartableError(db, `Task ${task.id} already has an active Dispatch.`, task)
  }
  transitionLifecycleWithDb(db.db, {
    entity: 'task',
    id: task.id,
    from: task.status,
    to: 'dispatched',
    projection: { result: null, completed_at: null }
  })
  return db.getDispatchContextById(id) as DispatchContextRow
}

export function getDispatchContext(this: OrchestrationDb, taskId: string): DispatchContextRow | undefined {
  return this.db
    .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(taskId) as DispatchContextRow | undefined
}

export function getDispatchContextById(this: OrchestrationDb, dispatchId: string): DispatchContextRow | undefined {
  return this.db.prepare('SELECT * FROM dispatch_contexts WHERE id = ?').get(dispatchId) as DispatchContextRow | undefined
}

export function findActiveDispatchForAssignee(this: OrchestrationDb, assigneeHandle: string): DispatchContextRow | undefined {
  return this.db.prepare(
    "SELECT * FROM dispatch_contexts WHERE assignee_handle = ? AND status IN ('pending', 'dispatched')"
  ).get(assigneeHandle) as DispatchContextRow | undefined
}

export type DispatchContextStoreMethods = {
  createDispatchContext: typeof createDispatchContext
  getDispatchContext: typeof getDispatchContext
  getDispatchContextById: typeof getDispatchContextById
  findActiveDispatchForAssignee: typeof findActiveDispatchForAssignee
}

export function attachDispatchContextStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createDispatchContext,
    getDispatchContext,
    getDispatchContextById,
    findActiveDispatchForAssignee
  })
}
