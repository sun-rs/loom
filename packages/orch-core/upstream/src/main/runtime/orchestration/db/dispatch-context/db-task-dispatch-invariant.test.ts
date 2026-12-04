import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch, fixturePort, fixtureTarget } from '../root-dispatch-test-fixture'

type DatabaseHarness = {
  db: OrchestrationDb
  dir: string
  path: string
  runId: string
}

const harnesses: DatabaseHarness[] = []

afterEach(() => {
  const closed = harnesses.splice(0)
  for (const harness of closed) {
    harness.db.close()
  }
  for (const dir of new Set(closed.map((harness) => harness.dir))) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task/Dispatch invariant transactions', () => {
  it.each(['failed', 'completed', 'blocked'] as const)(
    'allows a dependency-blocked pending Task to become %s',
    (status) => {
      const { db, runId } = createDatabase()
      const dependency = db.createTask({ runId: runId, spec: 'unresolved dependency' })
      const task = db.createTask({
        runId: runId,
        spec: 'manual resolution',
        deps: [dependency.id]
      })
      const dependent = db.createTask({
        runId: runId,
        spec: 'downstream work',
        deps: [task.id]
      })

      expect(task.status).toBe('pending')
      const updated = db.updateTaskStatus(task.id, status, 'manual resolution')

      expect(updated?.status).toBe(status)
      expect(db.getTask(task.id)?.status).toBe(status)
      expect(db.getTask(dependent.id)?.status).toBe(status === 'completed' ? 'ready' : 'pending')
    }
  )

  it.each(['completed', 'failed'] as const)(
    'rolls back a %s Task when Dispatch settlement fails',
    (status) => {
      const { db, runId } = createDatabase()
      const task = db.createTask({ runId: runId, spec: 'atomic work' })
      const dependent = db.createTask({
        runId: runId,
        spec: 'dependent work',
        deps: [task.id]
      })
      const dispatch = createRootDispatch(db, task.id, 'term_worker')
      sqliteFor(db).exec(`
        CREATE TRIGGER reject_dispatch_settlement
        BEFORE UPDATE OF status ON dispatch_contexts
        WHEN OLD.id = '${dispatch.id}'
        BEGIN
          SELECT RAISE(ABORT, 'forced dispatch settlement failure');
        END;
      `)

      expect(() => db.updateTaskStatus(task.id, status, 'must roll back')).toThrow(
        'forced dispatch settlement failure'
      )
      expect(db.getTask(task.id)).toMatchObject({
        status: 'dispatched',
        result: null,
        completed_at: null
      })
      expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
        status: 'dispatched',
        completed_at: null
      })
      expect(db.getTask(dependent.id)?.status).toBe('pending')
    }
  )

  it('does not commit a caller-owned transaction', () => {
    const { db, runId } = createDatabase()
    const task = db.createTask({
      runId: runId,
      spec: 'outer transaction work'
    })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const sqlite = sqliteFor(db)

    sqlite.exec('BEGIN IMMEDIATE')
    db.updateTaskStatus(task.id, 'failed', 'inside outer transaction')
    expect(db.getTask(task.id)?.status).toBe('failed')
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    sqlite.exec('ROLLBACK')

    expect(db.getTask(task.id)).toMatchObject({
      status: 'dispatched',
      result: null,
      completed_at: null
    })
    expect(db.getDispatchContextById(dispatch.id)).toMatchObject({
      status: 'dispatched',
      completed_at: null
    })
  })

  it('keeps Dispatch creation inside a caller-owned transaction', () => {
    const { db, runId } = createDatabase()
    const task = db.createTask({
      runId: runId,
      spec: 'outer transaction dispatch'
    })
    const sqlite = sqliteFor(db)

    sqlite.exec('BEGIN IMMEDIATE')
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    sqlite.exec('ROLLBACK')

    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(db.getDispatchContextById(dispatch.id)).toBeUndefined()
  })

  it.each(['pending', 'ready', 'blocked'] as const)(
    'rejects moving a Task to %s while a Dispatch remains active',
    (status) => {
      const { db, runId } = createDatabase()
      const task = db.createTask({
        runId: runId,
        spec: 'guarded work'
      })
      const dispatch = createRootDispatch(db, task.id, 'term_worker')

      expect(() => db.updateTaskStatus(task.id, status, 'must not persist')).toThrowError(
        expect.objectContaining({
          code: 'task_not_startable',
          data: { taskId: task.id, dispatchId: dispatch.id }
        })
      )
      expect(db.getTask(task.id)).toMatchObject({ status: 'dispatched', result: null })
      expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
    }
  )

  it('rejects moving a Task to dispatched without an active Dispatch', () => {
    const { db, runId } = createDatabase()
    const task = db.createTask({
      runId: runId,
      spec: 'unassigned work'
    })

    expect(() => db.updateTaskStatus(task.id, 'dispatched')).toThrowError(
      expect.objectContaining({
        code: 'task_not_startable',
        data: { taskId: task.id }
      })
    )
    expect(db.getTask(task.id)?.status).toBe('ready')
  })

  it('rejects worker authority when another Dispatch owns the session', () => {
    const { db, runId } = createDatabase()
    const ownerTask = db.createTask({ runId, spec: 'current session owner' })
    const owner = createRootDispatch(db, ownerTask.id, 'term_owner')
    const workerTask = db.createTask({ runId, spec: 'competing supervised worker' })

    expect(() => db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      target: fixtureTarget('term_owner'),
      taskId: workerTask.id,
      startOptions: {}
    })).toThrow(`Session already has active Dispatch ${owner.id}.`)
    expect(db.getDispatchContext(workerTask.id)).toBeUndefined()
    expect(db.getTask(workerTask.id)?.status).toBe('ready')
  })

  it.each(['completed', 'failed'] as const)(
    'rejects a %s Task update while its supervised worker remains active',
    (status) => {
      const { db, runId } = createDatabase()
      const task = db.createTask({
        runId: runId,
        spec: 'supervised lifecycle'
      })
      const started = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        target: fixtureTarget('term_worker'),
        taskId: task.id,
        startOptions: {}
      })

      expect(() => db.updateTaskStatus(task.id, status, 'must not persist')).toThrowError(
        expect.objectContaining({
          code: 'task_not_startable',
          data: { taskId: task.id, dispatchId: started.dispatch.id }
        })
      )
      expect(db.getTask(task.id)).toMatchObject({
        status: 'dispatched',
        result: null,
        completed_at: null
      })
      expect(db.getDispatchContextById(started.dispatch.id)).toMatchObject({
        status: 'pending',
        completed_at: null
      })
      expect(db.getWorkerDispatch(started.dispatch.id)?.state).toBe('starting')
    }
  )


})

function createDatabase(path?: string): DatabaseHarness {
  const previous = path ? harnesses.find((harness) => harness.path === path) : undefined
  const ownedDir = previous?.dir ?? mkdtempSync(join(tmpdir(), 'orca-task-dispatch-db-'))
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
