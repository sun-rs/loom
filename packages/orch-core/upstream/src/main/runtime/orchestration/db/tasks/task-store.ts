import type Database from '../../../../sqlite/sync-database'
import type { TaskStatus, TaskRow } from '../orchestration-records'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { selectColumns, TASK_COLUMNS } from '../row-column-lists'

export function createTask(
  this: OrchestrationDb,
  task: {
    id?: string
    spec: string
    taskTitle?: string
    displayName?: string
    deps?: string[]
    parentId?: string
    createdByTerminalHandle?: string
    createdByPaneKey?: string
    createdByProcessIncarnation?: string
    createdByRunGeneration?: number
    runId: string
  }
): TaskRow {
  const runId = task.runId
  if (!runId) {
    throw new Error('Run is required')
  }
  return this.transaction(() => {
    this.requireRun(runId)
    if (task.parentId != null) {
      const parent = this.getTask(task.parentId)
      if (!parent || parent.run_id !== runId) {
        throw new Error(`Parent task ${task.parentId} must belong to run ${runId}`)
      }
    }
    for (const depId of task.deps ?? []) {
      const dependency = this.getTask(depId)
      if (!dependency || dependency.run_id !== runId) {
        throw new Error(`Dependency task ${depId} must belong to run ${runId}`)
      }
    }
    const id = task.id ?? generateId('task')
    const depsJson = JSON.stringify(task.deps ?? [])
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: task.spec,
      taskTitle: task.taskTitle,
      displayName: task.displayName
    })
    this.db
      .prepare(
        `INSERT INTO tasks (
           id, run_id, parent_id, created_by_terminal_handle, created_by_pane_key,
           created_by_process_incarnation, created_by_run_generation,
           task_title, display_name, spec, status, deps
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           CASE WHEN EXISTS (
             SELECT 1
             FROM json_each(?) requested
             LEFT JOIN tasks dependency ON dependency.id = requested.value
             WHERE dependency.id IS NULL
                OR dependency.run_id <> ?
                OR dependency.status <> 'completed'
           ) THEN 'pending' ELSE 'ready' END,
           ?
         )`
      )
      .run(
        id,
        runId,
        task.parentId ?? null,
        task.createdByTerminalHandle ?? null,
        task.createdByPaneKey ?? null,
        task.createdByProcessIncarnation ?? null,
        task.createdByRunGeneration ?? null,
        display.taskTitle || null,
        display.displayName || null,
        task.spec,
        depsJson,
        runId,
        depsJson
      )
    return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as TaskRow
  })
}

// Explicit projections make hot task lookups and coordinator polls cacheable.
const TASK_COLUMN_LIST = selectColumns(TASK_COLUMNS)

export function getTask(this: OrchestrationDb, id: string): TaskRow | undefined {
  return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as
    | TaskRow
    | undefined
}

export function listTasks(
  this: OrchestrationDb,
  filter?: { status?: TaskStatus; ready?: boolean; runId?: string }
): TaskRow[] {
  const runWhere = filter?.runId !== undefined ? 'run_id = ? AND ' : ''
  const runParams: Database.BindValue[] = filter?.runId !== undefined ? [filter.runId] : []
  if (filter?.ready) {
    return this.db
      .prepare(
        `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = 'ready' ORDER BY created_at, rowid`
      )
      .all(...runParams) as TaskRow[]
  }
  if (filter?.status) {
    return this.db
      .prepare(
        `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = ? ORDER BY created_at, rowid`
      )
      .all(...runParams, filter.status) as TaskRow[]
  }
  if (filter?.runId !== undefined) {
    return this.db
      .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE run_id = ? ORDER BY created_at, rowid`)
      .all(filter.runId) as TaskRow[]
  }
  return this.db
    .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks ORDER BY created_at, rowid`)
    .all() as TaskRow[]
}

// Promote children inside the completion transaction so ready work cannot be stranded.
export function promoteReadyTasks(this: OrchestrationDb, completedTaskId: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tasks schema supplies the same TEXT id/deps columns as TaskRow.
  const candidates = this.db
    .prepare(`SELECT id, run_id, deps FROM tasks
              WHERE run_id = (SELECT run_id FROM tasks WHERE id = ?) AND status = 'pending'`)
    .all(completedTaskId) as Pick<TaskRow, 'id' | 'run_id' | 'deps'>[]

  for (const task of candidates) {
    const deps: string[] = JSON.parse(task.deps)
    if (!deps.includes(completedTaskId)) {
      continue
    }

    const allDepsCompleted = deps.every((depId) => {
      const dep = this.getTask(depId)
      return dep?.run_id === task.run_id && dep.status === 'completed'
    })
    if (allDepsCompleted) {
      transitionLifecycleWithDb(this.db, {
        entity: 'task',
        id: task.id,
        from: 'pending',
        to: 'ready'
      })
    }
  }
}

export type TaskStoreMethods = {
  createTask: typeof createTask
  getTask: typeof getTask
  listTasks: typeof listTasks
  promoteReadyTasks: typeof promoteReadyTasks
}

export function attachTaskStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createTask,
    getTask,
    listTasks,
    promoteReadyTasks
  })
}
