import type { DispatchSessionKey } from '../db/dispatch-context/dispatch-session-port'
import type { DecisionGateRow, DispatchContextRow, TaskRow } from '../db/orchestration-records'

export type WorkerStart = Readonly<{
  inputId: string
  dispatch: Readonly<DispatchContextRow>
  task: Readonly<TaskRow>
  target: Readonly<DispatchSessionKey>
  gate?: Readonly<DecisionGateRow>
}>

export type CoordinatorRuntime = {
  /** Use orch-session's census of bound, writable observations. */
  candidates(): readonly Readonly<{ key: DispatchSessionKey }>[]
  permitsWorker(runId: string, target: Readonly<DispatchSessionKey>, taskId?: string): boolean
  /** Optionally open a worker and admit its exact observation through the trusted roster. */
  createWorker?(runId: string): Promise<void>
  /** Submit with the reserved inputId; refusal requires proof of zero writes. */
  startWorker(start: WorkerStart): Promise<'accepted' | 'refused' | 'unknown'>
  /** Return a reason only when State or Hist proves the recorded openId's process exited. */
  workerExitReason(dispatch: Readonly<DispatchContextRow>): Promise<string | undefined>
  /** Idempotently release resources for that exited observation. */
  releaseWorker(dispatch: Readonly<DispatchContextRow>): Promise<void>
  onLog?(message: string): void
}
