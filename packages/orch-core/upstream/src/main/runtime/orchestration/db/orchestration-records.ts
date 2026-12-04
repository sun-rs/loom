import type { DispatchWriteChannel } from './dispatch-context/dispatch-session-port'
import type { WorkerDispatchState } from './worker-dispatch/worker-dispatch-state'

export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'completed' | 'failed' | 'blocked'

export type RunRow = {
  id: string
  objective: string
  coordinator_handle: string | null
  coordinator_pane_key: string | null
  /** Bare coordinator session id; cleared chats use their lineage root. */
  coordinator_orca_session_id: string | null
  /** The consumer_generation the id was written at; see currentRunCoordinatorOrcaSessionId. */
  coordinator_orca_session_id_generation: number | null
  consumer_generation: number
  created_at: string
  updated_at: string
}

export type TaskRow = {
  id: string
  run_id: string
  parent_id: string | null
  created_by_terminal_handle: string | null
  created_by_pane_key: string | null
  created_by_process_incarnation: string | null
  created_by_run_generation: number | null
  task_title: string | null
  display_name: string | null
  spec: string
  status: TaskStatus
  deps: string
  result: string | null
  created_at: string
  completed_at: string | null
}

export type DispatchStatus = 'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken'

export type WorkerReportOutcome = 'succeeded' | 'failed'

export type WorkerReportSettlement =
  | { action: 'settled'; outcome: WorkerReportOutcome; duplicate: boolean }
  | {
      action: 'rejected'
      code:
        | 'unknown_task'
        | 'unknown_dispatch'
        | 'task_dispatch_mismatch'
        | 'inactive_dispatch'
        | 'stale_dispatch'
        | 'worker_identity_changed'
        | 'report_conflict'
      reason: string
    }

export type MutationReceiptRow = {
  caller_fingerprint: string
  request_id: string
  method: string
  payload_hash: string
  state: 'pending' | 'completed'
  receipt: string | null
  created_at: string
  updated_at: string
}

export type { WorkerDispatchState } from './worker-dispatch/worker-dispatch-state'

export type WorkerDispatchRow = {
  dispatch_id: string
  runtime_epoch: string | null
  state: WorkerDispatchState
  stage: string
  worktree_id: string | null
  agent_terminal_handle: string | null
  setup_state: string
  effects: string
  residual_resources: string
  start_options: string
  last_error: string | null
  created_at: string
  updated_at: string
}

export type DispatchContextRow = {
  id: string
  run_id: string
  task_id: string
  /** The worker's serialized Cube address [runtime, nativeId]. */
  assignee_handle: string
  /** The Cube openId that was observed when the Task was claimed. */
  process_incarnation: string
  delivery_channel: DispatchWriteChannel
  hist_cursor: number | null
  retry_of_dispatch_id: string | null
  creator_dispatch_id: string | null
  creator_handle: string | null
  status: DispatchStatus
  failure_count: number
  last_failure: string | null
  termination_reason: string | null
  depth: number
  consumer_generation: number
  dispatched_at: string | null
  completed_at: string | null
  created_at: string
  last_heartbeat_at: string | null
  progress_note: string | null
  progress_updated_at: string | null
  report_outcome: WorkerReportOutcome | null
  report_result: string | null
}
