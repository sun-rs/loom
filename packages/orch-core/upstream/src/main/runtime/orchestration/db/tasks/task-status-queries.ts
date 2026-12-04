import type { OrchestrationDb } from '../orchestration-db'
import type { TaskStatus } from '../orchestration-records'

export type TaskStatusCounts = Record<TaskStatus, number>

export function totalTaskCount(counts: TaskStatusCounts): number {
  return (
    counts.pending +
    counts.ready +
    counts.dispatched +
    counts.completed +
    counts.failed +
    counts.blocked
  )
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === 'pending' ||
    value === 'ready' ||
    value === 'dispatched' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'blocked'
  )
}

/** Counts tasks per status in one Run without loading spec blobs. */
export function countTasksByStatus(db: OrchestrationDb, runId: string): TaskStatusCounts {
  const counts: TaskStatusCounts = {
    pending: 0,
    ready: 0,
    dispatched: 0,
    completed: 0,
    failed: 0,
    blocked: 0
  }
  const rows = db.db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE run_id = ? GROUP BY status').all(runId)
  for (const row of rows) {
    if (
      typeof row !== 'object' ||
      row === null ||
      !('status' in row) ||
      !('count' in row) ||
      !isTaskStatus(row.status) ||
      typeof row.count !== 'number'
    ) {
      throw new Error('Unexpected SQLite task status count row')
    }
    counts[row.status] = row.count
  }
  return counts
}
