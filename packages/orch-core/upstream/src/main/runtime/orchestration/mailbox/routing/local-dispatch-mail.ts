import type { OrchestrationDb } from '../../db/orchestration-db'

type DispatchParty = {
  id: string
  run_id: string
  task_id: string
  status: string
  consumer_generation: number
  assignee_handle: string | null
  delivery_channel: string
}

export function hasDispatches(db: OrchestrationDb): boolean {
  return !!db.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'dispatch_contexts' AND type = 'table'").get()
}

export function getMailDispatch(db: OrchestrationDb, id: string): DispatchParty | undefined {
  return hasDispatches(db)
    ? db.db.prepare('SELECT id, run_id, task_id, status, consumer_generation, assignee_handle, delivery_channel FROM dispatch_contexts WHERE id = ?').get(id) as DispatchParty | undefined
    : undefined
}
