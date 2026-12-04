// Queue facts must survive even while there is no attached Cube session.
export const MAIL_TRANSPORT_SQL = `
ALTER TABLE structured_mail_sends ADD COLUMN binding TEXT CHECK(binding IS NULL OR json_valid(binding));
CREATE TRIGGER orch_event_mail_queue AFTER INSERT ON messages
WHEN NEW.read = 0 AND NEW.delivery_contract = 'current_delivery'
BEGIN
  INSERT INTO orch_events (event_id, task_id, dispatch_id, at, value)
  SELECT event_id, task_id, dispatch_id, at, json_object(
    'eventId', event_id, 'type', 'mail.queued', 'objectId', NEW.id,
    'at', at, 'runId', NEW.run_id, 'taskId', task_id, 'dispatchId', dispatch_id,
    'generation', generation, 'openId', open_id,
    'to', json_object('runtime', json_extract(target,'$[0]'), 'nativeId', json_extract(target,'$[1]')),
    'from', CASE WHEN json_valid(NEW.from_handle) THEN CASE WHEN json_type(NEW.from_handle) = 'array'
      THEN json_object('runtime', json_extract(NEW.from_handle,'$[0]'), 'nativeId', json_extract(NEW.from_handle,'$[1]')) END END)
  FROM (SELECT 'mail.queued:' || NEW.id AS event_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) AS at,
    d.task_id, d.id AS dispatch_id, d.process_incarnation AS open_id,
    COALESCE(d.consumer_generation, r.consumer_generation) AS generation,
    COALESCE(d.assignee_handle, r.coordinator_handle,
      CASE WHEN r.coordinator_orca_session_id_generation = r.consumer_generation THEN r.coordinator_orca_session_id END) AS target
    FROM runs r LEFT JOIN dispatch_contexts d ON NEW.to_handle = 'dispatch:' || d.id AND d.run_id = r.id
    WHERE r.id = NEW.run_id AND (d.id IS NOT NULL OR NEW.to_handle = 'run:' || r.id))
  WHERE CASE WHEN json_valid(target) THEN json_type(target) = 'array' END;
END;`
