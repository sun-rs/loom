import type Database from '../../../sqlite/sync-database'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction
} from './lifecycle-transition'

export function runLifecycleWriteTransaction<T>(
  db: Database.Database,
  savepoint: string,
  operation: () => T
): T {
  const transaction = beginLifecycleWriteTransaction(db, savepoint)
  try {
    const result = operation()
    if (typeof (result as PromiseLike<unknown> | null | undefined)?.then === 'function') {
      throw new TypeError('SQLite transaction callbacks must be synchronous')
    }
    commitLifecycleWriteTransaction(db, transaction)
    return result
  } catch (error) {
    rollbackLifecycleWriteTransaction(db, transaction)
    throw error
  }
}
