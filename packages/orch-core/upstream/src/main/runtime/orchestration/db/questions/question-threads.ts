import type { MessageRow, QuestionRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { exposeQuestionTimestamps } from '../utc-timestamp'
import type { OrchestrationDb } from '../orchestration-db'
import { generateId } from '../generated-id'
import { getMailDispatch } from '../../mailbox/routing/local-dispatch-mail'
import { requireMailboxConsumer } from '../messages/mailbox-consumer'
import { noteQuestionEdge } from '../messages/question-edges'
import { dropReaderlessRunQuestions } from './readerless-run-questions'

export function createQuestion(
  this: OrchestrationDb,
  params: {
    id?: string
    runId: string
    dispatchId: string
    askerHandle: string
    consumerGeneration: number
    question: string
    options?: string[]
    /** The asker's report mailbox; the Run when omitted. */
    to?: string
  }
): { question: QuestionRow; message: MessageRow } {
  return this.transaction(() => {
    this.requireRun(params.runId)
    // A finished Dispatch still asks: its worker keeps talking to the coordinator after reporting.
    const dispatch = getMailDispatch(this, params.dispatchId)
    if (!dispatch || dispatch.run_id !== params.runId) {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Dispatch ${params.dispatchId} is not in Run ${params.runId}.`
      )
    }
    if (dispatch.consumer_generation !== params.consumerGeneration ||
        dispatch.assignee_handle !== params.askerHandle) {
      throw new OrchestrationError('consumer_fenced', 'This caller no longer owns the question’s Dispatch.')
    }
    const to = params.to ?? `run:${params.runId}`
    const recipient = to.startsWith('dispatch:') ? getMailDispatch(this, to.slice('dispatch:'.length)) : undefined
    if (to !== `run:${params.runId}`) {
      if (!recipient || recipient.id === dispatch.id) {
        throw new OrchestrationError('invalid_recipient', 'Questions address the Run or another Dispatch in it.')
      }
      requireMailboxConsumer(this, {
        runId: params.runId,
        mailboxHandle: to,
        consumerGeneration: recipient.consumer_generation
      })
    }
    // A question is its own thread.
    const id = params.id ?? generateId('msg')
    const message = this.insertMessage({
      id,
      threadId: id,
      from: `dispatch:${params.dispatchId}`,
      to,
      subject: 'Question',
      body: params.question,
      type: 'question',
      payload: JSON.stringify({
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        question: params.question,
        options: params.options ?? []
      }),
      senderDispatchId: dispatch.id,
      runId: params.runId
    })
    const existing = this.getQuestionRaw(id)
    if (existing) return { question: exposeQuestionTimestamps(existing), message }
    this.db
      .prepare(
        `INSERT INTO question_threads (
           message_id, run_id, dispatch_id, asker_handle
         ) VALUES (?, ?, ?, ?)`
      )
      .run(message.id, params.runId, params.dispatchId, params.askerHandle)
    dropReaderlessRunQuestions(this, params.runId)
    const question = this.getQuestionRaw(message.id) as QuestionRow
    const storedMessage = this.getMessageById(message.id) as MessageRow
    return { question: exposeQuestionTimestamps(question), message: storedMessage }
  })
}

export function getQuestion(this: OrchestrationDb, messageId: string): QuestionRow | undefined {
  const question = this.getQuestionRaw(messageId)
  return question ? exposeQuestionTimestamps(question) : undefined
}

export function getQuestionRaw(this: OrchestrationDb, messageId: string): QuestionRow | undefined {
  return this.db.prepare('SELECT * FROM question_threads WHERE message_id = ?').get(messageId) as
    | QuestionRow
    | undefined
}

export function answerQuestion(
  this: OrchestrationDb,
  params: {
    id?: string
    messageId: string
    runId: string
    body: string
    captureSender?: () => string | undefined
  } & (
    | { consumerGeneration: number }
    /** A worker answering its own helper, fenced on its Dispatch instead of the Run's consumer. */
    | { answeredBy: { dispatchId: string; consumerGeneration: number } }
  )
): { question: QuestionRow; message: MessageRow; duplicate: boolean } {
  const answeredBy = 'answeredBy' in params ? params.answeredBy : null
  const byDispatch = answeredBy?.dispatchId ?? null
  const generation = 'consumerGeneration' in params ? params.consumerGeneration : null
  return this.transaction(() => {
    if (generation !== null) {
      this.requireCurrentConsumer(params.runId, generation)
    }
    const question = this.getQuestionRaw(params.messageId)
    if (!question || question.run_id !== params.runId) {
      throw new OrchestrationError(
        'question_not_found',
        `Question ${params.messageId} was not found in Run ${params.runId}.`
      )
    }
    const mailbox = byDispatch === null ? `run:${params.runId}` : `dispatch:${byDispatch}`
    if (this.getMessageById(question.message_id)?.to_handle !== mailbox) {
      throw new OrchestrationError('consumer_fenced', 'This question belongs to another mailbox.')
    }
    if (answeredBy !== null) {
      requireMailboxConsumer(this, {
        runId: params.runId,
        mailboxHandle: mailbox,
        consumerGeneration: answeredBy.consumerGeneration
      })
    }
    if (question.status === 'closed') {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Question ${params.messageId} is closed because its Dispatch is inactive.`
      )
    }
    if (question.status === 'answered') {
      if (question.answer_body !== params.body || !question.answer_message_id ||
          (params.id !== undefined && params.id !== question.answer_message_id)) {
        throw new OrchestrationError(
          'answer_conflict',
          `Question ${params.messageId} already has a different answer.`
        )
      }
      const message = this.getMessageById(question.answer_message_id)
      if (!message) {
        throw new Error(`Recorded answer message ${question.answer_message_id} was not found.`)
      }
      return { question: exposeQuestionTimestamps(question), message, duplicate: true }
    }

    const message = this.insertMessage({
      id: params.id,
      from: mailbox,
      senderDispatchId: byDispatch ?? undefined,
      to: `dispatch:${question.dispatch_id}`,
      subject: 'Re: Question',
      answerSenderSnapshot: params.captureSender?.(),
      body: params.body,
      threadId: question.message_id,
      replyTo: question.message_id,
      runId: params.runId
    })
    this.markAsRead([question.message_id], { kind: 'reply' })
    this.db
      .prepare(
        `UPDATE question_threads
         SET status = 'answered', answer_message_id = ?, answer_body = ?,
             answered_by_generation = ?, answered_at = datetime('now'), awaiting = NULL
         WHERE message_id = ? AND status = 'pending'`
      )
      .run(message.id, params.body, generation ?? answeredBy?.consumerGeneration ?? null, question.message_id)
    const answered = this.getQuestionRaw(question.message_id) as QuestionRow
    const storedMessage = this.getMessageById(message.id) as MessageRow
    return {
      question: exposeQuestionTimestamps(answered),
      message: storedMessage,
      duplicate: false
    }
  })
}

/** Whether the Dispatch's last turn ended on its own pending question: no mail has reached it since it asked. */
export function awaitsAnswerToLatestQuestion(this: OrchestrationDb, dispatchId: string): boolean {
  const row = this.db
    .prepare(
      `SELECT EXISTS (
         SELECT 1 FROM question_threads q JOIN messages asked ON asked.id = q.message_id
          WHERE q.dispatch_id = ? AND q.status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM messages m
               WHERE m.to_handle = 'dispatch:' || q.dispatch_id AND m.sequence > asked.sequence
            )
       ) AS pending`
    )
    .get(dispatchId)
  return row?.pending === 1
}

export function closeQuestionsForDispatch(this: OrchestrationDb, dispatchId: string): string[] {
  const rows = this.db
    .prepare(
      `UPDATE question_threads SET status = 'closed', closed_at = datetime('now'), awaiting = NULL
        WHERE dispatch_id = ? AND status = 'pending' RETURNING message_id`
    )
    .all(dispatchId) as { message_id: string }[]
  return rows.map((row) => row.message_id)
}

export function linkQuestionDispatch(
  this: OrchestrationDb,
  messageId: string,
  dispatchId: string
): void {
  this.transaction(() => {
    const question = this.getQuestionRaw(messageId)
    const dispatch = getMailDispatch(this, dispatchId)
    if (question?.status !== 'pending' || !dispatch || question.run_id !== dispatch.run_id) {
      throw new OrchestrationError('invalid_question_link', 'The question and Dispatch must belong to the same Run.')
    }
    this.db.prepare(
      'INSERT OR IGNORE INTO question_dispatch_links (message_id, dispatch_id) VALUES (?, ?)'
    ).run(messageId, dispatchId)
    noteQuestionEdge(this, { kind: 'dispatch', id: dispatchId })
  })
}

export type QuestionThreadsMethods = {
  linkQuestionDispatch: typeof linkQuestionDispatch
  createQuestion: typeof createQuestion
  getQuestion: typeof getQuestion
  getQuestionRaw: typeof getQuestionRaw
  answerQuestion: typeof answerQuestion
  awaitsAnswerToLatestQuestion: typeof awaitsAnswerToLatestQuestion
  closeQuestionsForDispatch: typeof closeQuestionsForDispatch
}

export function attachQuestionThreads(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    linkQuestionDispatch,
    createQuestion,
    getQuestion,
    getQuestionRaw,
    answerQuestion,
    awaitsAnswerToLatestQuestion,
    closeQuestionsForDispatch
  })
}
