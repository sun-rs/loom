import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const limits = Object.freeze({ codex: 40, agy: 12, opencode: 8, kimi: 8, pi: 8, claude: 4 });
const inputMethods = new Set(['turn/start', 'turn/steer', 'thread/queue/add', 'thread/queue/start']);

export function initializeBudget(path) {
  assert.ok(!existsSync(path), 'Budget already exists');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE reservations (
        id INTEGER PRIMARY KEY, runtime TEXT NOT NULL, scope TEXT NOT NULL, method TEXT NOT NULL,
        pid INTEGER NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE blocked (runtime TEXT, scope TEXT, method TEXT, pid INTEGER, at INTEGER);
      CREATE TABLE supervisors (pid INTEGER PRIMARY KEY);`);
  } finally { db.close(); }
}

function writer() {
  const path = process.env.LIVE_SMOKE_BUDGET;
  assert.ok(path && existsSync(path), 'Missing live smoke budget');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=3000');
  return db;
}

export function reserve(runtime, method) {
  assert.ok(Object.hasOwn(limits, runtime), 'Unknown budget runtime');
  const db = writer();
  try {
    const scope = process.env.LIVE_SMOKE_SCOPE;
    const scopeLimit = runtime === 'codex' && scope === 'codex-tui' ? 5 : limits[runtime];
    const args = [runtime, scope, method, process.pid, Date.now()];
    const reservation = db.prepare(`
      INSERT INTO reservations (runtime, scope, method, pid, at)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM reservations WHERE runtime = ?) < ?
      AND (SELECT count(*) FROM reservations WHERE runtime = ? AND scope = ?) < ?
      RETURNING id
    `).get(...args, runtime, limits[runtime], runtime, scope, scopeLimit);
    if (!reservation) db.prepare('INSERT INTO blocked VALUES (?, ?, ?, ?, ?)').run(...args);
    return Boolean(reservation);
  } finally { db.close(); }
}

export function takeTurn(runtime, method) {
  assert.ok(reserve(runtime, method), runtime + ' turn budget exhausted');
}

export function budgetStatus(path = process.env.LIVE_SMOKE_BUDGET) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      limits,
      used: db.prepare('SELECT runtime, scope, method, count(*) AS count FROM reservations GROUP BY runtime, scope, method').all(),
      blocked: db.prepare('SELECT * FROM blocked').all(),
      supervisors: db.prepare('SELECT pid FROM supervisors ORDER BY pid').all().map(row => row.pid),
    };
  } finally { db.close(); }
}

export function installBudget(Socket) {
  const db = writer();
  try { db.prepare('INSERT INTO supervisors VALUES (?)').run(process.pid); }
  finally { db.close(); }
  const send = Socket.prototype.send;
  Socket.prototype.send = function (text) {
    if (!this.alive) return send.call(this, text);
    const { method } = JSON.parse(text);
    if (inputMethods.has(method) && !reserve('codex', method)) {
      this.close(1008);
      return Promise.resolve(false);
    }
    return send.call(this, text);
  };
}

if (process.argv[1] === import.meta.filename) takeTurn(process.argv[2], process.argv[3]);
