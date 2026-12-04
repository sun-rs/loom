import type { RunRow } from '../db/orchestration-records'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import { currentRunCoordinatorOrcaSessionId } from '../db/runs/run-coordinator-orca-session'

/** The part of a caller a Run binding stores and matches. */
export type OrchestrationCoordinatorKey = {
  terminalHandle: string | null
  paneKey: string | null
  orcaSessionId: string | null
}

export function runBoundToCoordinator(
  run: Pick<
    RunRow,
    | 'coordinator_pane_key'
    | 'coordinator_orca_session_id'
    | 'coordinator_orca_session_id_generation'
    | 'consumer_generation'
  >,
  caller: OrchestrationCoordinatorKey
): boolean {
  if (
    caller.paneKey !== null &&
    run.coordinator_pane_key !== null &&
    isEquivalentPaneKey(run.coordinator_pane_key, caller.paneKey)
  ) {
    return true
  }
  return (
    caller.orcaSessionId !== null &&
    currentRunCoordinatorOrcaSessionId(run) === caller.orcaSessionId
  )
}
