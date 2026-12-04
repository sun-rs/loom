import { closeSync, openSync } from 'node:fs'
import { types } from 'node:util'
import Database from '../../../sqlite/sync-database'
import { attachOrchestrationDbMethods } from './attach-orchestration-db-methods'
import { dispatchSessionAddress, type DispatchSessionPort } from './dispatch-context/dispatch-session-port'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { runLifecycleWriteTransaction } from './lifecycle-write-transaction-runner'
import type { OrchestrationDbMethods } from './orchestration-db-methods'
import { orchestrationEvents } from './orchestration-events'
import { migrate } from './schema/migrate'

class OrchestrationDbCore {
  readonly db: Database.Database
  readonly events: ReturnType<typeof orchestrationEvents>
  private readonly stopWorkerAdmission?: () => void

  constructor(dbPath: string, readonly sessions?: DispatchSessionPort) {
    // Create the empty file with private permissions before SQLite opens it or creates sidecars.
    if (dbPath !== ':memory:' && process.platform !== 'win32') {
      closeSync(openSync(dbPath, 'a', 0o600))
      hardenOrchestrationDatabaseFiles(dbPath)
    }
    this.db = new Database(dbPath)
    try {
      // First, so opening beside another connection's checkpoint waits rather than failing.
      // auto_vacuum before WAL and any table so a new file returns free pages in bounded steps.
      // Truncate WAL back to 8 MiB after checkpoint; temp_store=MEMORY avoids temp-dir failures (#38123).
      // Keep hot B-tree pages resident (32 MiB); avoid mmap_size which conflicts with Windows quit-time
      // file truncation (ERROR_USER_MAPPED_FILE) and POSIX external-connection truncation (SIGBUS).
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA auto_vacuum = INCREMENTAL;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 8388608;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -32768;
      `)
      migrate(this.db)
      this.events = orchestrationEvents(this.db, dbPath)
      hardenOrchestrationDatabaseFiles(dbPath)
      this.stopWorkerAdmission = sessions?.onWorkerAdmission?.(({ key, cursor }, nativeInstance) => {
        if (!key.openId) return
        this.db.prepare(
          `UPDATE dispatch_contexts SET process_incarnation = ?, hist_cursor = ?
           WHERE assignee_handle = ? AND native_instance = ? AND process_incarnation <> ?
             AND status IN ('pending', 'dispatched')`
        ).run(key.openId, cursor ?? null, dispatchSessionAddress(key), nativeInstance, key.openId)
      })
    } catch (error) {
      hardenOrchestrationDatabaseFiles(dbPath)
      this.db.close()
      throw error
    }
  }

  transaction<T>(operation: () => T): T {
    if (types.isAsyncFunction(operation)) {
      throw new TypeError('SQLite transaction callbacks must be synchronous')
    }
    return runLifecycleWriteTransaction(this.db, 'orch_core_write', operation)
  }

  close(): void {
    this.stopWorkerAdmission?.()
    this.db.close()
  }
}

export type OrchestrationDb = OrchestrationDbCore & OrchestrationDbMethods

/** Only the connection: what read queries need, so a reader thread's read-only one runs them too. */
export type OrchestrationDbConnection = Pick<OrchestrationDb, 'db'>

attachOrchestrationDbMethods(OrchestrationDbCore)

// Prototype installation supplies the methods modeled by this construct type.
export const OrchestrationDb = OrchestrationDbCore as new (
  dbPath: (string & {}) | ':memory:',
  sessions?: DispatchSessionPort
) => OrchestrationDb
