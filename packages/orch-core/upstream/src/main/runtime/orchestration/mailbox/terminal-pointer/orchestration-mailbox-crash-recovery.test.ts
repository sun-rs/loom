import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'

const temporaryDirectories: string[] = []

describe('orchestration mailbox crash recovery', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps reserved mail available to an explicit check after reopening', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-mailbox-reservation-crash-'))
    temporaryDirectories.push(directory)
    const dbPath = join(directory, 'orchestration.db')
    const firstDb = new OrchestrationDb(dbPath)
    const run = firstDb.createRun({ objective: 'Lost response', coordinatorHandle: 'recipient' })
    const params = {
      runId: run.id,
      mailboxHandle: `run:${run.id}`,
      consumerGeneration: run.consumer_generation
    }
    const message = firstDb.insertMessage({
      runId: run.id,
      from: 'sender',
      to: params.mailboxHandle,
      subject: 'Visible before settlement'
    })
    const reservation = {
      mailbox_handle: params.mailboxHandle,
      message_id: message.id,
      session_id: 'session',
      operation_id: 'input-1',
      minted_at_ms: Date.now()
    }
    expect(firstDb.reserveStructuredMailSend(reservation)).toBe(true)
    const delivery = firstDb.getOrCreateMailboxDelivery(params)!
    firstDb.close()

    const restartedDb = new OrchestrationDb(dbPath)
    try {
      expect(restartedDb.getMessageById(message.id)).toMatchObject({
        read: 0,
        delivered_at: null
      })
      expect(restartedDb.getStructuredMailSend(params.mailboxHandle, message.id)).toEqual(reservation)
      expect(restartedDb.getUndeliveredUnreadMessages(params.mailboxHandle)).toEqual([])
      const checked = restartedDb.getOrCreateMailboxDelivery(params)
      expect(checked).toMatchObject({ replayed: true, delivery: { id: delivery.delivery.id } })
      expect(checked?.messages).toEqual([expect.objectContaining({ id: message.id })])
    } finally {
      restartedDb.close()
    }
  })
})
