import type Database from '../../../../sqlite/sync-database'
import { createDispatchTables } from '../dispatch-context/dispatch-schema'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { MAILBOX_TABLES_SQL } from '../messages/create-mailbox-tables-sql'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'
import { MAIL_TRANSPORT_SQL } from './mail-transport-sql'
import { ORCHESTRATION_EVENTS_SQL } from './orchestration-events-sql'

const SCHEMA_VERSION = 4

// CREATE TABLE IF NOT EXISTS won't alter existing tables; migrate atomically before bumping user_version.
export function migrate(db: Database.Database): void {
  runLifecycleWriteTransaction(db, 'orch_core_migrate', () => {
    const current = db.pragma('user_version', { simple: true }) as number
    if (current === SCHEMA_VERSION) {
      return
    }
    if (current < 0 || current > SCHEMA_VERSION) {
      throw new Error(`Unsupported orch-core schema version: ${current}`)
    }
    if (current === 0) {
      db.exec(createCoreTablesSql())
      db.exec(createGraphTablesSql())
    }
    if (current < 2) {
      createDispatchTables(db)
      db.exec(MAILBOX_TABLES_SQL)
    }
    if (current < 3) {
      db.exec(ORCHESTRATION_EVENTS_SQL + MAIL_TRANSPORT_SQL)
    } else {
      // v3 could retire a completed send while the original recipient's mail was still unread.
      db.exec(`INSERT OR IGNORE INTO structured_mail_sends
        (mailbox_handle, message_id, session_id, operation_id, minted_at_ms)
        SELECT m.to_handle, m.id, json_array(e.value ->> '$.to.runtime', e.value ->> '$.to.nativeId'),
          e.value ->> '$.attemptId', e.at
        FROM orch_events e JOIN messages m ON m.id = e.value ->> '$.objectId'
        WHERE e.value ->> '$.type' = 'mail.accepted' AND m.read = 0
          AND json_type(e.value, '$.to.runtime') = 'text' AND json_type(e.value, '$.to.nativeId') = 'text'`)
    }
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN native_instance TEXT')
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  })
}
