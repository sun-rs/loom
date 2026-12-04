import { Coordinator, OrchestrationDb, type CoordinatorRuntime, type RunRow, type TaskRow } from '@loom/orch-core'

const runtime: CoordinatorRuntime = {
  candidates: () => [],
  permitsWorker: () => true,
  startWorker: async () => 'unknown',
  workerExitReason: async () => undefined,
  releaseWorker: async () => {}
}

const db = new OrchestrationDb(':memory:')
try {
  const run: RunRow = db.createRun({ objective: 'Compile the consumer API' })
  const task: TaskRow = db.transaction(() => db.createTask({ runId: run.id, spec: 'Check Task types' }))
  db.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id)
  await new Coordinator(db, runtime).tick(run.id)
} finally {
  db.close()
}
