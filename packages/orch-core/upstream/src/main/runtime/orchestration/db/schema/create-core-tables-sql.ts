export function createCoreTablesSql(): string {
  return `
CREATE TABLE runs (
  id                    TEXT PRIMARY KEY NOT NULL,
  objective             TEXT NOT NULL,
  coordinator_handle    TEXT,
  coordinator_pane_key  TEXT,
  -- Bare Orca session id the coordinator is addressed by, when it has one (today only structured
  -- sessions); for a /clear'd chat, its lineage root's.
  coordinator_orca_session_id TEXT,
  -- The consumer_generation coordinator_orca_session_id was written at; the id counts only while they
  -- are equal (run-coordinator-orca-session). So bump consumer_generation for a rebind or unbind only.
  coordinator_orca_session_id_generation INTEGER,
  consumer_generation   INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_runs_created ON runs(created_at, id);
CREATE INDEX idx_runs_current_pane_exact ON runs(coordinator_pane_key)
  WHERE coordinator_pane_key IS NOT NULL;
CREATE INDEX idx_runs_current_pane_leaf
  ON runs(substr(coordinator_pane_key, instr(coordinator_pane_key, ':') + 1))
  WHERE coordinator_pane_key IS NOT NULL AND instr(coordinator_pane_key, ':') > 1;
CREATE INDEX idx_runs_coordinator_session ON runs(coordinator_orca_session_id);
  `
}
