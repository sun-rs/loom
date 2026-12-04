import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { OrchestrationDb, OrchestrationError } from '@loom/orch-core'

function temporaryDatabasePath(t) {
  const directory = mkdtempSync(join(tmpdir(), 'loom-orch-core-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'orch.sqlite')
}

test('invariant [persistence] migrations install the local v4 schema and reopen committed data', t => {
  const path = temporaryDatabasePath(t)
  const first = new OrchestrationDb(path)
  let task
  try {
    const run = first.createRun({ objective: 'Reopen this Run' })
    task = first.createTask({ runId: run.id, id: 'review', spec: 'Review results' })
    first.updateTaskStatus(task.id, 'completed', 'Accepted')
    assert.equal(first.db.pragma('journal_mode', { simple: true }), 'wal')
    assert.equal(first.db.pragma('user_version', { simple: true }), 4)
    assert.deepEqual(first.db.prepare(
      "SELECT name FROM sqlite_schema WHERE type IN ('table', 'trigger') ORDER BY name"
    ).all().map(row => row.name), [
      'decision_gates', 'deliveries', 'dispatch_contexts', 'dispatch_failure_facts', 'messages',
      'mutation_caller_identities', 'mutation_receipt_ledger', 'mutation_receipts',
      'mutation_receipts_count_delete', 'mutation_receipts_count_insert',
      'orch_event_circuit', 'orch_event_claim', 'orch_event_fail', 'orch_event_gate_end', 'orch_event_gate_open',
      'orch_event_mail_queue', 'orch_event_progress',
      'orch_event_question_end', 'orch_event_question_open', 'orch_event_settle', 'orch_event_start', 'orch_events',
      'question_dispatch_links',
      'question_threads', 'runs', 'sqlite_sequence', 'structured_mail_sends', 'tasks',
      'trg_deliveries_one_outstanding', 'trg_tasks_pending_gate', 'worker_dispatches'
    ])
  } finally {
    first.close()
  }

  if (process.platform !== 'win32') chmodSync(path, 0o644)
  const reopened = new OrchestrationDb(path)
  try {
    assert.equal(reopened.getRun(task.run_id).consumer_generation, 1)
    assert.equal(reopened.getTask(task.id).result, 'Accepted')
    assert.deepEqual(reopened.listTasks({ runId: task.run_id }).map(row => row.id), [task.id])
    if (process.platform !== 'win32') {
      for (const file of [path, `${path}-wal`, `${path}-shm`]) {
        assert.equal(statSync(file).mode & 0o777, 0o600)
      }
    }
  } finally {
    reopened.close()
  }
})

test('a v2 mailbox keeps its message and existing reservation when v3 adds transport evidence', t => {
  const path = temporaryDatabasePath(t)
  const old = new OrchestrationDb(path)
  const run = old.createRun({ objective: 'v2 mailbox' })
  const mailbox = `run:${run.id}`
  old.insertMessage({ id: 'v2', runId: run.id, from: 'worker', to: mailbox, subject: 'Stored' })
  const reservation = { mailbox_handle: mailbox, message_id: 'v2', session_id: 'coordinator', operation_id: 'v2-op', minted_at_ms: 1 }
  old.reserveStructuredMailSend(reservation)
  const triggers = old.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name GLOB 'orch_event_*'").all()
  for (const { name } of triggers) old.db.exec(`DROP TRIGGER "${name}"`)
  old.db.exec(`ALTER TABLE structured_mail_sends DROP COLUMN binding;
    ALTER TABLE dispatch_contexts DROP COLUMN native_instance; DROP TABLE orch_events; PRAGMA user_version = 2`)
  old.close()

  const db = new OrchestrationDb(path)
  try {
    assert.deepEqual(db.getStructuredMailSend(mailbox, 'v2'), reservation)
    assert.equal(db.getMessageById('v2').subject, 'Stored')
    assert.deepEqual(db.events.read(), [])
  } finally { db.close() }
})

test('invariant [persistence] failed migration rolls back DDL and leaves the old version', t => {
  const path = temporaryDatabasePath(t)
  const fixture = new DatabaseSync(path)
  fixture.exec("CREATE TABLE tasks(payload); INSERT INTO tasks VALUES ('original')")
  fixture.close()

  assert.throws(() => new OrchestrationDb(path), /table tasks already exists/)
  const check = new DatabaseSync(path)
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 0)
    assert.equal(check.prepare('SELECT payload FROM tasks').get().payload, 'original')
    assert.equal(check.prepare("SELECT name FROM sqlite_schema WHERE name = 'runs'").get(), undefined)
    check.exec('DROP TABLE tasks; PRAGMA user_version = 5')
  } finally {
    check.close()
  }
  assert.throws(() => new OrchestrationDb(path), /Unsupported orch-core schema version: 5/)
})

test('invariant [persistence] nested writes roll back to their savepoint and the outer write owns commit', () => {
  const db = new OrchestrationDb(':memory:')
  const other = new OrchestrationDb(':memory:')
  try {
    let savedRunId
    db.transaction(() => {
      const run = db.createRun({ objective: 'Outer batch' })
      savedRunId = run.id
      assert.throws(() => db.transaction(() => {
        db.createTask({ runId: run.id, id: 'nested', spec: 'Rollback' })
        throw new Error('abort nested')
      }), /abort nested/)
      assert.equal(db.getTask('nested'), undefined)
      db.createTask({ runId: run.id, id: 'kept', spec: 'Commit' })
    })
    assert.equal(db.getTask('kept').run_id, savedRunId)
    assert.equal(other.getRun(savedRunId), undefined)

    assert.throws(() => db.transaction(() => {
      db.updateTaskStatus('kept', 'completed')
      db.createRun({ objective: 'Rollback both mutations' })
      throw new Error('abort outer')
    }), /abort outer/)
    assert.equal(db.getTask('kept').status, 'ready')
    assert.deepEqual(db.listRuns().runs.map(run => run.id), [savedRunId])

    assert.throws(() => db.transaction(async () => {
      assert.fail('async callback executed')
    }), /must be synchronous/)
    assert.equal(db.db.isTransaction, false)
  } finally {
    other.close()
    db.close()
  }
})

test('Run binding fences the previous generation across file connections', t => {
  const path = temporaryDatabasePath(t)
  const writer = new OrchestrationDb(path)
  const reader = new OrchestrationDb(path)
  try {
    const pane = 'tab-old:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const binding = { coordinatorHandle: 'term-1', coordinatorPaneKey: pane }
    const first = writer.createRun({ objective: 'First Run', ...binding })
    const second = writer.createRun({ objective: 'Second Run' })
    assert.equal(reader.getCurrentRunForPane(
      'tab-new:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    ).id, first.id)

    const bound = writer.bindRun({ runId: second.id, ...binding })
    assert.equal(bound.consumer_generation, second.consumer_generation + 1)
    assert.equal(reader.getRun(first.id).coordinator_pane_key, null)
    assert.throws(() => reader.requireCurrentConsumer(first.id, first.consumer_generation),
      { name: 'OrchestrationError', code: 'consumer_fenced' })
    assert.equal(reader.requireCurrentConsumer(second.id, bound.consumer_generation).id, second.id)
    assert.equal(writer.bindRun({ runId: second.id, ...binding }).consumer_generation,
      bound.consumer_generation)

    const structured = writer.bindRun({ runId: second.id, coordinatorOrcaSessionId: 'session-1' })
    assert.equal(structured.coordinator_orca_session_id_generation, structured.consumer_generation)
    assert.equal(structured.consumer_generation, bound.consumer_generation + 1)
    const released = writer.bindRun({ runId: second.id })
    assert.equal(released.coordinator_orca_session_id, null)
    assert.equal(released.consumer_generation, structured.consumer_generation + 1)
  } finally {
    reader.close()
    writer.close()
  }
})

test('Task creation and dependency promotion stay within their Run', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { id: runId } = db.createRun({ objective: 'Build' })
    const { id: otherRunId } = db.createRun({ objective: 'Publish' })
    const first = db.createTask({ runId, id: '', spec: 'Compile' })
    const second = db.createTask({ runId, spec: 'Check' })
    const joined = db.createTask({
      runId, parentId: first.id, spec: 'Package', deps: [first.id, second.id]
    })
    const downstream = db.createTask({ runId, spec: 'Verify package', deps: [joined.id] })
    const unrelated = db.createTask({ runId: otherRunId, spec: 'Publish' })

    assert.throws(() => db.createTask({ runId: otherRunId, spec: 'Wrong parent', parentId: first.id }),
      /Parent task .* must belong to run/)
    assert.throws(() => db.createTask({ runId: otherRunId, spec: 'Wrong dependency', deps: [first.id] }),
      /Dependency task .* must belong to run/)
    assert.throws(() => db.createTask({ runId: 'unknown', spec: 'Wrong Run' }), /Run not found/)
    assert.throws(() => db.updateTaskStatus(first.id, 'dispatched'),
      error => error instanceof OrchestrationError && error.code === 'task_not_startable')

    db.updateTaskStatus(first.id, 'completed')
    db.updateTaskStatus(second.id, 'failed')
    assert.deepEqual(db.listTasks({ runId, status: 'pending' }).map(task => task.id),
      [joined.id, downstream.id])
    db.updateTaskStatus(second.id, 'completed')
    assert.deepEqual(db.listTasks({ runId, ready: true }).map(task => task.id), [joined.id])
    db.updateTaskStatus(joined.id, 'completed')
    assert.deepEqual(db.listTasks({ runId, ready: true }).map(task => task.id), [downstream.id])
    assert.deepEqual(db.listTasks({ runId: otherRunId }).map(task => task.id), [unrelated.id])
    assert.equal(db.createTask({ runId, spec: 'After completion', deps: [first.id] }).status, 'ready')
  } finally {
    db.close()
  }
})

test('invariant [idempotency] a duplicate business ID cannot replace its row and updates keep its identity', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { id: runId } = db.createRun({ objective: 'Original' })
    const { id: otherRunId } = db.createRun({ objective: 'Other' })
    assert.throws(() => db.insertRunRow(runId, { objective: 'Overwrite' }), /UNIQUE constraint failed/)
    assert.equal(db.getRun(runId).objective, 'Original')

    const task = db.createTask({ id: 'card-01', runId, spec: 'Original work' })
    db.updateTaskStatus(task.id, 'completed', 'first result')
    for (const target of [runId, otherRunId]) {
      assert.throws(() => db.createTask({ id: task.id, runId: target, spec: 'Overwrite' }),
        /UNIQUE constraint failed/)
    }
    const rewritten = db.updateTaskStatus(task.id, 'completed', 'amended result')
    assert.deepEqual(db.updateTaskStatus(task.id, 'completed'), rewritten)
    assert.equal(rewritten.result, 'amended result')
    assert.equal(rewritten.spec, task.spec)
    assert.equal(rewritten.created_at, task.created_at)
    assert.deepEqual(db.listTasks({ runId }), [rewritten])
    assert.deepEqual(db.listTasks({ runId: otherRunId }), [])
  } finally {
    db.close()
  }
})

test('invariant [retry] failure during promotion rolls back the completion and allows retry', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { id: runId } = db.createRun({ objective: 'Atomic promotion' })
    const first = db.createTask({ runId, spec: 'Compile' })
    const child = db.createTask({ runId, spec: 'Package', deps: [first.id] })
    db.db.exec(`
      CREATE TRIGGER reject_promotion BEFORE UPDATE OF status ON tasks
      WHEN OLD.status = 'pending' AND NEW.status = 'ready'
      BEGIN SELECT RAISE(ABORT, 'forced promotion failure'); END;
    `)
    assert.throws(() => db.updateTaskStatus(first.id, 'completed', 'Compiled'), /forced promotion failure/)
    assert.deepEqual(db.getTask(first.id), first)
    assert.deepEqual(db.getTask(child.id), child)

    db.db.exec('DROP TRIGGER reject_promotion')
    db.updateTaskStatus(first.id, 'completed', 'Compiled')
    assert.equal(db.getTask(child.id).status, 'ready')
  } finally {
    db.close()
  }
})

test('completed prerequisites stay completed through the public task and lifecycle APIs', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({ objective: 'Keep dependencies satisfied' })
    const first = db.createTask({ runId: run.id, spec: 'First' })
    const next = db.createTask({ runId: run.id, spec: 'Next', deps: [first.id] })
    db.updateTaskStatus(first.id, 'completed', 'done')
    assert.throws(() => db.updateTaskStatus(first.id, 'failed'), { code: 'task_not_startable' })
    assert.throws(() => db.transitionLifecycle({
      entity: 'task', id: first.id, from: ['completed', 'failed'], to: 'ready'
    }), { code: 'lifecycle_conflict' })
    assert.equal(db.getTask(first.id).status, 'completed')
    assert.equal(db.listTasks({ runId: run.id, ready: true })[0].id, next.id)
  } finally {
    db.close()
  }
})

test('invariant [idempotency] outbox commits with business rows, wakes other connections and replays after reopen', async t => {
  const path = temporaryDatabasePath(t)
  const reader = new OrchestrationDb(path)
  const writer = new OrchestrationDb(path)
  t.after(() => { writer.close(); reader.close() })
  const run = writer.createRun({ objective: 'Outbox integration' })
  const { id: taskId } = writer.createTask({ runId: run.id, spec: 'Decide' })
  const pages = []
  const unsubscribe = reader.events.subscribe(() => pages.push(reader.events.read()))
  assert.throws(() => writer.transaction(() => {
    writer.createGate({ taskId, question: 'Rollback' })
    throw new Error('cancel mutation')
  }), /cancel mutation/)
  await Promise.resolve()
  assert.deepEqual(reader.events.read(), [])
  assert.deepEqual(pages, [[]])
  const gate = writer.createGate({ taskId, question: 'Commit' })
  assert.equal(reader.getGate(gate.id).status, 'pending')
  await Promise.resolve()
  const [opened] = pages.at(-1)
  assert.equal(opened.type, 'gate.opened')
  assert.equal(opened.objectId, gate.id)

  const mail = { eventId: 'stable-mail-attempt', objectId: 'message', type: 'mail.accepted', at: Date.now() }
  assert.throws(() => writer.events.append(mail), /business transaction/)
  writer.transaction(() => {
    writer.events.append(mail)
    writer.events.append(mail)
    writer.resolveGate(gate.id, 'Yes')
    writer.resolveGate(gate.id, 'Yes')
  })
  const reopened = new OrchestrationDb(path)
  try {
    const tail = reopened.events.read(opened.sequence)
    assert.deepEqual(tail.map(event => event.type), ['mail.accepted', 'gate.resolved'])
    assert.equal(tail[0].eventId, mail.eventId)
  } finally {
    unsubscribe()
    reopened.close()
  }
})
