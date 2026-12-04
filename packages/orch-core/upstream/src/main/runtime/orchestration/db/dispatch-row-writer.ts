import type Database from '../../../sqlite/sync-database'
import type { DispatchTarget } from './dispatch-context/dispatch-session-port'

/** Centralize live-worker inserts to enforce depth; callers retain transactions and companion writes. */
export const DISPATCH_CONTEXT_CLAIM_SQL = `INSERT INTO dispatch_contexts (
  id, run_id, task_id, assignee_handle, process_incarnation, native_instance, delivery_channel, hist_cursor,
  creator_dispatch_id, creator_handle, status, failure_count, depth, dispatched_at, retry_of_dispatch_id
)
SELECT ?, run_id, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?
FROM tasks
WHERE id = ? AND status = ?
  AND NOT EXISTS (
    SELECT 1 FROM dispatch_contexts active
    WHERE active.task_id = tasks.id AND active.status IN ('pending', 'dispatched')
  )
  AND NOT EXISTS (
    SELECT 1 FROM dispatch_contexts active
    WHERE active.assignee_handle = ?
      AND active.status IN ('pending', 'dispatched')
  )`

/** Adopts an existing agent session, claiming the Task atomically. */
export function claimDispatchContextRow(
  db: Database.Database,
  params: DispatchTarget & {
    id: string
    creatorDispatchId: string | null
    creatorHandle: string | null
    priorFailures: number
    depth: number
    taskId: string
    taskStatus: string
    pending?: boolean
    retryOf?: string
  }
): { changes: number | bigint } {
  if (!Number.isInteger(params.depth) || params.depth < 1) {
    throw new Error(`Refusing to write a live-worker row with depth ${params.depth}; expected an integer >= 1.`)
  }
  return db.prepare(DISPATCH_CONTEXT_CLAIM_SQL).run(
    params.id,
    params.assigneeHandle,
    params.processIncarnation,
    params.nativeInstance,
    params.channel,
    params.cursor,
    params.creatorDispatchId,
    params.creatorHandle,
    params.pending ? 'pending' : 'dispatched',
    params.priorFailures,
    params.depth,
    params.retryOf ?? null,
    params.taskId,
    params.taskStatus,
    params.assigneeHandle
  )
}
