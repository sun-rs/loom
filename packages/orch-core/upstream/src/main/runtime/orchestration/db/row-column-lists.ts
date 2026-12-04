import type { MutationReceiptRow, RunRow, TaskRow, WorkerDispatchRow } from './orchestration-records'

// Explicit projections enable SyncDatabase caching; type exhaustiveness and schema tests prevent column drift.

export const RUN_COLUMNS = [
  'id',
  'objective',
  'coordinator_handle',
  'coordinator_pane_key',
  'coordinator_orca_session_id',
  'coordinator_orca_session_id_generation',
  'consumer_generation',
  'created_at',
  'updated_at'
] as const satisfies readonly (keyof RunRow)[]

export const TASK_COLUMNS = [
  'id',
  'run_id',
  'parent_id',
  'created_by_terminal_handle',
  'created_by_pane_key',
  'created_by_process_incarnation',
  'created_by_run_generation',
  'task_title',
  'display_name',
  'spec',
  'status',
  'deps',
  'result',
  'created_at',
  'completed_at'
] as const satisfies readonly (keyof TaskRow)[]

type UnprojectedRunColumn = Exclude<keyof RunRow, (typeof RUN_COLUMNS)[number]>
type UnprojectedTaskColumn = Exclude<keyof TaskRow, (typeof TASK_COLUMNS)[number]>
const assertEveryRowColumnProjected: [
  UnprojectedRunColumn extends never ? true : never,
  UnprojectedTaskColumn extends never ? true : never
] = [true, true]
void assertEveryRowColumnProjected

/** Projection list for a `SELECT`; `alias` qualifies each name for a joined table (`t.id, …`). */
export function selectColumns(columns: readonly string[], alias?: string): string {
  return columns.map((column) => (alias ? `${alias}.${column}` : column)).join(', ')
}

export const RUN_COLUMN_LIST = selectColumns(RUN_COLUMNS)

export const MUTATION_RECEIPT_COLUMNS = [
  'caller_fingerprint',
  'request_id',
  'method',
  'payload_hash',
  'state',
  'receipt',
  'created_at',
  'updated_at'
] as const satisfies readonly (keyof MutationReceiptRow)[]
export const MUTATION_RECEIPT_COLUMN_LIST = selectColumns(MUTATION_RECEIPT_COLUMNS)

export const WORKER_DISPATCH_COLUMNS = [
  'dispatch_id',
  'runtime_epoch',
  'state',
  'stage',
  'worktree_id',
  'agent_terminal_handle',
  'setup_state',
  'effects',
  'residual_resources',
  'start_options',
  'last_error',
  'created_at',
  'updated_at'
] as const satisfies readonly (keyof WorkerDispatchRow)[]
export const WORKER_DISPATCH_COLUMN_LIST = selectColumns(WORKER_DISPATCH_COLUMNS)

export const MESSAGE_COLUMN_LIST = `id, run_id, delivery_contract, from_handle, to_handle,
  subject, body, type, priority, thread_id, payload, read, sequence, created_at, delivered_at,
  sender_pane_key, answer_sender_snapshot, reply_to, sender_dispatch_id`
export const DELIVERY_COLUMN_LIST = `id, run_id, mailbox_handle, consumer_generation,
  operation_id, operation_payload, message_ids, status, created_at, acknowledged_at`
