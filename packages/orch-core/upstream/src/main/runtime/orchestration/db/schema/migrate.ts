import type Database from '../../../../sqlite/sync-database'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'

const SCHEMA_VERSION = 1

// CREATE TABLE IF NOT EXISTS won't alter existing tables; migrate atomically before bumping user_version.
export function migrate(db: Database.Database): void {
  runLifecycleWriteTransaction(db, 'orch_core_migrate', () => {
    const current = db.pragma('user_version', { simple: true }) as number
    if (current === SCHEMA_VERSION) {
      return
    }
    if (current !== 0) {
      throw new Error(`Unsupported orch-core schema version: ${current}`)
    }
    db.exec(createCoreTablesSql())
    db.exec(createGraphTablesSql())
    db.pragma(`user_version = ${SCHEMA_VERSION}`)
  })
}
