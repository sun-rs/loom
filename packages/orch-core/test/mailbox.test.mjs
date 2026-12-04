import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OrchestrationDb, sessionMailTaker, waitForQuestionAnswer } from '@loom/orch-core'

function pathFor(t) {
  const directory = mkdtempSync(join(tmpdir(), 'orch-mailbox-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'orch.sqlite')
}

function setup(db) {
  const run = db.createRun({ objective: 'Mailbox', coordinatorHandle: 'old' })
  const mailboxHandle = `run:${run.id}`
  return {
    params: { runId: run.id, mailboxHandle, consumerGeneration: run.consumer_generation },
    message: { runId: run.id, from: 'sender', to: mailboxHandle, subject: 'Update' }
  }
}

test('takeover fences an outstanding batch and acknowledgement replays on the current generation', t => {
  const path = pathFor(t)
  const old = new OrchestrationDb(path)
  const next = new OrchestrationDb(path)
  t.after(() => { old.close(); next.close() })
  const { params, message } = setup(old)
  const second = old.insertMessage({ ...message, id: 'second' })
  const first = old.insertMessage({ ...message, id: 'first', replyTo: second.id })
  assert.ok(second.sequence < first.sequence)
  assert.deepEqual(old.insertMessage({ ...message, id: 'first', replyTo: second.id }), first)
  assert.throws(() => old.insertMessage({ ...message, id: 'first', body: 'changed' }), {
    code: 'idempotency_conflict'
  })
  const oldClaim = old.getOrCreateMailboxDelivery(params)
  const current = next.bindRun({ runId: params.runId, coordinatorHandle: 'next' })
  const newParams = { ...params, consumerGeneration: current.consumer_generation }
  const newClaim = next.getOrCreateMailboxDelivery(newParams)
  assert.notEqual(newClaim.delivery.id, oldClaim.delivery.id)
  assert.deepEqual(newClaim.messages.map(m => m.id), ['second', 'first'])
  assert.equal(newClaim.messages[1].reply_to, 'second')
  const taker = sessionMailTaker('next')
  assert.throws(() => old.acknowledgeMailboxDelivery({
    ...params, deliveryId: oldClaim.delivery.id, taker
  }), { code: 'consumer_fenced' })
  assert.throws(() => next.acknowledgeMailboxDelivery({
    ...newParams, deliveryId: oldClaim.delivery.id, taker
  }), { code: 'consumer_fenced' })
  const ack = { ...newParams, deliveryId: newClaim.delivery.id, taker }
  const accepted = next.acknowledgeMailboxDelivery(ack)
  assert.equal(accepted.duplicate, false)
  assert.deepEqual(old.acknowledgeMailboxDelivery(ack), { ...accepted, duplicate: true })
  assert.equal(old.getOrCreateMailboxDelivery(newParams), undefined)
})

test('consuming takes persist their operation id and membership atomically, including empty batches', t => {
  const path = pathFor(t)
  const before = new OrchestrationDb(path)
  const { params, message } = setup(before)
  before.insertMessage({ ...message, id: 'm1' })
  const take = { ...params, operationId: 'take-1', taker: sessionMailTaker('recipient'), limit: 1 }
  assert.throws(() => before.takeMailboxDelivery({
    ...take, recordTaken() { throw new Error('receipt write failed') }
  }), /receipt write failed/)
  assert.equal(before.getMessageById('m1').read, 0)
  assert.equal(before.events.read().some(event => event.type === 'mail.consumed'), false)
  const taken = before.takeMailboxDelivery(take)
  assert.equal(taken.delivery.operation_id, 'take-1')
  assert.equal(taken.messages[0].read, 1)
  const empty = { ...take, operationId: 'empty' }
  assert.deepEqual(before.takeMailboxDelivery(empty).messages, [])
  before.close()

  const db = new OrchestrationDb(path)
  t.after(() => db.close())
  db.insertMessage({ ...message, id: 'm2' })
  assert.deepEqual(db.takeMailboxDelivery(take), { ...taken, replayed: true })
  assert.deepEqual(db.takeMailboxDelivery(empty).messages, [])
  assert.deepEqual(db.events.read().filter(event => event.type === 'mail.consumed')
    .map(event => [event.eventId, event.objectId]), [['mail.consumed:m1', 'm1']])
  assert.throws(() => db.takeMailboxDelivery({ ...take, limit: 2 }), { code: 'idempotency_conflict' })
  assert.equal(db.takeMailboxDelivery({ ...take, operationId: 'take-2' }).messages[0].id, 'm2')
})

test('structured send retirement affects only the current reservation', t => {
  const db = new OrchestrationDb(':memory:')
  t.after(() => db.close())
  const { params, message } = setup(db)
  const stored = db.insertMessage(message)
  const first = {
    mailbox_handle: params.mailboxHandle,
    message_id: stored.id,
    session_id: 'first',
    operation_id: 'first-op',
    minted_at_ms: 1000
  }
  assert.equal(db.reserveStructuredMailSend(first), true)
  assert.equal(db.reserveStructuredMailSend(first), false)
  assert.throws(() => db.reserveStructuredMailSend({ ...first, session_id: 'another' }), {
    code: 'idempotency_conflict'
  })
  const next = { ...first, session_id: 'next', operation_id: 'next-op', minted_at_ms: 1001 }
  assert.equal(db.reserveStructuredMailSend(next, first.operation_id), true)
  assert.equal(db.releaseStructuredMailSend(first), false)
  const ending = { read: true, taker: sessionMailTaker('next') }
  assert.equal(db.retireStructuredMailSend(first, ending), false)
  assert.equal(db.getMessageById(stored.id).read, 0)
  assert.equal(db.retireStructuredMailSend(next, ending), true)
  assert.equal(db.getMessageById(stored.id).read, 1)
  assert.equal(db.getStructuredMailSend(params.mailboxHandle, stored.id), undefined)
  assert.equal(db.events.read().some(event => event.type === 'mail.consumed'), false)
})

test('invariant [persistence] a send reserved after manual selection keeps custody through ack', t => {
  const path = pathFor(t)
  const db = new OrchestrationDb(path)
  const transport = new OrchestrationDb(path)
  t.after(() => { db.close(); transport.close() })
  const { params, message } = setup(db)
  for (const id of ['reserved', 'ordinary']) db.insertMessage({ ...message, id })
  const claim = db.getOrCreateMailboxDelivery(params)
  const hold = { mailbox_handle: params.mailboxHandle, message_id: 'reserved',
    session_id: 'session', operation_id: 'write', minted_at_ms: 1 }
  assert.equal(transport.reserveStructuredMailSend(hold), true)
  const taker = sessionMailTaker('manual')
  const ack = db.acknowledgeMailboxDelivery({ ...params, deliveryId: claim.delivery.id, taker })
  assert.deepEqual(JSON.parse(ack.delivery.message_ids), ['ordinary'])
  assert.equal(db.getMessageById('reserved').read, 0)
  assert.equal(db.takeMailboxDelivery({ ...params, taker }), undefined)
  assert.equal(transport.releaseStructuredMailSend(hold), true)
  assert.equal(db.takeMailboxDelivery({ ...params, taker }).messages[0].id, 'reserved')
  assert.equal(transport.reserveStructuredMailSend(hold), false)
})

test('an answered replacement gate releases a task after timeout and preserves the old gate', t => {
  const db = new OrchestrationDb(pathFor(t))
  t.after(() => db.close())
  const { params } = setup(db)
  const task = db.createTask({ runId: params.runId, spec: 'Decide' })
  const expired = db.createGate({ taskId: task.id, question: 'Proceed?', consumer: params })
  const timeout = db.timeoutGate(expired.id)
  assert.equal(timeout.status, 'timeout')
  assert.equal(db.getTask(task.id).status, 'blocked')
  const replacement = db.createGate({ taskId: task.id, question: 'Still proceed?', consumer: params })
  assert.equal(db.resolveGate(replacement.id, 'yes', params).status, 'resolved')
  assert.deepEqual(db.listTasks({ runId: params.runId, ready: true }).map(task => task.id), [task.id])
  assert.deepEqual(db.getGate(expired.id), timeout)
})

test('a pending decision gate recovers and respects dependencies and the new coordinator', t => {
  const path = pathFor(t)
  const before = new OrchestrationDb(path)
  const { params } = setup(before)
  const dep = before.createTask({ runId: params.runId, spec: 'Prerequisite' })
  const task = before.createTask({ runId: params.runId, spec: 'Decide', deps: [dep.id] })
  before.timeoutGate(before.createGate({ taskId: task.id, question: 'Original proposal?' }).id)
  const one = before.createGate({ taskId: task.id, question: 'Proceed?', consumer: params })
  const two = before.createGate({ taskId: task.id, question: 'Use the new version?' })
  assert.equal(before.getTask(task.id).status, 'blocked')
  before.close()
  const db = new OrchestrationDb(path)
  t.after(() => db.close())
  assert.equal(db.getGate(one.id).status, 'pending')
  assert.deepEqual(db.listTasks({ runId: params.runId, ready: true }).map(t => t.id), [dep.id])
  assert.throws(() => db.updateTaskStatus(task.id, 'ready'), /pending decision gate/)
  const current = db.bindRun({ runId: params.runId, coordinatorHandle: 'new' })
  const now = { runId: params.runId, consumerGeneration: current.consumer_generation }
  assert.throws(() => db.resolveGate(one.id, 'yes', params), { code: 'consumer_fenced' })
  db.resolveGate(one.id, 'yes', now)
  assert.equal(db.getTask(task.id).status, 'blocked')
  db.resolveGate(two.id, 'yes', now)
  assert.equal(db.getTask(task.id).status, 'pending')
  db.updateTaskStatus(dep.id, 'completed')
  assert.equal(db.getTask(task.id).status, 'ready')
})

test('a waiting question times out without consuming an answer for a superseded caller', async t => {
  const db = new OrchestrationDb(':memory:')
  t.after(() => db.close())
  const { params, message } = setup(db)
  let row = { status: 'pending', message_id: 'q', dispatch_id: 'd', answer_message_id: null }
  const bumps = []
  const args = {
    runtime: {
      getOrchestrationDb: () => db,
      notifyMessageArrived: mailbox => bumps.push(mailbox),
      waitForMessage: () => assert.fail('expired wait must not call the wait port')
    },
    questionId: 'q',
    readQuestion: () => row,
    closedMessage: 'closed',
    timeoutMs: 0
  }
  assert.equal((await waitForQuestionAnswer(args)).timedOut, true)
  const answer = db.insertMessage({ ...message, to: 'dispatch:d', body: 'yes' })
  row = { ...row, status: 'answered', answer_body: 'yes', answer_message_id: answer.id }
  await assert.rejects(waitForQuestionAnswer({ ...args, callerCurrent: () => false }), {
    code: 'consumer_fenced'
  })
  assert.deepEqual(bumps, ['dispatch:d'])
  assert.equal(db.getMessageById(answer.id).read, 0)
  const reservation = { mailbox_handle: answer.to_handle, message_id: answer.id, session_id: 'asker',
    operation_id: 'send', minted_at_ms: Date.now() }
  assert.equal(db.reserveStructuredMailSend(reservation), true)
  const waited = await waitForQuestionAnswer(args)
  assert.equal(waited.deliveryStatus, 'reserved')
  assert.equal(waited.answer, null)
  assert.equal(db.getMessageById(answer.id).read, 0)
  assert.equal(db.releaseStructuredMailSend(reservation), true)
  assert.equal((await waitForQuestionAnswer(args)).answer, 'yes')
  assert.equal((await waitForQuestionAnswer(args)).deliveryStatus, 'consumed')
  assert.equal(db.reserveStructuredMailSend({ ...reservation, operation_id: 'later' }), false)
})
