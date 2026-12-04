import { randomUUID } from 'node:crypto';
import { addressOf, reminderPrefix } from './sources.mjs';

const identity = recipient => typeof recipient === 'string' ? recipient : addressOf(recipient);
const inactive = row => ['unknown', 'disconnected', 'unavailable'].includes(row.status);
export const incidentPrefix = `${reminderPrefix}incident:`;

export function incidentRules(config) {
  function proposals({ status, faults, todos, incidents, receipt, recoveredBetween }, now) {
    const desired = [];
    const put = (kind, subject, owner, since, episode, evidence) => desired.push({
      key: JSON.stringify([kind, subject]), kind, subject, owner, since, episode, evidence,
    });
    let next = Infinity;
    for (const [subject, row] of status) {
      if (!row.nativeFault || inactive(row)) continue;
      const { kind, since, cursor } = row.nativeFault;
      const dueAt = since + (kind === 'exited' ? 0 : config.healthAfter);
      if (dueAt > now) next = Math.min(next, dueAt);
      else {
        const address = { runtime: row.runtime, nativeId: row.nativeId };
        put(kind, subject, config.ownerFor?.(address) ?? address, since,
          JSON.stringify([row.openId, cursor]), { openId: row.openId, cursor });
      }
    }
    for (const fact of faults) {
      put(fact.fault, fact.objectId, fact.owner, fact.at, fact.episode,
        { reason: fact.reason, cursor: fact.cursor, openId: fact.openId });
    }
    for (const todo of todos.values()) {
      if (todo.pausedReason || ['delivery-failed', 'dispatch-failed'].includes(todo.type)) continue;
      if (todo.dueAt > now) next = Math.min(next, todo.dueAt);
      else put('todo-overdue', todo.id, todo.owner, todo.dueAt, todo.id, { subject: todo.subject });
    }
    const changes = [], notifications = [];
    const open = incidents.filter(item => {
      if (item.state === 'resolved') return false;
      const row = status.get(item.subject);
      if (row?.nativeFault?.kind !== item.kind || inactive(row) || row.nativeFault.cursor <= item.evidence.cursor) return true;
      const ended = item.kind === 'exited' ? item.evidence.openId && row.openId && item.evidence.openId !== row.openId :
        recoveredBetween(row, item.evidence.cursor);
      if (!ended) return true;
      changes.push([item.id, { state: 'resolved', resolvedAt: now }]);
      return false;
    });
    function notify(incident, tier, recipient) {
      const id = `${incidentPrefix}${incident.id}:${tier}`;
      const notice = { id, incidentId: incident.id, recipient, tier, eligibleAt: now,
        deliverBy: now + config.notifyDeliveryAfter, state: 'awaiting-delivery' };
      notifications.push(notice);
      return notice;
    }
    const triggers = new Map(desired.map(trigger => [trigger.key, trigger]));
    for (const trigger of triggers.values()) {
      const active = open.find(item => item.key === trigger.key &&
        (status.has(trigger.subject) || item.episode === trigger.episode));
      if (active) {
        if (status.has(trigger.subject)) continue;
        if (active.episode !== trigger.episode || JSON.stringify(active.evidence) !== JSON.stringify(trigger.evidence)) {
          changes.push([active.id, { episode: trigger.episode, evidence: trigger.evidence }]);
        }
        continue;
      }
      if (incidents.some(item => item.key === trigger.key && (item.episode === trigger.episode ||
          trigger.kind === 'exited' && trigger.evidence.openId && item.evidence.openId === trigger.evidence.openId))) continue;
      const id = randomUUID();
      const incident = { ...trigger, id, triggeredAt: trigger.since, state: 'open', route: config.routes(trigger.owner), tier: 0 };
      const notice = notify(incident, 0, trigger.owner);
      next = Math.min(next, notice.deliverBy);
      changes.push([id, { ...incident, notices: [notice] }]);
    }
    for (const incident of open) {
      const { kind, subject } = incident;
      const row = status.get(subject);
      const fault = ['delivery-failed', 'dispatch-failed'].includes(kind);
      const trigger = triggers.get(incident.key);
      const uncertain = kind === 'todo-overdue' ? todos.get(subject)?.pausedReason :
        !fault && (!row || inactive(row) || row.nativeFault?.kind === kind);
      if ((!trigger && !uncertain) || fault && trigger?.episode !== incident.episode) {
        changes.push([incident.id, { state: 'resolved', resolvedAt: now }]);
        continue;
      }
      if (incident.state === 'confirmed') continue;
      const notices = incident.notices.map(notice => {
        const receivedAt = receipt(notice);
        if (receivedAt == null || notice.receivedAt != null) return notice;
        return { ...notice, receivedAt, confirmBy: receivedAt + config.confirmAfter };
      });
      const tier = incident.tier;
      const current = notices[tier];
      const deadline = current.confirmBy ?? current.deliverBy;
      const overdue = now >= deadline;
      const state = overdue ? current.receivedAt == null ? 'unreachable' : 'unacknowledged' :
        current.receivedAt == null ? current.state : 'awaiting-confirmation';
      notices[tier] = { ...current, state };
      if (overdue && incident.route[tier + 1]) {
        const notice = notify(incident, tier + 1, incident.route[tier + 1]);
        notices.push(notice);
        next = Math.min(next, notice.deliverBy);
      }
      if (!overdue) next = Math.min(next, deadline);
      if (notices.length !== incident.notices.length || notices.some((notice, index) =>
        JSON.stringify(notice, Object.keys(notice).sort()) !==
        JSON.stringify(incident.notices[index], Object.keys(incident.notices[index]).sort()))) {
        changes.push([incident.id, { notices, tier: notices.length - 1 }]);
      }
    }
    return { changes, notifications, next };
  }
  function confirm(incident, actor, { tier, noticeId }, now) {
    const notice = incident.notices[incident.tier];
    if (incident.state !== 'open' || tier !== incident.tier || noticeId !== notice.id ||
        notice.receivedAt == null || now >= notice.confirmBy || typeof notice.recipient !== typeof actor ||
        identity(notice.recipient) !== identity(actor)) return;
    return { state: 'confirmed', confirmedAt: now, confirmedBy: actor };
  }
  return { proposals, confirm };
}
