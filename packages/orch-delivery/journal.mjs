import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openJournal(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'delivery.sqlite');
  closeSync(openSync(file, 'a', 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA synchronous = FULL;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS working (address TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL);
      COMMIT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  const message = db.prepare('INSERT OR REPLACE INTO messages VALUES (?, ?)');
  const working = db.prepare('INSERT OR REPLACE INTO working VALUES (?, ?)');
  const removeWorking = db.prepare('DELETE FROM working WHERE address = ?');
  const append = db.prepare('INSERT INTO events (value) VALUES (?)');
  const first = db.prepare('SELECT id, value FROM events ORDER BY id LIMIT 1');
  const ack = db.prepare('DELETE FROM events WHERE id = ?');
  return {
    messages: db.prepare('SELECT value FROM messages').all().map(row => JSON.parse(row.value)),
    working: new Map(db.prepare('SELECT address, value FROM working').all().map(row => [row.address, JSON.parse(row.value)])),
    saveBatch(entries) {
      db.exec('BEGIN');
      try {
        for (const { record, event } of entries) {
          if (record) message.run(record.id, JSON.stringify(record));
          if (event) append.run(JSON.stringify(event));
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    episode(address, episode, event) {
      db.exec('BEGIN');
      try {
        if (episode) working.run(address, JSON.stringify(episode));
        else removeWorking.run(address);
        if (event) append.run(JSON.stringify(event));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    next() {
      const row = first.get();
      return row && { ...JSON.parse(row.value), eventId: row.id };
    },
    ack: id => ack.run(id),
    close: () => db.close(),
  };
}
