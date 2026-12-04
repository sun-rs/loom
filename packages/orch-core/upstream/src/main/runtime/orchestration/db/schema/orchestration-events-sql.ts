const now = "CAST(unixepoch('subsec') * 1000 AS INTEGER)"
const dispatch = `'runId', NEW.run_id, 'taskId', NEW.task_id, 'dispatchId', NEW.id,
  'generation', NEW.consumer_generation, 'openId', NEW.process_incarnation, 'cursor', NEW.hist_cursor,
  'status', NEW.status, 'reason', COALESCE(NEW.termination_reason, NEW.last_failure)`
const question = `'runId', NEW.run_id, 'taskId', d.task_id, 'dispatchId', NEW.dispatch_id,
  'generation', d.consumer_generation, 'openId', d.process_incarnation`
const gate = `'runId', NEW.run_id, 'taskId', NEW.task_id,
  'generation', (SELECT consumer_generation FROM runs WHERE id = NEW.run_id)`

function trigger(name: string, on: string, type: string, id: string, payload: string, task: string, attempt = 'NULL', from = '', version = id) {
  return `CREATE TRIGGER orch_event_${name} AFTER ${on} BEGIN
    INSERT OR IGNORE INTO orch_events(event_id, task_id, dispatch_id, at, value)
      SELECT ${type} || ':' || ${version}, ${task}, ${attempt}, ${now},
        json_object('eventId', ${type} || ':' || ${version}, 'type', ${type}, 'objectId', ${id}, 'at', ${now}, ${payload}) ${from};
  END;`
}

export const ORCHESTRATION_EVENTS_SQL = `
CREATE TABLE orch_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  task_id TEXT,
  dispatch_id TEXT,
  at INTEGER NOT NULL,
  value TEXT NOT NULL
);
CREATE INDEX orch_events_task ON orch_events(task_id, dispatch_id, at);
${trigger('claim', 'INSERT ON dispatch_contexts', "'dispatch.claimed'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id')}
${trigger('start', "UPDATE OF status ON dispatch_contexts WHEN NEW.status = 'dispatched' AND OLD.status = 'pending'",
  "'dispatch.started'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id')}
${trigger('progress', 'UPDATE OF progress_updated_at ON dispatch_contexts WHEN NEW.progress_updated_at IS NOT NULL AND NEW.progress_updated_at IS NOT OLD.progress_updated_at',
  "'dispatch.progress'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id', '', "NEW.id || ':' || NEW.progress_updated_at")}
${trigger('settle', "UPDATE OF status ON dispatch_contexts WHEN NEW.status IN ('completed', 'failed', 'circuit_broken') AND OLD.status <> NEW.status",
  "'dispatch.settled'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id')}
${trigger('fail', "UPDATE OF status ON dispatch_contexts WHEN NEW.status IN ('failed', 'circuit_broken') AND OLD.status <> NEW.status",
  "'dispatch.failed'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id')}
${trigger('circuit', "UPDATE OF status ON dispatch_contexts WHEN NEW.status = 'circuit_broken' AND OLD.status <> NEW.status",
  "'dispatch.circuit_broken'", 'NEW.id', dispatch, 'NEW.task_id', 'NEW.id')}
${trigger('question_open', 'INSERT ON question_threads',
  "'question.opened'", 'NEW.message_id', question, 'd.task_id', 'NEW.dispatch_id', 'FROM dispatch_contexts d WHERE d.id = NEW.dispatch_id')}
${trigger('question_end', "UPDATE OF status ON question_threads WHEN OLD.status = 'pending' AND NEW.status <> OLD.status",
  "'question.' || NEW.status", 'NEW.message_id', question, 'd.task_id', 'NEW.dispatch_id', 'FROM dispatch_contexts d WHERE d.id = NEW.dispatch_id')}
${trigger('gate_open', 'INSERT ON decision_gates', "'gate.opened'", 'NEW.id', gate, 'NEW.task_id')}
${trigger('gate_end', "UPDATE OF status ON decision_gates WHEN OLD.status = 'pending' AND NEW.status <> OLD.status",
  "'gate.resolved'", 'NEW.id', gate + ", 'status', NEW.status", 'NEW.task_id')}
`;
