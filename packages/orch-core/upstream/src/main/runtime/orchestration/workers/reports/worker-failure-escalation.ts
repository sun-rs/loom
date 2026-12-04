import type { OrchestrationDb } from '../../db/orchestration-db'

export type DispatchFailureFact = {
  sequence: number
  event_id: string
  kind: 'dispatch.failed' | 'circuit_broken'
  dispatch_id: string
  run_id: string
  task_id: string
  failure_count: number
  reason: string
  created_at: string
}

/** Persist the owning Run's failure facts in the same transaction as the Dispatch transition. */
export function recordDispatchFailureFact(db: OrchestrationDb, dispatchId: string, reason: string): void {
  const insert = db.db.prepare(
    `INSERT INTO dispatch_failure_facts
       (event_id, kind, dispatch_id, run_id, task_id, failure_count, reason)
     SELECT ? || ':' || id, ?, id, run_id, task_id, failure_count, ?
     FROM dispatch_contexts WHERE id = ? AND status IN ('failed', 'circuit_broken')
       AND (? = 'dispatch.failed' OR status = 'circuit_broken')
     ON CONFLICT (event_id) DO NOTHING`
  )
  insert.run('dispatch.failed', 'dispatch.failed', reason, dispatchId, 'dispatch.failed')
  insert.run('circuit_broken', 'circuit_broken', reason, dispatchId, 'circuit_broken')
}

export function listDispatchFailureFacts(this: OrchestrationDb, after = 0, limit = 100): DispatchFailureFact[] {
  return this.db.prepare(
    'SELECT * FROM dispatch_failure_facts WHERE sequence > ? ORDER BY sequence LIMIT ?'
  ).all(after, limit) as DispatchFailureFact[]
}
