export const MAILBOX_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS messages (
  id            TEXT NOT NULL,
  run_id        TEXT NOT NULL REFERENCES runs(id),
  delivery_contract TEXT NOT NULL DEFAULT 'current_delivery'
    CHECK(delivery_contract IN ('current_delivery', 'audit_only')),
  from_handle   TEXT NOT NULL,
  to_handle     TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  type          TEXT NOT NULL DEFAULT 'status'
    CHECK(type IN (
      'status', 'dispatch', 'worker_done', 'merge_ready',
      'escalation', 'handoff', 'decision_gate', 'question', 'heartbeat'
    )),
  priority      TEXT NOT NULL DEFAULT 'normal'
    CHECK(priority IN ('normal', 'high', 'urgent')),
  thread_id     TEXT,
  payload       TEXT,
  read          INTEGER NOT NULL DEFAULT 0,
  sequence      INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at  TEXT,
  sender_pane_key TEXT,
  answer_sender_snapshot TEXT,
  reply_to TEXT REFERENCES messages(id),
  sender_dispatch_id TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_id ON messages(id);
CREATE INDEX IF NOT EXISTS idx_inbox ON messages(to_handle, read);
CREATE INDEX IF NOT EXISTS idx_thread ON messages(thread_id);

CREATE INDEX idx_messages_run_sequence ON messages(run_id, sequence);
CREATE INDEX idx_messages_run_inbox ON messages(run_id, to_handle, read, sequence);

CREATE TABLE IF NOT EXISTS deliveries (
  id                    TEXT PRIMARY KEY NOT NULL,
  run_id                TEXT NOT NULL REFERENCES runs(id),
  mailbox_handle        TEXT NOT NULL,
  consumer_generation   INTEGER NOT NULL,
  operation_id          TEXT,
  operation_payload     TEXT,
  message_ids           TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'outstanding'
    CHECK(status IN ('outstanding', 'acknowledged', 'fenced')),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  acknowledged_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_deliveries_run_created
  ON deliveries(run_id, created_at);


CREATE UNIQUE INDEX idx_deliveries_operation
  ON deliveries(run_id, mailbox_handle, operation_id) WHERE operation_id IS NOT NULL;

  CREATE INDEX IF NOT EXISTS idx_deliveries_one_outstanding
    ON deliveries(run_id, mailbox_handle) WHERE status = 'outstanding';
  CREATE VIEW IF NOT EXISTS outstanding_deliveries AS
    SELECT * FROM deliveries
    WHERE status = 'outstanding'
      AND EXISTS (
        SELECT 1 FROM json_each(deliveries.message_ids) AS member
        JOIN messages ON messages.id = member.value WHERE messages.read = 0
      );
CREATE TRIGGER trg_deliveries_one_outstanding
    AFTER INSERT ON deliveries
    WHEN EXISTS (
      SELECT 1 FROM outstanding_deliveries
       WHERE run_id = NEW.run_id AND mailbox_handle = NEW.mailbox_handle LIMIT 1 OFFSET 1
    )
    BEGIN
      SELECT RAISE(ABORT, 'Mailbox already has an outstanding delivery');
    END;

-- One row per orchestration message a chat session holds but has not yet been handed. Persisted
-- because the operation id is the send's idempotency key and the only way to find its queued card.
CREATE TABLE IF NOT EXISTS structured_mail_sends (
  mailbox_handle TEXT NOT NULL,
  message_id     TEXT NOT NULL REFERENCES messages(id),
  session_id     TEXT NOT NULL,
  operation_id   TEXT NOT NULL,
  minted_at_ms   INTEGER NOT NULL,
  PRIMARY KEY (mailbox_handle, message_id)
);
CREATE INDEX IF NOT EXISTS idx_structured_mail_sends_session ON structured_mail_sends(session_id);
CREATE INDEX IF NOT EXISTS idx_structured_mail_sends_message ON structured_mail_sends(message_id);

CREATE TABLE IF NOT EXISTS question_threads (
  message_id                TEXT PRIMARY KEY NOT NULL REFERENCES messages(id),
  run_id                    TEXT NOT NULL REFERENCES runs(id),
  dispatch_id               TEXT NOT NULL,
  asker_handle              TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'answered', 'closed')),
  answer_message_id         TEXT,
  answer_body               TEXT,
  answered_by_generation    INTEGER,
  created_at                TEXT NOT NULL DEFAULT (datetime('now')),
  answered_at               TEXT,
  closed_at                 TEXT,
  taken_by                  TEXT,
  awaiting                  INTEGER,
  told                      TEXT
);

CREATE INDEX IF NOT EXISTS idx_questions_dispatch_status
  ON question_threads(dispatch_id, status);

CREATE INDEX idx_question_threads_awaiting ON question_threads(taken_by) WHERE awaiting = 1;

CREATE TABLE question_dispatch_links (
  message_id TEXT NOT NULL REFERENCES question_threads(message_id),
  dispatch_id TEXT NOT NULL,
  PRIMARY KEY (message_id, dispatch_id)
);
CREATE INDEX idx_question_dispatch_links_dispatch ON question_dispatch_links(dispatch_id);

CREATE TABLE IF NOT EXISTS decision_gates (
  id            TEXT PRIMARY KEY NOT NULL,
  run_id        TEXT NOT NULL REFERENCES runs(id),
  task_id       TEXT NOT NULL REFERENCES tasks(id),
  question      TEXT NOT NULL,
  options       TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'resolved', 'timeout')),
  resolution    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_gates_task ON decision_gates(task_id);
CREATE INDEX IF NOT EXISTS idx_gates_status ON decision_gates(status);

CREATE TRIGGER trg_tasks_pending_gate
BEFORE UPDATE OF status ON tasks
WHEN NEW.status <> 'blocked' AND EXISTS (
  SELECT 1 FROM decision_gates WHERE task_id = NEW.id AND status = 'pending'
)
BEGIN
  SELECT RAISE(ABORT, 'Task has a pending decision gate');
END;
`
