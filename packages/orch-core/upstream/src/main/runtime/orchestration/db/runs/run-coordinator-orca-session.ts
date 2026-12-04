import type { RunRow } from '../orchestration-records'

type RunCoordinatorOrcaSessionFields = Pick<
  RunRow,
  'coordinator_orca_session_id' | 'coordinator_orca_session_id_generation' | 'consumer_generation'
>

/** Count a coordinator session id only at its stamped consumer generation; older writers bump generation without clearing it. */
export function currentRunCoordinatorOrcaSessionId(
  run: RunCoordinatorOrcaSessionFields
): string | null {
  return run.coordinator_orca_session_id_generation === run.consumer_generation
    ? run.coordinator_orca_session_id
    : null
}

export function runOwnsCoordinatorAddress(run: RunCoordinatorOrcaSessionFields & Pick<RunRow, 'coordinator_handle'>, address: string): boolean {
  return run.coordinator_handle === address || currentRunCoordinatorOrcaSessionId(run) === address
}

/** The same rule in SQL, for a `runs` row named `row` (a table name, alias, or `NEW`). */
export function currentRunCoordinatorOrcaSessionIdSql(row: string): string {
  return `(CASE WHEN ${row}.coordinator_orca_session_id_generation = ${row}.consumer_generation
    THEN ${row}.coordinator_orca_session_id END)`
}
