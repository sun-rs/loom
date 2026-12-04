import type { OrchestrationDb } from '../upstream/src/main/runtime/orchestration/db/orchestration-db'
import { getActiveDispatchForTask } from '../upstream/src/main/runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation'
import { transitionLifecycleWithDb } from '../upstream/src/main/runtime/orchestration/db/lifecycle-transition'
import { taskNotFoundError, taskNotStartableError } from '../upstream/src/main/runtime/orchestration/coordinator/dispatch/task-dispatch-refusal'

/** Withdraw work under the same writer lock as every Dispatch claim. */
export function revokeTaskScheduling(core: OrchestrationDb, taskId: string): void {
  core.transaction(() => {
    const task = core.getTask(taskId)
    if (!task) throw taskNotFoundError(`Task ${taskId} was not found.`, { taskId })
    const active = getActiveDispatchForTask(core, taskId)
    if (active) throw taskNotStartableError(core, `Settle Dispatch ${active.id} before dropping Task ${taskId}.`, task)
    if (task.status === 'completed') return
    core.db.exec(`
      CREATE TABLE IF NOT EXISTS task_schedule_revocations (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE TRIGGER IF NOT EXISTS task_schedule_revoked BEFORE UPDATE OF status, result ON tasks
      WHEN (NEW.status IS NOT OLD.status OR NEW.result IS NOT OLD.result)
        AND EXISTS (SELECT 1 FROM task_schedule_revocations WHERE task_id = OLD.id)
      BEGIN SELECT RAISE(ABORT, 'Task scheduling has been revoked'); END;
    `)
    if (core.db.prepare('SELECT 1 FROM task_schedule_revocations WHERE task_id = ?').get(taskId)) return
    transitionLifecycleWithDb(core.db, { entity: 'task', id: taskId, from: task.status, to: 'failed',
      projection: { result: 'dropped', completed_at: new Date().toISOString() } })
    core.db.prepare('INSERT INTO task_schedule_revocations (task_id) VALUES (?)').run(taskId)
  })
}
