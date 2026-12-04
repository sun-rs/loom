import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchSessionAddress } from '../../db/dispatch-context/dispatch-session-port'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import type { CoordinatorRuntime, WorkerStart } from '../coordinator-runtime-contract'

export function listAvailableWorkers(
  db: OrchestrationDb,
  runtime: CoordinatorRuntime,
  runId: string
) {
  const run = db.getRunRaw(runId)
  const coordinator = run && currentRunCoordinatorOrcaSessionId(run)
  // The dispatch lock enforces correctness; filtering skips busy or disconnected observations.
  return runtime.candidates().flatMap(({ key }) => {
    const address = dispatchSessionAddress(key)
    if (
      !key.openId || address === coordinator || db.findActiveDispatchForAssignee(address) ||
      !runtime.permitsWorker(runId, key)
    ) return []
    const observation = db.sessions?.resolveTarget(key, { openId: key.openId })
    return observation?.kind === 'live' && db.sessions?.writer(observation.target) ? [key] : []
  })
}

export async function dispatchTaskToWorker(
  db: OrchestrationDb,
  runtime: CoordinatorRuntime,
  start: WorkerStart
): Promise<void> {
  const { dispatch } = start
  // Any unclassified exception could have happened after the input was accepted.
  let result: Awaited<ReturnType<CoordinatorRuntime['startWorker']>>
  try {
    result = await runtime.startWorker(start)
  } catch {
    result = 'unknown'
  }
  db.transaction(() => {
    if (db.getWorkerDispatch(dispatch.id)?.state !== 'starting') return
    if (result === 'accepted') {
      db.markWorkerDispatchReady(dispatch.id)
    } else if (result === 'refused') {
      db.failWorkerStart(dispatch.id, 'input_refused', 'Worker input was refused')
      if (db.getDispatchContextById(dispatch.id)?.status === 'failed') {
        db.updateTaskStatus(dispatch.task_id, 'ready')
      }
    } else {
      db.markWorkerStartUnknown(dispatch.id, 'input_unknown', 'Worker input acceptance is unknown')
    }
  })
}
