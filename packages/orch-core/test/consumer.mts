import { OrchestrationDb, type RunRow, type TaskRow } from '@loom/orch-core'

const db = new OrchestrationDb(':memory:')
try {
  const run: RunRow = db.createRun({ objective: 'Compile the consumer API' })
  const task: TaskRow = db.transaction(() => db.createTask({ runId: run.id, spec: 'Check Task types' }))
  db.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id)
} finally {
  db.close()
}
