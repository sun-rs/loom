import { closeSync, openSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { serialize } from 'node:v8';
import type { HistEntry, SessionKey } from './index.ts';

type Body = Pick<HistEntry, 'source' | 'body'>;
type Head = { runtime: string; nativeId: string; firstCursor: number; lastCursor: number; lastAt: string; segments: number };
type PageRow = {
  lastCursor: number; pruned: number; cursor: number | null; openId: string;
  at: string; source: HistEntry['source']; body: Uint8Array;
};
function transaction(db: DatabaseSync, write: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    write();
    db.exec('COMMIT');
  } catch (error) {
    // Orca's lifecycle rollback guard preserves the original disk-full or I/O error.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function openStore(path: string, readOnly: boolean) {
  let lease: DatabaseSync | undefined;
  let database: DatabaseSync | undefined;
  try {
    if (!readOnly && path !== ':memory:') {
      closeSync(openSync(path, 'a', 0o600));
      path = realpathSync(path);
      // A separate SQLite lock leaves WAL readers free and is released on process exit.
      lease = new DatabaseSync(path + '.writer');
      lease.exec('BEGIN IMMEDIATE');
    }
    const db = database = new DatabaseSync(path, { readOnly });
    db.exec('PRAGMA busy_timeout = 250');
    if (!readOnly) db.exec(`
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS sessions (
        runtime TEXT, native_id TEXT, open_id TEXT NOT NULL,
        last_cursor INTEGER NOT NULL, last_at TEXT NOT NULL, segments INTEGER NOT NULL,
        pruned INTEGER NOT NULL DEFAULT 0, stored_at INTEGER NOT NULL,
        PRIMARY KEY (runtime, native_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS entries (
        runtime TEXT, native_id TEXT, cursor INTEGER, open_id TEXT NOT NULL, at TEXT NOT NULL,
        source TEXT NOT NULL, body BLOB NOT NULL, stored_at INTEGER NOT NULL,
        PRIMARY KEY (runtime, native_id, cursor)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS entries_expiry ON entries (stored_at);
    `);
    const heads = db.prepare(`
      SELECT runtime, native_id AS nativeId, last_cursor AS lastCursor, last_at AS lastAt, segments,
        COALESCE((SELECT min(cursor) FROM entries e WHERE e.runtime = s.runtime AND e.native_id = s.native_id),
          last_cursor + 1) AS firstCursor
      FROM sessions s ORDER BY runtime, native_id
    `);
    const last = db.prepare('SELECT last_cursor FROM sessions WHERE runtime = ? AND native_id = ?');
    const page = db.prepare(`
      SELECT s.last_cursor AS lastCursor, s.pruned, e.cursor, e.open_id AS openId, e.at, e.source, e.body
      FROM sessions s LEFT JOIN entries e ON e.runtime = s.runtime AND e.native_id = s.native_id
        AND e.cursor BETWEEN ? AND ?
      WHERE s.runtime = ? AND s.native_id = ? ORDER BY e.cursor LIMIT ?
    `);
    const advance = readOnly ? undefined : db.prepare(`
      INSERT INTO sessions (runtime, native_id, open_id, last_cursor, last_at, segments, stored_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(runtime, native_id) DO UPDATE SET
        segments = segments + (open_id <> excluded.open_id), open_id = excluded.open_id,
        last_cursor = last_cursor + excluded.last_cursor, last_at = excluded.last_at,
        stored_at = max(stored_at, excluded.stored_at)
      RETURNING last_cursor, stored_at
    `);
    const insert = readOnly ? undefined : db.prepare('INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const expire = readOnly ? undefined : db.prepare(`
      WITH expired AS MATERIALIZED (
        SELECT runtime, native_id, max(cursor) AS cursor FROM entries WHERE stored_at <= ?
        GROUP BY runtime, native_id
      )
      UPDATE sessions AS s SET pruned = expired.cursor FROM expired
      WHERE s.runtime = expired.runtime AND s.native_id = expired.native_id
    `);
    const remove = readOnly ? undefined : db.prepare('DELETE FROM entries WHERE stored_at <= ?');
    return {
      sessions: () => heads.all() as unknown as Head[],
      last: (key: SessionKey) => Number(last.get(key.runtime, key.nativeId)?.last_cursor ?? 0),
      page: (key: SessionKey, from: number, to: number, limit: number) =>
        page.all(from, to, key.runtime, key.nativeId, limit) as unknown as PageRow[],
      append(key: SessionKey & { openId: string }, at: string, entries: readonly Body[]) {
        if (!advance || !insert) throw new Error('history is read-only');
        const { runtime, nativeId, openId } = key;
        const prepared = entries.map(({ source, body }) => ({ source, bytes: serialize(body) }));
        transaction(db, () => {
          const head = advance.get(runtime, nativeId, openId, entries.length, at, Date.now())!;
          let cursor = Number(head.last_cursor) - entries.length;
          for (const { source, bytes } of prepared) {
            insert.run(runtime, nativeId, ++cursor, openId, at, source, bytes, head.stored_at);
          }
        });
      },
      prune(cutoff: number) {
        if (!expire || !remove) throw new Error('history is read-only');
        transaction(db, () => {
          expire.run(cutoff);
          remove.run(cutoff);
        });
        db.exec('PRAGMA incremental_vacuum(128)');
      },
      close() {
        try { db.close(); } finally { lease?.close(); }
      },
    };
  } catch (error) {
    try { database?.close(); } finally { lease?.close(); }
    throw error;
  }
}
