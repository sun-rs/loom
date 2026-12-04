import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch, fixtureCaller, fixturePort, fixtureTarget } from '../root-dispatch-test-fixture'

type DatabaseHarness = {
  db: OrchestrationDb
  dir: string
  path: string
  runId: string
}

const harnesses: DatabaseHarness[] = []

afterEach(() => {
  vi.restoreAllMocks()
  const closed = harnesses.splice(0)
  for (const harness of closed) {
    harness.db.close()
  }
  for (const dir of new Set(closed.map((harness) => harness.dir))) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task/Dispatch concurrency', () => {
  it('reads a concurrent Task result before applying an explicit status correction', () => {
    const first = createDatabase()
    const { runId } = first
    const concurrent = createDatabase(first.path)
    const task = first.db.createTask({
      runId: runId,
      spec: 'concurrent status winner'
    })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let concurrentWon = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!concurrentWon && sql === 'BEGIN IMMEDIATE') {
        concurrentWon = true
        expect(
          concurrent.db.updateTaskStatus(task.id, 'failed', 'concurrent winner')
        ).toMatchObject({ status: 'failed' })
      }
      return exec(sql)
    })

    expect(first.db.updateTaskStatus(task.id, 'completed')).toMatchObject({
      status: 'completed',
      result: 'concurrent winner'
    })
    expect(concurrentWon).toBe(true)
    expect(first.db.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'concurrent winner'
    })
  })

  it('holds the Task status writer reservation through its lifecycle reads', () => {
    const first = createDatabase()
    const { runId } = first
    const concurrent = createDatabase(first.path)
    const task = first.db.createTask({ runId: runId, spec: 'reserved status winner' })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    sqliteFor(concurrent.db).pragma('busy_timeout = 0')
    let concurrentBlocked = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      const result = exec(sql)
      if (!concurrentBlocked && sql === 'BEGIN IMMEDIATE') {
        concurrentBlocked = true
        expect(() => concurrent.db.updateTaskStatus(task.id, 'failed', 'concurrent loser')).toThrow(
          /database is locked/
        )
      }
      return result
    })

    expect(first.db.updateTaskStatus(task.id, 'completed', 'reserved winner')).toMatchObject({
      status: 'completed',
      result: 'reserved winner'
    })
    expect(concurrentBlocked).toBe(true)
    expect(concurrent.db.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'reserved winner'
    })
  })

  it('rolls back Dispatch failure when Task requeue fails', () => {
    const { db, runId } = createDatabase()
    const task = db.createTask({ runId: runId, spec: 'atomic retry failure' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    sqliteFor(db).exec(`
      CREATE TRIGGER reject_task_requeue
      BEFORE UPDATE OF status ON tasks
      WHEN OLD.id = '${task.id}'
      BEGIN
        SELECT RAISE(ABORT, 'forced task requeue failure');
      END;
    `)

    expect(() => db.failDispatch(dispatch.id, 'must roll back')).toThrow(
      'forced task requeue failure'
    )
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      failure_count: 0,
      last_failure: null,
      completed_at: null
    })
  })

  it('does not let stale failure overwrite a completed worker report', () => {
    const first = createDatabase()
    const { runId } = first
    const concurrent = createDatabase(first.path)
    const task = first.db.createTask({
      runId: runId,
      spec: 'worker completion wins'
    })
    const started = first.db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      target: fixtureTarget('term_worker'),
      taskId: task.id,
      startOptions: {}
    })
    first.db.markWorkerDispatchReady(started.dispatch.id)
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let completionWon = false
    vi.spyOn(sqlite, 'exec').mockImplementation((sql) => {
      if (!completionWon && sql === 'BEGIN IMMEDIATE') {
        completionWon = true
        expect(
          concurrent.db.settleWorkerReport({
            taskId: task.id,
            dispatchId: started.dispatch.id,
            outcome: 'succeeded',
            result: 'completed concurrently',
            callerEvidence: fixtureCaller
          })
        ).toMatchObject({ action: 'settled', duplicate: false })
      }
      return exec(sql)
    })

    expect(
      first.db.failDispatch(started.dispatch.id, 'stale failure', { workerProcessExited: true })
    ).toMatchObject({
      status: 'completed',
      failure_count: 0
    })
    expect(completionWon).toBe(true)
    expect(first.db.getTask(task.id)).toMatchObject({
      status: 'completed',
      result: 'completed concurrently'
    })
    expect(first.db.getWorkerDispatch(started.dispatch.id)?.state).toBe('succeeded')
    expect(first.db.getDispatchContextById(started.dispatch.id)).toMatchObject({
      status: 'completed',
      last_failure: null
    })
  })

  it('keeps nested dispatch failure atomic with its caller transaction', () => {
    const { db, runId } = createDatabase()
    const task = db.createTask({
      runId: runId,
      spec: 'nested atomic failure'
    })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const sqlite = sqliteFor(db)

    sqlite.exec('BEGIN IMMEDIATE')
    expect(db.failDispatch(dispatch.id, 'nested failure')).toMatchObject({ status: 'failed' })
    expect(sqlite.isTransaction).toBe(true)
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    sqlite.exec('ROLLBACK')

    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      failure_count: 0,
      last_failure: null
    })
  })

  it.each([true, false])('serializes claims for the same Task or session (same Task: %s)', sameTask => {
    const first = createDatabase()
    const concurrent = createDatabase(first.path)
    const winningTask = first.db.createTask({ runId: first.runId, spec: 'winning worker' })
    const losingTask = sameTask ? winningTask : first.db.createTask({ runId: first.runId, spec: 'losing worker' })
    const sqlite = sqliteFor(first.db)
    const exec = sqlite.exec.bind(sqlite)
    let winner: ReturnType<typeof createRootDispatch> | undefined
    vi.spyOn(sqlite, 'exec').mockImplementation(sql => {
      if (!winner && sql === 'BEGIN IMMEDIATE') {
        winner = createRootDispatch(concurrent.db, winningTask.id, 'session')
      }
      return exec(sql)
    })

    expect(() => createRootDispatch(first.db, losingTask.id, sameTask ? 'other' : 'session')).toThrow(
      sameTask ? /only a ready Task can start/ : /Session already has active Dispatch/
    )
    expect(first.db.getDispatchContext(winningTask.id)).toMatchObject({ id: winner?.id })
    if (!sameTask) expect(first.db.getTask(losingTask.id)?.status).toBe('ready')
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM dispatch_contexts').get()).toEqual({ count: 1 })
  })

})

function createDatabase(path?: string): DatabaseHarness {
  const previous = path ? harnesses.find((harness) => harness.path === path) : undefined
  const ownedDir = previous?.dir ?? mkdtempSync(join(tmpdir(), 'orca-task-dispatch-races-'))
  const dbPath = path ?? join(ownedDir, 'orchestration.db')
  const db = new OrchestrationDb(dbPath, fixturePort)
  const runId = previous?.runId ?? db.createRun({ objective: 'Test Run' }).id
  const harness = { db, dir: ownedDir, path: dbPath, runId }
  harnesses.push(harness)
  return harness
}

function sqliteFor(db: OrchestrationDb): Database.Database {
  return (db as unknown as { db: Database.Database }).db
}
