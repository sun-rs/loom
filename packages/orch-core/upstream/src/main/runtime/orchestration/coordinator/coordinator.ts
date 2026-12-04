import type { OrchestrationDb } from '../db/orchestration-db'
import type { CoordinatorRuntime } from './coordinator-runtime-contract'
import { evaluateDagConvergence, type DagConvergence } from './coordinator-dag-convergence'
import { dispatchTaskToWorker, listAvailableWorkers } from './dispatch/coordinator-task-dispatch'
import type { DispatchContextRow } from '../db/orchestration-records'

const MAX_CONCURRENT_DEFAULT = 4

export type CoordinatorOptions = {
  maxConcurrent?: number
}

export class Coordinator {
  private readonly maxConcurrent: number

  constructor(
    private readonly db: OrchestrationDb,
    private readonly runtime: CoordinatorRuntime,
    options: CoordinatorOptions = {}
  ) {
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_DEFAULT
    if (!Number.isSafeInteger(this.maxConcurrent) || this.maxConcurrent < 1) {
      throw new RangeError('maxConcurrent must be a positive integer')
    }
  }

  /** Optionally limit new claims to the specified task's first attempt. */
  async tick(runId: string, firstTaskId?: string): Promise<DagConvergence> {
    this.db.requireRun(runId)
    await this.reconcileExitedWorkers(runId)
    await this.dispatchReadyTasks(runId, firstTaskId)
    return evaluateDagConvergence(this.db, runId, this.runtime.onLog ?? (() => {}))
  }

  private async reconcileExitedWorkers(runId: string): Promise<void> {
    const active = this.db.db.prepare(
      "SELECT * FROM dispatch_contexts WHERE run_id = ? AND status IN ('pending', 'dispatched')"
    ).all(runId) as DispatchContextRow[]
    for (const dispatch of active) {
      const reason = await this.runtime.workerExitReason(dispatch)
      if (reason !== undefined) {
        await this.runtime.releaseWorker(dispatch)
        this.db.failDispatch(dispatch.id, reason, { workerProcessExited: true })
      }
    }
  }

  private async dispatchReadyTasks(runId: string, firstTaskId?: string): Promise<void> {
    const readyTasks = this.db.listTasks({ runId, ready: true }).filter(task => firstTaskId === undefined || task.id === firstTaskId)
    if (readyTasks.length === 0 || !this.hasSlot(runId)) {
      return
    }

    if (this.runtime.createWorker && readyTasks.every(task => listAvailableWorkers(this.db, this.runtime, runId, task.id).length === 0)) {
      // Create at most one session per tick. A fresh census must see it bound before use.
      await this.runtime.createWorker(runId)
    }

    for (const task of readyTasks) {
      const claimed = this.db.transaction(() => {
        if (!this.hasSlot(runId) || this.db.getTask(task.id)?.status !== 'ready') return
        if (firstTaskId !== undefined && this.db.getDispatchContext(task.id)) return
        const deps: string[] = JSON.parse(task.deps)
        if (!deps.every((id) => {
          const dependency = this.db.getTask(id)
          return dependency?.run_id === runId && dependency.status === 'completed'
        })) return
        const gates = this.db.listGates({ taskId: task.id })
        if (gates.some((gate) => gate.status === 'pending')) return
        const [target] = listAvailableWorkers(this.db, this.runtime, runId, task.id)
        if (!target) return
        const inputId = crypto.randomUUID()
        const { dispatch } = this.db.createStartingWorkerDispatch({
          taskId: task.id, target, creator: { kind: 'system' }, maxDepth: 1, startOptions: { inputId }
        })
        return { dispatch, task, target, inputId, gate: gates.findLast((gate) => gate.status === 'resolved') }
      })
      if (claimed) await dispatchTaskToWorker(this.db, this.runtime, claimed)
    }
  }

  private hasSlot(runId: string): boolean {
    // Unknown starts stay pending even though the Task is blocked.
    const row = this.db.db.prepare(
      "SELECT COUNT(*) AS count FROM dispatch_contexts WHERE run_id = ? AND status IN ('pending', 'dispatched')"
    ).get(runId) as { count: number }
    return row.count < this.maxConcurrent
  }
}
