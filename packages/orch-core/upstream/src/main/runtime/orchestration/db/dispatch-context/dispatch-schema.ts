import type Database from '../../../../sqlite/sync-database'
import { migrateMutationReceiptCapacity } from '../mutation-receipts/mutation-receipt-capacity'

export function createDispatchTables(db: Database.Database): void {
  db.exec(`
CREATE TABLE dispatch_contexts (
  id                  TEXT PRIMARY KEY NOT NULL,
  run_id              TEXT NOT NULL REFERENCES runs(id),
  task_id             TEXT NOT NULL REFERENCES tasks(id),
  assignee_handle     TEXT NOT NULL,
  process_incarnation TEXT NOT NULL,
  delivery_channel    TEXT NOT NULL CHECK(delivery_channel IN ('tui', 'durable', 'prompt')),
  hist_cursor         INTEGER,
  retry_of_dispatch_id TEXT REFERENCES dispatch_contexts(id),
  creator_dispatch_id TEXT REFERENCES dispatch_contexts(id),
  creator_handle      TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'dispatched', 'completed', 'failed', 'circuit_broken')),
  failure_count       INTEGER NOT NULL DEFAULT 0,
  last_failure        TEXT,
  termination_reason  TEXT,
  depth               INTEGER NOT NULL CHECK(depth >= 1),
  consumer_generation INTEGER NOT NULL DEFAULT 0,
  dispatched_at       TEXT,
  completed_at        TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  last_heartbeat_at   TEXT,
  progress_note       TEXT,
  progress_updated_at TEXT,
  report_outcome      TEXT CHECK(report_outcome IN ('succeeded', 'failed')),
  report_result       TEXT
);

CREATE INDEX idx_dispatch_task ON dispatch_contexts(task_id);
CREATE UNIQUE INDEX idx_dispatch_active_task ON dispatch_contexts(task_id)
  WHERE status IN ('pending', 'dispatched');
CREATE UNIQUE INDEX idx_dispatch_active_assignee_handle ON dispatch_contexts(assignee_handle)
  WHERE status IN ('pending', 'dispatched');

CREATE TABLE IF NOT EXISTS mutation_receipts (
  caller_fingerprint  TEXT NOT NULL,
  request_id          TEXT NOT NULL,
  method              TEXT NOT NULL,
  payload_hash        TEXT NOT NULL,
  state               TEXT NOT NULL DEFAULT 'pending'
    CHECK(state IN ('pending', 'completed')),
  receipt             TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (caller_fingerprint, request_id)
);

CREATE TABLE IF NOT EXISTS mutation_caller_identities (
  transport           TEXT PRIMARY KEY,
  caller_fingerprint  TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS worker_dispatches (
  dispatch_id            TEXT PRIMARY KEY NOT NULL REFERENCES dispatch_contexts(id),
  runtime_epoch          TEXT,
  state                  TEXT NOT NULL DEFAULT 'starting'
    CHECK(state IN (
      'starting', 'ready', 'start_unknown', 'failed', 'succeeded',
      'stopping', 'stop_unknown', 'stopped', 'abandoned'
    )),
  stage                  TEXT NOT NULL DEFAULT 'accepted',
  worktree_id            TEXT,
  agent_terminal_handle  TEXT,
  setup_state            TEXT NOT NULL DEFAULT 'not_applicable',
  effects                TEXT NOT NULL DEFAULT '[]',
  residual_resources     TEXT NOT NULL DEFAULT '[]',
  start_options          TEXT NOT NULL DEFAULT '{}',
  last_error             TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_worker_dispatches_recoverable
  ON worker_dispatches(dispatch_id)
  WHERE state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown');

CREATE TABLE dispatch_failure_facts (
  sequence       INTEGER PRIMARY KEY,
  event_id       TEXT NOT NULL UNIQUE,
  dispatch_id    TEXT NOT NULL REFERENCES dispatch_contexts(id),
  run_id         TEXT NOT NULL REFERENCES runs(id),
  task_id        TEXT NOT NULL REFERENCES tasks(id),
  kind           TEXT NOT NULL CHECK(kind IN ('dispatch.failed', 'circuit_broken')),
  failure_count  INTEGER NOT NULL,
  reason         TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
  `)
  migrateMutationReceiptCapacity(db)
}
