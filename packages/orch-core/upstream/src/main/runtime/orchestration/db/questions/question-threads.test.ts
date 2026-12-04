import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { installDispatchFacts, seedDispatchFact } from '../../mailbox/questions/local-dispatch.test-fixture'

const taker = { kind: 'session', sessionId: 'coordinator' } as const
let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

describe('local question threads', () => {
  function setup() {
    const db = new OrchestrationDb(':memory:')
    installDispatchFacts(db)
    const run = db.createRun({ objective: 'Answer a worker', coordinatorHandle: 'coordinator' })
    const dispatchId = seedDispatchFact(db, run.id, 'worker-a', 'asker')
    const ask = { runId: run.id, dispatchId, askerHandle: 'asker', consumerGeneration: 1, question: 'Proceed?' }
    return { db, run, ask }
  }

  it('records the first taker, fences a stale coordinator, and replays only the same answer', () => {
    const local = setup()
    db = local.db
    expect(() => local.db.createQuestion({ ...local.ask, askerHandle: 'intruder' }))
      .toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    expect(() => local.db.createQuestion({ ...local.ask, consumerGeneration: 0 }))
      .toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    const { message } = local.db.createQuestion(local.ask)
    const params = {
      runId: local.run.id,
      mailboxHandle: `run:${local.run.id}`,
      consumerGeneration: local.run.consumer_generation
    }
    const claimed = local.db.getOrCreateMailboxDelivery(params)!
    local.db.acknowledgeMailboxDelivery({ ...params, deliveryId: claimed.delivery.id, taker })
    local.db.markAsRead([message.id], { kind: 'shell' })
    expect(local.db.getQuestion(message.id)?.taken_by).toBe('session:coordinator')

    const rebound = local.db.bindRun({ runId: local.run.id, coordinatorHandle: 'new' })!
    const answer = { ...params, messageId: message.id, body: 'yes' }
    expect(() => local.db.answerQuestion(answer))
      .toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    answer.consumerGeneration = rebound.consumer_generation
    const first = local.db.answerQuestion(answer)
    expect(first.message).toMatchObject({
      to_handle: `dispatch:${local.ask.dispatchId}`,
      reply_to: message.id,
      thread_id: message.id
    })
    expect(local.db.answerQuestion(answer)).toEqual({ ...first, duplicate: true })
    expect(() => local.db.answerQuestion({ ...answer, body: 'no' }))
      .toThrowError(expect.objectContaining({ code: 'answer_conflict' }))
    expect(local.db.getThreadMessagesFor(message.id, first.message.to_handle)).toEqual([first.message])
  })

  it('allows only the addressed Dispatch to answer a helper question', () => {
    const local = setup()
    db = local.db
    const recipient = seedDispatchFact(local.db, local.run.id, 'worker-b', 'answerer')
    const { message } = local.db.createQuestion({ ...local.ask, to: `dispatch:${recipient}` })
    const answer = { runId: local.run.id, messageId: message.id, body: 'done' }
    expect(() => local.db.answerQuestion({ ...answer, consumerGeneration: local.run.consumer_generation }))
      .toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    expect(() => local.db.answerQuestion({
      ...answer, answeredBy: { dispatchId: recipient, consumerGeneration: 0 }
    })).toThrowError(expect.objectContaining({ code: 'consumer_fenced' }))
    expect(local.db.answerQuestion({
      ...answer, answeredBy: { dispatchId: recipient, consumerGeneration: 1 }
    }).message).toMatchObject({ from_handle: `dispatch:${recipient}`, reply_to: message.id })
  })
})
