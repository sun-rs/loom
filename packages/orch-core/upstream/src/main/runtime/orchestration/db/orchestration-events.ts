import { EventEmitter } from 'node:events'
import { realpathSync } from 'node:fs'
import type Database from '../../../sqlite/sync-database'
import type { DispatchSessionAddress } from './dispatch-context/dispatch-session-port'

export type OrchEventInput = {
  eventId: string
  type: 'dispatch.claimed' | 'dispatch.started' | 'dispatch.progress' | 'dispatch.settled' | 'dispatch.failed' |
    'dispatch.circuit_broken' | 'question.opened' | 'question.answered' | 'question.closed' |
    'gate.opened' | 'gate.resolved' |
    'mail.queued' | 'mail.accepted' | 'mail.received' | 'mail.consumed' | 'turn.started' | 'turn.completed' | 'mail.stalled'
  objectId: string
  at: number
  runId?: string
  taskId?: string
  dispatchId?: string
  generation?: number
  openId?: string
  cursor?: number
  attemptId?: string
  from?: DispatchSessionAddress
  to?: DispatchSessionAddress
  status?: string
  reason?: string
  evidence?: { openId: string; cursor?: number; finalAnswer?: string }
}
export type OrchEvent = OrchEventInput & { sequence: number }

const wakes = new EventEmitter().setMaxListeners(0)

export function orchestrationEvents(db: Database.Database, path: string) {
  const channel = path === ':memory:' ? Symbol() : realpathSync(path)
  let scheduled = false
  // The TEMP trigger only wakes readers. A wake after rollback sees no committed rows.
  db.function('orch_wake', () => {
    if (!scheduled) queueMicrotask(() => {
      scheduled = false
      wakes.emit(channel)
    })
    scheduled = true
    return null
  })
  db.exec('CREATE TEMP TRIGGER orch_wake AFTER INSERT ON main.orch_events BEGIN SELECT orch_wake(); END')
  return {
    append(event: OrchEventInput): void {
      if (!db.isTransaction) throw new Error('Outbox writes require the business transaction')
      db.prepare(`INSERT INTO orch_events(event_id, task_id, dispatch_id, at, value) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(event_id) DO NOTHING`).run(event.eventId, event.taskId ?? null, event.dispatchId ?? null, event.at, JSON.stringify(event))
    },
    read(after = 0, limit = 100): OrchEvent[] {
      return db.prepare('SELECT sequence, value FROM orch_events WHERE sequence > ? ORDER BY sequence LIMIT ?')
        .all(after, limit).map(row => ({ ...JSON.parse(row.value as string), sequence: row.sequence }))
    },
    activity(taskId: string, dispatchId?: string): number | undefined {
      const row = db.prepare('SELECT max(at) AS at FROM orch_events WHERE task_id = ? AND (dispatch_id IS NULL OR dispatch_id = ?)')
        .get(taskId, dispatchId ?? null)
      return (row?.at ?? undefined) as number | undefined
    },
    subscribe(listener: () => void): () => void {
      wakes.on(channel, listener)
      return () => { wakes.off(channel, listener) }
    }
  }
}
