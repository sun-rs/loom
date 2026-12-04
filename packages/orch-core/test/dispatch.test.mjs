import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchSessionAddress, OrchestrationDb, sessionMailTaker, waitForQuestionAnswer } from '@loom/orch-core'
import { createSessionRoster } from '../../orch-session/src/index.ts'

function setup(t, path = ':memory:') {
  let observe
  const roster = createSessionRoster({ onSession: (_, hook) => {
    observe = hook
    return () => { observe = undefined }
  } }, {}, () => true)
  const db = new OrchestrationDb(path, roster)
  t.after(() => {
    roster.close()
    db.close()
  })
  function attach(nativeId, openId = 'first') {
    const key = { runtime: 'tui', nativeId, openId }
    const detach = observe(key, { status: () => ({ value: { kind: 'idle' } }) }, 42)
    const { target } = roster.resolveTarget(key)
    return { key, detach, target, bind: () => roster.bind(target) }
  }

  const coordinator = attach('coordinator')
  const run = db.createRun({
    objective: 'Dispatch',
    coordinatorOrcaSessionId: dispatchSessionAddress(coordinator.key)
  })
  const task = spec => db.createTask({ runId: run.id, spec })
  const creator = { kind: 'session', evidence: coordinator.bind(), runGeneration: run.consumer_generation }
  const claim = target => ({ creator, target, maxDepth: 2 })
  return { db, run, roster, task, claim, attach, creator }
}

test('claims a task, exchanges mailbox messages and settles in the same database', t => {
  const { db, run, task, attach, claim } = setup(t)
  const worker = attach('worker')
  const callerEvidence = worker.bind()
  const { id: taskId } = task('Review results')
  const dispatch = db.createDispatchContext({ ...claim(worker.key), taskId })
  const runId = run.id
  const mailboxHandle = `run:${runId}`
  const consumerGeneration = run.consumer_generation
  const sent = db.insertMessage({ runId, from: `dispatch:${dispatch.id}`, to: mailboxHandle, subject: 'Review started' })
  const { message } = db.createQuestion({ runId, dispatchId: dispatch.id, askerHandle: dispatch.assignee_handle,
    consumerGeneration: dispatch.consumer_generation, question: 'Proceed?' })
  const received = db.takeMailboxDelivery({ runId, mailboxHandle, consumerGeneration, taker: sessionMailTaker('coordinator') })
  assert.deepEqual(received.messages.map(row => row.id), [sent.id, message.id])
  const reply = db.answerQuestion({ runId, consumerGeneration, messageId: message.id, body: 'Proceed' })
  assert.equal(reply.message.reply_to, message.id)
  assert.equal(reply.message.to_handle, `dispatch:${dispatch.id}`)
  const report = { taskId, dispatchId: dispatch.id, outcome: 'succeeded', result: reply.message.body, callerEvidence }
  assert.equal(db.settleWorkerReport(report).action, 'settled')
  assert.equal(db.getTask(taskId).result, 'Proceed')
  const events = db.events.read().filter(event => event.type !== 'mail.queued')
  assert.deepEqual(events.map(event => event.type), [
    'dispatch.claimed', 'question.opened', 'mail.consumed', 'mail.consumed', 'question.answered', 'dispatch.settled'
  ])
  assert.deepEqual(events.filter(event => event.type === 'mail.consumed').map(event => event.objectId), [sent.id, message.id])
  assert(events.filter(event => event.type !== 'mail.consumed')
    .every(event => event.taskId === taskId && event.dispatchId === dispatch.id))
})

for (const pendingMail of [[], ['next', 'last']]) {
  test(`a mailbox take skips a waited answer with ${pendingMail.length} unread batch members`, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'orch-take-'))
    t.after(() => rmSync(directory, { force: true, recursive: true }))
    const path = join(directory, 'orch.db')
    const { db, run, roster, task, attach, claim } = setup(t, path)
    const peer = new OrchestrationDb(path, roster)
    t.after(() => peer.close())
    const worker = attach('worker')
    worker.bind()
    const dispatch = db.createDispatchContext({ ...claim(worker.key), taskId: task('Decide').id })
    const runId = run.id
    const { message } = db.createQuestion({
      runId, dispatchId: dispatch.id, askerHandle: dispatch.assignee_handle,
      consumerGeneration: dispatch.consumer_generation, question: 'Proceed?'
    })
    const answer = peer.answerQuestion({
      runId, consumerGeneration: run.consumer_generation, messageId: message.id, body: 'Yes'
    }).message
    const mailbox = { runId, mailboxHandle: `dispatch:${dispatch.id}`, consumerGeneration: dispatch.consumer_generation }
    for (const id of pendingMail) {
      db.insertMessage({ id, runId, from: `run:${runId}`, to: mailbox.mailboxHandle, subject: id })
    }
    assert.deepEqual(db.getOrCreateMailboxDelivery(mailbox).messages.map(m => m.id), [answer.id, ...pendingMail])
    const waited = await waitForQuestionAnswer({
      runtime: { getOrchestrationDb: () => peer, notifyMessageArrived() {}, waitForMessage: assert.fail },
      questionId: message.id, readQuestion: () => peer.getQuestion(message.id),
      callerCurrent: () => true, closedMessage: 'closed', timeoutMs: 100
    })
    assert.equal(waited.answerMessageId, answer.id)
    assert.equal(db.getMessageById(answer.id).read, 1)
    const take = { ...mailbox, operationId: 'take-1', taker: sessionMailTaker(dispatch.assignee_handle) }
    const received = db.takeMailboxDelivery(take)
    assert.deepEqual(received.messages.map(m => m.id), pendingMail)
    assert.deepEqual(JSON.parse(received.delivery.message_ids), pendingMail)
    assert.deepEqual(peer.takeMailboxDelivery(take), { ...received, replayed: true })
    assert.deepEqual(peer.takeMailboxDelivery({ ...take, operationId: 'take-2' }).messages, [])
  })
}

test('an authorized gate ends a direct dispatch and fences late reports after reclaim', t => {
  const { db, run, task, attach, claim } = setup(t)
  const worker = attach('worker')
  const callerEvidence = worker.bind()
  const taskId = task('Needs a decision').id
  const claimTask = () => db.createDispatchContext({ ...claim(worker.key), taskId })
  const first = claimTask()
  const consumer = { runId: run.id, consumerGeneration: run.consumer_generation }
  const gate = { taskId, question: 'Proceed?', consumer }
  assert.throws(() => db.createGate({ ...gate, consumer: { ...consumer, consumerGeneration: 0 } }),
    { code: 'consumer_fenced' })
  const opened = db.createGate(gate)
  assert.equal(db.getDispatchContextById(first.id).status, 'completed')
  assert.equal(db.getTask(taskId).status, 'blocked')
  const report = { taskId, outcome: 'succeeded', result: 'late', callerEvidence }
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: first.id }).code, 'inactive_dispatch')
  db.resolveGate(opened.id, 'yes', consumer)
  assert.equal(db.getTask(taskId).status, 'ready')
  const replacement = claimTask()
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: replacement.id, result: 'current' }).action, 'settled')
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: first.id }).code, 'stale_dispatch')
  assert.equal(db.getTask(taskId).result, 'current')
})

test('claims only an admitted current session and fences the Run creator', t => {
  const { db, run, task, attach, claim, creator } = setup(t)
  const work = task('check a change')
  const previous = attach('worker', 'old')
  previous.bind()
  const worker = attach('worker', 'new')
  assert.throws(() => db.createDispatchContext({ ...claim(previous.key), taskId: work.id }),
    { code: 'dispatch_target_unavailable' })
  assert.throws(() => db.createDispatchContext({ ...claim(worker.key), taskId: work.id }),
    { code: 'dispatch_target_unavailable' })
  const workerEvidence = worker.bind()
  previous.detach()
  assert.throws(() => db.createDispatchContext({
    ...claim(worker.key), taskId: work.id,
    creator: { ...creator, evidence: { ...creator.evidence } }
  }), { code: 'consumer_fenced' })
  assert.throws(() => db.createDispatchContext({
    ...claim(worker.key), taskId: work.id,
    creator: { ...creator, runGeneration: 0 }
  }), { code: 'consumer_fenced' })
  const dispatch = db.createDispatchContext({ ...claim(worker.key), taskId: work.id })
  assert.equal(dispatch.process_incarnation, 'new')
  assert.equal(dispatch.delivery_channel, 'tui')
  assert.equal(dispatch.hist_cursor, 42)
  assert.equal(dispatch.assignee_handle, dispatchSessionAddress(worker.key))

  const helper = attach('helper')
  helper.bind()
  const helperTask = task('nested work')
  const helperClaim = {
    ...claim(helper.key), taskId: helperTask.id,
    creator: { kind: 'session', evidence: workerEvidence, runGeneration: run.consumer_generation }
  }
  assert.throws(() => db.createDispatchContext({ ...helperClaim, maxDepth: 1 }),
    { code: 'dispatch_depth_exceeded' })
  assert.equal(db.createDispatchContext(helperClaim).creator_dispatch_id, dispatch.id)
})

test('rolls back inline Task, Dispatch, worker and mutation receipt together', t => {
  const { db, run, attach, claim } = setup(t)
  const worker = attach('worker')
  worker.bind()
  const mutationReceipt = { callerFingerprint: 'local', requestId: 'start-1', method: 'start', payloadHash: 'input' }
  const start = { ...claim(worker.key), taskRunId: run.id, taskSpec: 'inline', startOptions: {}, mutationReceipt }

  db.db.exec(`
    CREATE TRIGGER reject_worker BEFORE INSERT ON worker_dispatches
    BEGIN SELECT RAISE(ABORT, 'injected create failure'); END;
  `)
  assert.throws(() => db.createStartingWorkerDispatch(start), /injected create failure/)
  assert.deepEqual(db.listTasks({ runId: run.id }), [])
  assert.equal(db.findActiveDispatchForAssignee(dispatchSessionAddress(worker.key)), undefined)
  assert.equal(db.getMutationReceipt('local', 'start-1'), undefined)
  assert.equal(db.countPendingMutationReceipts(['local']), 0)

  db.db.exec('DROP TRIGGER reject_worker')
  const accepted = db.createStartingWorkerDispatch(start)
  const pending = db.beginMutationReceipt(mutationReceipt, { requireExisting: true })
  assert.equal(pending.disposition, 'pending')
  assert.deepEqual(JSON.parse(pending.row.receipt), {
    accepted: { dispatchId: accepted.dispatch.id, taskId: accepted.task.id }
  })
  assert.throws(() => db.createStartingWorkerDispatch(start), { code: 'operation_unknown' })
  assert.throws(() => db.createStartingWorkerDispatch({
    ...start, mutationReceipt: { ...mutationReceipt, payloadHash: 'different' }
  }), { code: 'request_mismatch' })
  const completion = { ...mutationReceipt, expectedReceipt: pending.row.receipt, receipt: 'completed' }
  assert.equal(db.completeMutationReceipt(completion).state, 'completed')
  assert.deepEqual(db.completeMutationReceipt(completion), db.getMutationReceipt('local', 'start-1'))
  assert.throws(() => db.completeMutationReceipt({ ...completion, receipt: 'conflict' }),
    { code: 'request_mismatch' })
  assert.equal(db.listTasks({ runId: run.id }).length, 1)
})

test('rejects old retry IDs and late results even after the replacement settles', t => {
  const { db, task, attach, claim } = setup(t)
  const worker = attach('worker')
  const evidence = worker.bind()
  const { id: taskId } = task('retry')
  const start = retryOf => db.createStartingWorkerDispatch({
    ...claim(worker.key), taskId, startOptions: {}, retryOf
  }).dispatch
  const old = start()
  db.failWorkerStart(old.id, 'write_refused', 'first refused')
  const middle = start(old.id)
  db.failWorkerStart(middle.id, 'write_refused', 'second refused')
  assert.throws(() => start(old.id), { code: 'task_not_startable' })
  const active = start(middle.id)
  const report = { taskId, outcome: 'succeeded', result: 'OK', callerEvidence: evidence }
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: old.id }).code, 'stale_dispatch')
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: middle.id }).code, 'stale_dispatch')
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: active.id }).action, 'settled')
  assert.equal(db.settleWorkerReport({ ...report, dispatchId: old.id }).code, 'stale_dispatch')
  assert.equal(db.getTask(taskId).result, 'OK')
})

for (const outcome of ['succeeded', 'failed']) {
  test(`persists the first ${outcome} result and rejects conflicting or unauthenticated replays`, t => {
    const { db, run, task, attach, claim } = setup(t)
    const worker = attach('worker')
    const callerEvidence = worker.bind()
    const strangerEvidence = attach('stranger').bind()
    const { id: taskId } = task('decision')
    const dependent = db.createTask({ runId: run.id, spec: 'next', deps: [taskId] })
    const { id: dispatchId } = db.createDispatchContext({ ...claim(worker.key), taskId })
    const report = { taskId, dispatchId, outcome, result: 'original', callerEvidence }
    assert.equal(db.settleWorkerReport({ ...report, callerEvidence: strangerEvidence }).code,
      'worker_identity_changed')
    assert.equal(db.settleWorkerReport({ ...report, taskId: dependent.id }).code, 'task_dispatch_mismatch')
    assert.deepEqual(db.settleWorkerReport(report), { action: 'settled', outcome, duplicate: false })
    assert.deepEqual(db.settleWorkerReport(report), { action: 'settled', outcome, duplicate: true })
    assert.equal(db.settleWorkerReport({ ...report, result: 'different' }).code, 'report_conflict')
    assert.equal(db.settleWorkerReport({ ...report, outcome: outcome === 'succeeded' ? 'failed' : 'succeeded' }).code,
      'report_conflict')
    assert.throws(() => db.updateTaskStatus(taskId, 'ready'), { code: 'task_not_startable' })
    assert.equal(db.getTask(taskId).result, 'original')
    assert.equal(db.getTask(dependent.id).status, outcome === 'succeeded' ? 'ready' : 'pending')
    assert.deepEqual(db.listDispatchFailureFacts().map(fact => fact.kind),
      outcome === 'failed' ? ['dispatch.failed'] : [])
  })
}

test('keeps an unconfirmed start active until proof and fences changed observations', t => {
  const { db, task, attach, claim } = setup(t)
  const worker = attach('worker')
  const callerEvidence = worker.bind()
  const { id: taskId } = task('unconfirmed')
  const start = { ...claim(worker.key), taskId, startOptions: {} }
  const { dispatch } = db.createStartingWorkerDispatch(start)
  assert.throws(() => db.createGate({ taskId, question: 'Proceed?' }), { code: 'task_not_startable' })
  db.markWorkerStartUnknown(dispatch.id, 'prompt', 'receipt lost')
  assert.equal(db.getTask(taskId).status, 'blocked')
  assert.equal(db.getDispatchContext(taskId).status, 'pending')
  assert.equal(db.getWorkerDispatch(dispatch.id).state, 'start_unknown')
  assert.throws(() => db.createGate({ taskId, question: 'Proceed?' }), { code: 'task_not_startable' })
  assert.deepEqual(db.listGates({ taskId }), [])
  assert.deepEqual(db.listDispatchFailureFacts(), [])
  assert.throws(() => db.failWorkerStart(dispatch.id, 'prompt', 'no turn'), { code: 'dispatch_inactive' })
  assert.throws(() => db.createStartingWorkerDispatch({ ...start, retryOf: dispatch.id }),
    { code: 'task_not_startable' })

  const report = { taskId, dispatchId: dispatch.id, outcome: 'succeeded', result: 'proof', callerEvidence }
  const other = attach('other')
  assert.equal(db.settleWorkerReport({ ...report, callerEvidence: other.bind() }).code,
    'worker_identity_changed')
  assert.equal(db.settleWorkerReport(report).action, 'settled')
  assert.equal(db.getWorkerDispatch(dispatch.id).state, 'succeeded')

  const secondTask = task('unconfirmed on an observation that closed')
  const second = db.createStartingWorkerDispatch({ ...start, taskId: secondTask.id }).dispatch
  db.markWorkerStartUnknown(second.id, 'prompt', 'observation closed')
  const reopened = attach('worker', 'second')
  const secondReport = { ...report, taskId: secondTask.id, dispatchId: second.id }
  assert.equal(db.settleWorkerReport(secondReport).code, 'worker_identity_changed')
  assert.equal(db.settleWorkerReport({ ...secondReport, callerEvidence: reopened.bind() }).code,
    'worker_identity_changed')
  assert.equal(db.getTask(secondTask.id).status, 'blocked')
  db.markWorkerDispatchReady(second.id, undefined, 'start_unknown')
  assert.equal(db.getTask(secondTask.id).status, 'dispatched')
  assert.equal(db.getWorkerDispatch(second.id).stage, 'input_accepted')
  assert.equal(db.settleWorkerReport({ ...secondReport, callerEvidence: reopened.bind() }).code,
    'worker_identity_changed')
})

test('records each proven start failure once and opens the circuit on the third attempt', t => {
  const { db, task, attach, claim } = setup(t)
  const worker = attach('worker')
  worker.bind()
  const { id: taskId } = task('repeated refusal')
  let retryOf
  for (let index = 1; index <= 3; index++) {
    const { dispatch } = db.createStartingWorkerDispatch({
      ...claim(worker.key), taskId, startOptions: {}, retryOf
    })
    db.failWorkerStart(dispatch.id, 'write_refused', `refused ${index}`)
    assert.equal(db.getDispatchContext(taskId).failure_count, index)
    assert.equal(db.getTask(taskId).status, 'failed')
    retryOf = dispatch.id
  }
  assert.equal(db.getDispatchContext(taskId).status, 'circuit_broken')
  assert.throws(() => db.createStartingWorkerDispatch({ ...claim(worker.key), taskId, startOptions: {}, retryOf }),
    { code: 'task_not_startable' })
  assert.equal(db.failDispatch(retryOf, 'duplicate host notification').last_failure, 'refused 3')
  const facts = db.listDispatchFailureFacts()
  assert.deepEqual(facts.map(fact => [fact.kind, fact.failure_count]),
    [['dispatch.failed', 1], ['dispatch.failed', 2], ['dispatch.failed', 3], ['circuit_broken', 3]])
  assert.deepEqual(db.listDispatchFailureFacts(facts[2].sequence), [facts[3]])
  assert.equal(new Set(facts.map(fact => fact.event_id)).size, 4)
  const events = db.events.read().filter(event => event.dispatchId === retryOf)
  assert.deepEqual(events.map(event => event.type).sort(),
    ['dispatch.circuit_broken', 'dispatch.claimed', 'dispatch.failed', 'dispatch.settled'])
  assert.equal(events.find(event => event.type === 'dispatch.circuit_broken').reason, 'refused 3')
})

test('keeps a committed first result and its failure fact across database reopen', t => {
  const directory = mkdtempSync(join(tmpdir(), 'orch-report-'))
  const path = join(directory, 'orch.db')
  const { db, task, attach, claim } = setup(t, path)
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  const worker = attach('worker')
  const callerEvidence = worker.bind()
  const { id: taskId } = task('persist failure')
  const { id: dispatchId } = db.createDispatchContext({ ...claim(worker.key), taskId })
  const report = { taskId, dispatchId, outcome: 'failed', result: 'error', callerEvidence }
  db.db.exec(`
    CREATE TRIGGER reject_failure_fact BEFORE INSERT ON dispatch_failure_facts
    BEGIN SELECT RAISE(ABORT, 'injected fact failure'); END;
  `)
  assert.throws(() => db.settleWorkerReport(report), /injected fact failure/)
  assert.equal(db.getTask(taskId).status, 'dispatched')
  assert.equal(db.getDispatchContextById(dispatchId).report_outcome, null)
  db.db.exec('DROP TRIGGER reject_failure_fact')
  assert.equal(db.settleWorkerReport(report).action, 'settled')

  const reader = new OrchestrationDb(path)
  try {
    assert.equal(reader.getTask(taskId).result, 'error')
    assert.equal(reader.getDispatchContext(taskId).report_result, 'error')
    assert.equal(reader.listDispatchFailureFacts().length, 1)
  } finally {
    reader.close()
  }
})

test('opens an existing v1 database and installs both v2 table sets and the v3 outbox atomically', t => {
  const directory = mkdtempSync(join(tmpdir(), 'orch-schema-'))
  const path = join(directory, 'orch.db')
  t.after(() => rmSync(directory, { force: true, recursive: true }))

  const original = new OrchestrationDb(path)
  const run = original.createRun({ objective: 'already stored' })
  const task = original.createTask({ runId: run.id, spec: 'existing task' })
  try {
    original.db.exec(`
      DROP TRIGGER trg_tasks_pending_gate;
      DROP TRIGGER orch_event_mail_queue;
      DROP TABLE orch_events;
      DROP VIEW outstanding_deliveries;
      DROP TABLE question_dispatch_links;
      DROP TABLE question_threads;
      DROP TABLE decision_gates;
      DROP TABLE structured_mail_sends;
      DROP TABLE deliveries;
      DROP TABLE messages;
      DROP TABLE dispatch_failure_facts;
      DROP TABLE worker_dispatches;
      DROP TABLE dispatch_contexts;
      DROP TABLE mutation_receipts;
      DROP TABLE mutation_receipt_ledger;
      DROP TABLE mutation_caller_identities;
      PRAGMA user_version = 1;
    `)
  } finally {
    original.close()
  }

  const reopened = new OrchestrationDb(path)
  try {
    assert.equal(reopened.db.pragma('user_version', { simple: true }), 4)
    assert.deepEqual(reopened.getRun(run.id), run)
    assert.deepEqual(reopened.getTask(task.id), task)
    assert.equal(reopened.getDispatchContext(task.id), undefined)
    assert.deepEqual(reopened.listDispatchFailureFacts(), [])
    assert.equal(reopened.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: 'v2' }).sequence, 1)
  } finally {
    reopened.close()
  }
})
