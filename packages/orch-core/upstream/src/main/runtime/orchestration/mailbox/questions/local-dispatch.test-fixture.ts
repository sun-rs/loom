import type { OrchestrationDb } from '../../db/orchestration-db'

// The parallel Dispatch card owns these tables. This fixture supplies the records read by Mail.
export function installDispatchFacts(db: OrchestrationDb): void {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS dispatch_contexts (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
      assignee_handle TEXT, delivery_channel TEXT NOT NULL, status TEXT NOT NULL,
      consumer_generation INTEGER NOT NULL, creator_dispatch_id TEXT,
      process_incarnation TEXT, depth INTEGER
    );
    CREATE TABLE IF NOT EXISTS worker_dispatches (
      dispatch_id TEXT PRIMARY KEY, state TEXT NOT NULL
    );
  `)
}

export function seedDispatchFact(
  db: OrchestrationDb,
  runId: string,
  id: string,
  assignee: string,
  creator: string | null = null,
  state = 'ready'
): string {
  const task = db.createTask({ runId, spec: id })
  db.db.prepare(`
    INSERT INTO dispatch_contexts (
      id, run_id, task_id, assignee_handle, delivery_channel, status, consumer_generation,
      creator_dispatch_id, process_incarnation, depth
    ) VALUES (?, ?, ?, ?, 'durable', 'dispatched', 1, ?, 'fixture', 1)
  `).run(id, runId, task.id, assignee, creator)
  db.db.prepare('INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, ?)').run(id, state)
  return id
}
