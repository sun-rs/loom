import { incidentRules } from './incident-rules.mjs';
import { addressOf } from './sources.mjs';

export function createIncidents({ store, history, delivery, sender, options, validAddress, report, schedule, sendRetryMs }) {
  const { peer, super: supervisor, route, notifyUser, healthAfter = 300_000,
    notifyDeliveryAfter = 60_000, confirmAfter = 300_000, ownerFor } = options;
  const rules = incidentRules({ healthAfter, notifyDeliveryAfter, confirmAfter, ownerFor, routes(owner) {
    const escalation = route ? route(owner) : [typeof peer === 'function' ? peer(owner) : peer, supervisor, 'user'];
    if (!validAddress(owner) || !Array.isArray(escalation) || escalation.some(to => to !== 'user' && !validAddress(to))) {
      throw new TypeError('无效的事故升级链');
    }
    return [...new Map([owner, ...escalation].map(to => [to === 'user' ? to : addressOf(to), to])).values()];
  } });
  const rows = store.incidents;

  function reconcile(now, snapshot) {
    let receiptPoll = Infinity;
    const records = new Map(delivery.query().map(record => [record.id, record]));
    const { changes, notifications, next } = rules.proposals({ records, incidents: rows.all(),
      status: new Map(snapshot.map(row => [addressOf(row), row])),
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
      receipt({ id, state }) {
        const record = records.get(id);
        if (state === 'awaiting-delivery' && record?.status === 'input_accepted' && !record.observed) {
          receiptPoll = now + Math.min(1_000, confirmAfter);
        }
        return record?.observed?.at ?? record?.started?.at ?? record?.completion?.at;
      },
    }, now);
    for (const [id, patch] of changes) rows.save({ ...rows.get(id), ...patch });
    for (const notice of notifications) store.outbox.save({ ...notice, retryAt: now });
    return Math.min(next, receiptPoll);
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
      if (recipient === 'user') {
        receivedAt = notifyUser?.({ ...incident.notices[tier], kind: incident.kind, subject: incident.subject });
        if (receivedAt !== undefined && (!Number.isSafeInteger(receivedAt) || receivedAt < 0)) {
          throw new TypeError('用户通知送达时间须为毫秒时间戳');
        }
      } else if (!delivery.query({ id }).length) {
        const subject = incident.evidence.subject ?? incident.subject;
        delivery.send({ id, from: sender, to: recipient, text: `OA 事故 ${incidentId} · ${incident.kind} · ${subject}\n请显式确认。` });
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
    ack: (id, by) => (by === 'user' || Boolean(validAddress(by))) && change(id, (incident, now) => rules.confirm(incident, by, now)),
    resolve: (id, reason) => typeof reason === 'string' && Boolean(reason.trim()) &&
      change(id, (incident, now) => incident.state !== 'resolved' && { state: 'resolved', resolvedAt: now, resolution: reason.trim() }),
  } };
}
