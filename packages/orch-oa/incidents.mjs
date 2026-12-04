import { incidentRules } from './incident-rules.mjs';
import { addressOf } from './sources.mjs';

export function createIncidents({ store, sources, history, sendNotice, sender, options, validAddress, report, schedule, sendRetryMs }) {
  const { escalation, finalNotifier, finalRecipient = finalNotifier && 'final', healthAfter = 300_000,
    notifyDeliveryAfter = 60_000, confirmAfter = 300_000, ownerFor } = options;
  const rules = incidentRules({ healthAfter, notifyDeliveryAfter, confirmAfter, ownerFor, routes(owner) {
    if (typeof owner === 'string') return [owner];
    const addresses = escalation(owner);
    if (!validAddress(owner) || !Array.isArray(addresses) || addresses.some(to => !validAddress(to))) {
      throw new TypeError('无效的事故升级链');
    }
    const route = [...new Map([owner, ...addresses].map(to => [addressOf(to), to])).values()];
    return finalRecipient ? [...route, finalRecipient] : route;
  } });
  const rows = store.incidents;

  function closedNormally(row) {
    if (row.status === 'released') return true;
    if (row.nativeFault?.kind !== 'exited') return false;
    const { cursor } = row.nativeFault;
    const rootRecord = ({ key, source, body }) => key.openId === row.openId && source === 'oar-record' &&
      body.sessionId === row.nativeId && body.agentPath?.length === 0 && body;
    const [entry] = history.read({ key: row, from: cursor, to: cursor });
    const exit = entry && rootRecord(entry);
    if (exit?.kind !== 'response' || exit.body.kind !== 'exited' || exit.body.code !== 0 || !exit.requestId) return false;
    // An owned process can answer dispose with its exit record instead of a release response.
    for (const entry of history.read({ key: row, to: cursor - 1 })) {
      const request = rootRecord(entry);
      if (request?.kind === 'request' && request.direction === 'toRuntime' &&
          request.body.kind === 'dispose' && request.id === exit.requestId) return true;
    }
    return false;
  }

  function reconcile(now, snapshot) {
    const { changes, notifications, next } = rules.proposals({ faults: sources.faults(), incidents: rows.all(),
      status: new Map(snapshot.map(row => [addressOf(row), closedNormally(row) ? { ...row, nativeFault: undefined } : row])),
      todos: new Map(store.todos('open').map(todo => [todo.id, todo])),
      recoveredBetween(row, cursor) {
        for (const { source, body: record } of history.read({ key: row, from: cursor + 1, to: row.nativeFault.cursor - 1 })) {
          if (source !== 'oar-record' || record.sessionId !== row.nativeId || record.agentPath.length) continue;
          if (record.kind === 'response' && record.body.kind === 'exited') return true;
          if (record.kind !== 'frame') continue;
          const evidence = record.body.native?.evidence;
          const state = record.body.type === 'tui/status' ? evidence?.snapshot?.state :
            record.body.type === 'tui/coverage' ? evidence?.state : undefined;
          if (state !== row.nativeFault.kind && ['idle', 'working', 'done', 'closed', 'error', 'blocked'].includes(state)) return true;
        }
        return false;
      },
      receipt: sources.receipt,
    }, now);
    for (const [id, patch] of changes) rows.save({ ...rows.get(id), ...patch });
    for (const notice of notifications) store.outbox.save({ ...notice, retryAt: now });
    return next;
  }

  function submit(batch, now) {
    const { id, incidentId, tier, recipient } = batch;
    const incident = rows.get(incidentId);
    if (incident?.state !== 'open' || incident.tier !== tier) {
      store.outbox.remove(id);
      return Infinity;
    }
    let receivedAt;
    try {
      if (typeof recipient === 'string') {
        if (recipient === finalRecipient)
          receivedAt = finalNotifier?.({ ...incident.notices[tier], kind: incident.kind, subject: incident.subject });
        if (receivedAt !== undefined && (!Number.isSafeInteger(receivedAt) || receivedAt < 0)) {
          throw new TypeError('末级通知送达时间须为毫秒时间戳');
        }
      } else {
        const subject = incident.evidence.subject ?? incident.subject;
        sendNotice({ id, from: sender, to: recipient, type: 'escalation', text: `OA 事故 ${incidentId} · ${incident.kind} · ${subject}\n请显式确认。` });
      }
    } catch (error) {
      store.outbox.save({ ...batch, retryAt: now + sendRetryMs });
      report(error);
      return now + sendRetryMs;
    }
    store.transaction(() => {
      if (receivedAt !== undefined) {
        const current = rows.get(incidentId);
        Object.assign(current.notices[tier], { receivedAt, confirmBy: receivedAt + confirmAfter, state: 'awaiting-confirmation' });
        rows.save(current);
      }
      store.outbox.remove(id);
    });
    return receivedAt === undefined ? Infinity : receivedAt + confirmAfter;
  }

  function change(id, action) {
    const changed = store.transaction(() => {
      const incident = rows.get(id);
      const patch = incident && action(incident, Date.now());
      if (patch) rows.save({ ...incident, ...patch });
      return Boolean(patch);
    });
    if (changed) schedule();
    return changed;
  }

  return { reconcile, submit, api: {
    list: rows.all,
    ack: (id, by, notice = {}) => (typeof by === 'string' || Boolean(validAddress(by))) &&
      change(id, (incident, now) => rules.confirm(incident, by, notice ?? {}, now)),
    resolve: (id, reason) => typeof reason === 'string' && Boolean(reason.trim()) &&
      change(id, (incident, now) => incident.state !== 'resolved' && { state: 'resolved', resolvedAt: now, resolution: reason.trim() }),
  } };
}
