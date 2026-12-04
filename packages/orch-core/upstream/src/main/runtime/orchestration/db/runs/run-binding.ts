import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import { runBoundToCoordinator } from '../../addressing/orchestration-caller-identity'
import type { RunRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { currentRunCoordinatorOrcaSessionId } from './run-coordinator-orca-session'
import type { RunCoordinatorParams } from './run-create'

export function bindRun(
  this: OrchestrationDb,
  params: Omit<RunCoordinatorParams, 'objective'> & { runId: string }
): RunRow | undefined {
  const coordinator = {
    terminalHandle: params.coordinatorHandle ?? null,
    paneKey: params.coordinatorPaneKey ?? null,
    orcaSessionId: params.coordinatorOrcaSessionId ?? null
  }
  return this.transaction(() => {
    const run = this.getRunRaw(params.runId)
    if (!run) {
      return undefined
    }
    for (const previous of this.runsBoundToCoordinator(coordinator)) {
      if (previous.id !== run.id) {
        this.db.prepare(
          `UPDATE runs
           SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = NULL,
               coordinator_orca_session_id_generation = NULL,
               consumer_generation = consumer_generation + 1,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(previous.id)
        dropReaderlessRunQuestions(this, previous.id)
        this.fenceUnacknowledgedMailboxDeliveries(previous.id, `run:${previous.id}`)
      }
    }
    const sameBinding =
      (run.coordinator_pane_key === coordinator.paneKey &&
        currentRunCoordinatorOrcaSessionId(run) === coordinator.orcaSessionId) ||
      runBoundToCoordinator(run, coordinator)
    if (!sameBinding || run.coordinator_handle !== coordinator.terminalHandle) {
      this.db.prepare(
        `UPDATE runs
           SET coordinator_handle = ?, coordinator_pane_key = ?, coordinator_orca_session_id = ?,
               coordinator_orca_session_id_generation = consumer_generation + 1,
               consumer_generation = consumer_generation + 1,
               updated_at = datetime('now')
           WHERE id = ?`
      ).run(coordinator.terminalHandle, coordinator.paneKey, coordinator.orcaSessionId, run.id)
      dropReaderlessRunQuestions(this, run.id)
      this.fenceUnacknowledgedMailboxDeliveries(run.id, `run:${run.id}`)
    } else if (currentRunCoordinatorOrcaSessionId(run) !== coordinator.orcaSessionId) {
      // The pane is still the same consumer when a session id is supplied later.
      this.db.prepare(
        `UPDATE runs SET coordinator_orca_session_id = ?,
           coordinator_orca_session_id_generation = consumer_generation
         WHERE id = ?`
      ).run(coordinator.orcaSessionId, run.id)
    }
    noteQuestionEdge(this, { kind: 'mailbox', mailbox: `run:${run.id}` })
    return this.getRun(run.id)
  })
}

export type RunBindingMethods = {
  bindRun: typeof bindRun
}

export function attachRunBinding(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    bindRun
  })
}
