export function fakePorts() {
  let n = 0;
  let rows = [];
  const log = [];
  const listeners = new Set();
  const state = {
    subscribe(listener, { signal } = {}) {
      if (signal?.aborted) return () => {};
      listener({ type: 'snapshot', rows });
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot() { return rows; },
  };
  const put = records => { rows = records; };
  const emit = event => { for (const listener of listeners) listener(event); };
  const session = {
    async open(spec) {
      log.push(['open', spec]);
      n++;
      return { ...spec, model: spec.model ?? 'default', sessionId: `fresh-${n}`, launchId: `launch-new-${n}`,
        oarId: `host-new-${n}` };
    },
    async resume(record, overrides = {}) {
      log.push(['resume', record.sessionId]);
      n++;
      return { ...record, launchId: `launch-resume-${n}`, oarId: `host-resume-${n}`, effort: overrides.effort };
    },
    async close(record, { mode = 'graceful' } = {}) {
      log.push(['close', record.launchId, mode]);
      return { closed: true, remainingPids: [] };
    },
    async verifyIdentity(record, expected = {}) {
      log.push(['verify', record.launchId]);
      return { ok: (expected.sessionId ?? record.sessionId) === record.sessionId, differences: [] };
    },
  };
  const reminders = {
    add(input = {}) { log.push(['reminder', input]); return { id: 'notice-one' }; },
    done(id, reason) { log.push(['done', id, reason]); },
    list(options) { return { count: 0, items: [], options }; },
    onDeliveryEvent(event) { log.push(['delivery-event', event]); },
  };
  return { session, state, reminders, log, put, emit };
}
