import type { RunRow } from '../orchestration-records'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'

export type RunCoordinatorParams = {
  objective: string
  coordinatorHandle?: string | null
  coordinatorPaneKey?: string | null
  /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
  coordinatorOrcaSessionId?: string | null
}

export function createRun(this: OrchestrationDb, params: RunCoordinatorParams): RunRow {
  const id = generateId('run')
  this.transaction(() => this.insertRunRow(id, params))
  return this.getRun(id) as RunRow
}

/** Writes a Run bound to its coordinator inside the caller's transaction. */
export function insertRunRow(
  this: OrchestrationDb,
  id: string,
  params: RunCoordinatorParams
): void {
  const coordinator = {
    terminalHandle: params.coordinatorHandle ?? null,
    paneKey: params.coordinatorPaneKey ?? null,
    orcaSessionId: params.coordinatorOrcaSessionId ?? null
  }
  this.db
    .prepare(
      `INSERT INTO runs (
         id, objective, coordinator_handle, coordinator_pane_key, coordinator_orca_session_id,
         coordinator_orca_session_id_generation, consumer_generation
       ) VALUES (?, ?, ?, ?, ?, 1, 1)`
    )
    .run(
      id,
      params.objective,
      coordinator.terminalHandle,
      coordinator.paneKey,
      coordinator.orcaSessionId
    )
}

export type RunCreateMethods = {
  createRun: typeof createRun
  insertRunRow: typeof insertRunRow
}

export function attachRunCreate(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createRun,
    insertRunRow
  })
}
