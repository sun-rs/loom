import type Database from '../../../../sqlite/sync-database'
import { createDispatchTables } from '../dispatch-context/dispatch-schema'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { MAILBOX_TABLES_SQL } from '../messages/create-mailbox-tables-sql'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'
import { MAIL_TRANSPORT_SQL } from './mail-transport-sql'
import { ORCHESTRATION_EVENTS_SQL } from './orchestration-events-sql'

const SCHEMA_VERSION = 3

// CREATE TABLE IF NOT EXISTS won't alter existing tables; migrate atomically before bumping user_version.
export function migrate(db: Database.Database): void {
  runLifecycleWriteTransaction(db, 'orch_core_migrate', () => {
    const current = db.pragma('user_version', { simple: true }) as number
    if (current === SCHEMA_VERSION) {
      return
    }
    if (current !== 0 && current !== 1 && current !== 2) {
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
    db.exec(ORCHESTRATION_EVENTS_SQL)
    db.exec(MAIL_TRANSPORT_SQL)
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  })
}
