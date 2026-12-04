import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const decode = row => row && JSON.parse(row.value);
const storePath = directory => join(directory, 'reminders.sqlite');

export function readTodos(directory) {
  const path = storePath(directory);
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT value FROM todos WHERE status IN ('open', 'done') ORDER BY rowid").all().map(decode);
  } finally { db.close(); }
}

export function openStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = storePath(directory);
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA synchronous = FULL;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY, key TEXT NOT NULL, status TEXT NOT NULL, value TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS open_key ON todos(key) WHERE status = 'open';
      CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS phase_watches (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS event_watermark (id INTEGER PRIMARY KEY, sequence INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS delivery_watches (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      COMMIT;
    `);
    const put = db.prepare(`INSERT INTO todos VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, value = excluded.value`);
    const get = db.prepare("SELECT value FROM todos WHERE id = ? AND status IN ('open', 'done')");
    const find = db.prepare("SELECT value FROM todos WHERE key = ? AND status = 'open'");
    const byStatus = db.prepare('SELECT value FROM todos WHERE status = ? ORDER BY rowid');
    const mark = db.prepare('INSERT OR IGNORE INTO seen VALUES (?)');
    const watermark = db.prepare('SELECT sequence FROM event_watermark WHERE id = 1');
    const advance = db.prepare('INSERT OR REPLACE INTO event_watermark VALUES (1, ?)');
    const store = {
      watermark: () => watermark.get()?.sequence ?? 0,
      advance: sequence => advance.run(sequence),
      save: todo => put.run(todo.id, todo.key, todo.status, JSON.stringify(todo)),
      get: id => decode(get.get(id)),
      find: key => decode(find.get(key)),
      todos: status => byStatus.all(status).map(decode),
      mark: key => mark.run(key).changes > 0,
      transaction(action) {
        db.exec('BEGIN');
        try {
          const result = action();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      close: () => db.close(),
    };
    for (const [name, table] of [['watches', 'phase_watches'], ['monitor', 'delivery_watches'], ['outbox', 'outbox'], ['incidents', 'incidents']]) {
      const all = db.prepare(`SELECT value FROM ${table} ORDER BY rowid`);
      const get = db.prepare(`SELECT value FROM ${table} WHERE id = ?`);
      const save = db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`);
      const remove = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
      store[name] = {
        all: () => all.all().map(decode),
        get: id => decode(get.get(id)),
        save: entry => save.run(entry.id, JSON.stringify(entry)),
        remove: id => remove.run(id),
      };
    }
    return store;
  } catch (error) {
    db.close();
    throw error;
  }
}
