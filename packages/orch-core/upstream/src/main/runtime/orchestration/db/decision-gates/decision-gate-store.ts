import type { DecisionGateRow, GateStatus } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { settleActiveDispatchesForTask } from '../dispatch-context/dispatch-completion'

export function createGate(
  this: OrchestrationDb,
  gate: {
    taskId: string
    question: string
    options?: string[]
    consumer?: { runId: string; consumerGeneration: number }
  }
): DecisionGateRow {
  return this.transaction(() => {
    const task = this.getTask(gate.taskId)
    if (!task) {
      throw new OrchestrationError(
        'lifecycle_not_found',
        `Task ${gate.taskId} was not found while creating a decision gate.`,
        { taskId: gate.taskId }
      )
    }
    const runId = task.run_id
    this.requireRun(runId)
    if (gate.consumer) {
      requireGateConsumer(this, runId, gate.consumer)
    }
    const activeWorker = this.db
      .prepare(
        `SELECT active.id
         FROM dispatch_contexts active
         JOIN worker_dispatches worker ON worker.dispatch_id = active.id
         WHERE active.task_id = ? AND active.status IN ('pending', 'dispatched')
           AND worker.state NOT IN ('failed', 'succeeded', 'stopped', 'abandoned')
         ORDER BY active.rowid DESC LIMIT 1`
      )
      .get(gate.taskId) as { id: string } | undefined
    if (activeWorker) {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${gate.taskId} cannot open a gate while supervised Dispatch ${activeWorker.id} is active; stop or settle its worker first.`,
        { taskId: gate.taskId, dispatchId: activeWorker.id }
      )
    }
    if (task.status === 'completed' || task.status === 'failed') {
      throw new OrchestrationError(
        'task_not_startable',
        `Task ${task.id} must be awaiting work to open a decision gate.`,
        { taskId: task.id }
      )
    }
    const id = generateId('gate')
    const optionsJson = JSON.stringify(gate.options ?? [])
    this.db
      .prepare(
        'INSERT INTO decision_gates (id, run_id, task_id, question, options) VALUES (?, ?, ?, ?, ?)'
      )
      .run(id, runId, gate.taskId, gate.question, optionsJson)
    settleActiveDispatchesForTask(this, gate.taskId, 'completed')
    transitionLifecycleWithDb(this.db, {
      entity: 'task',
      id: gate.taskId,
      from: task.status,
      to: 'blocked'
    })
    return this.getGate(id)!
  })
}

export function resolveGate(
  this: OrchestrationDb,
  gateId: string,
  resolution: string,
  consumer?: { runId: string; consumerGeneration: number }
): DecisionGateRow | undefined {
  return this.transaction(() => {
    const current = this.getGate(gateId)
    if (current && consumer) {
      requireGateConsumer(this, current.run_id, consumer)
    }
    // First answer wins: only a pending gate is claimed, and replaying the stored answer is a no-op.
    const claimed = this.db
      .prepare(
        "UPDATE decision_gates SET status = 'resolved', resolution = ?, resolved_at = datetime('now') WHERE id = ? AND status = 'pending'"
      )
      .run(resolution, gateId)
    const gate = this.getGate(gateId)
    if (gate && claimed.changes === 1) {
      const task = this.getTask(gate.task_id)!
      if (task.status === 'blocked' && this.listGates({ taskId: task.id, status: 'pending' }).length === 0) {
        const dependencies: string[] = JSON.parse(task.deps)
        const ready = dependencies.every((id) => this.getTask(id)?.status === 'completed')
        this.updateTaskStatus(task.id, ready ? 'ready' : 'pending')
      }
    } else if (gate && !(gate.status === 'resolved' && gate.resolution === resolution)) {
      throw new OrchestrationError(
        'answer_conflict',
        `Gate ${gateId} is already ${gate.status}${gate.resolution ? ` with resolution: ${gate.resolution}` : ''}`,
        { gateId, status: gate.status, resolution: gate.resolution }
      )
    }
    return gate
  })
}

function requireGateConsumer(
  db: OrchestrationDb,
  runId: string,
  consumer: { runId: string; consumerGeneration: number }
): void {
  if (consumer.runId !== runId) {
    throw new OrchestrationError('consumer_fenced', 'This gate belongs to another Run.')
  }
  db.requireCurrentConsumer(runId, consumer.consumerGeneration)
}

export function timeoutGate(this: OrchestrationDb, gateId: string): DecisionGateRow | undefined {
  this.db
    .prepare(
      // A late timeout must not overwrite an already resolved gate.
      "UPDATE decision_gates SET status = 'timeout', resolved_at = datetime('now') WHERE id = ? AND status = 'pending'"
    )
    .run(gateId)
  return this.db.prepare('SELECT * FROM decision_gates WHERE id = ?').get(gateId) as
    | DecisionGateRow
    | undefined
}

export function listGates(
  this: OrchestrationDb,
  filter?: { taskId?: string; status?: GateStatus }
): DecisionGateRow[] {
  if (filter?.taskId && filter?.status) {
    return this.db
      .prepare('SELECT * FROM decision_gates WHERE task_id = ? AND status = ? ORDER BY created_at')
      .all(filter.taskId, filter.status) as DecisionGateRow[]
  }
  if (filter?.taskId) {
    return this.db
      .prepare('SELECT * FROM decision_gates WHERE task_id = ? ORDER BY created_at')
      .all(filter.taskId) as DecisionGateRow[]
  }
  if (filter?.status) {
    return this.db
      .prepare('SELECT * FROM decision_gates WHERE status = ? ORDER BY created_at')
      .all(filter.status) as DecisionGateRow[]
  }
  return this.db
    .prepare('SELECT * FROM decision_gates ORDER BY created_at')
    .all() as DecisionGateRow[]
}

export function getGate(this: OrchestrationDb, id: string): DecisionGateRow | undefined {
  return this.db.prepare('SELECT * FROM decision_gates WHERE id = ?').get(id) as
    | DecisionGateRow
    | undefined
}

export type DecisionGateStoreMethods = {
  createGate: typeof createGate
  resolveGate: typeof resolveGate
  timeoutGate: typeof timeoutGate
  listGates: typeof listGates
  getGate: typeof getGate
}

export function attachDecisionGateStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createGate,
    resolveGate,
    timeoutGate,
    listGates,
    getGate
  })
}
