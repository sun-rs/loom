import { dispatchSessionAddress } from '@loom/orch';
import type { AppOrchestrator, RoleBinding } from './orchestrator.ts';

type OA = NonNullable<AppOrchestrator['oa']>;
type Core = NonNullable<AppOrchestrator['core']>;
type Incident = ReturnType<NonNullable<OA['incidents']>['list']>[number];
type Notice = Incident['notices'][number];
export type ExternalIncident = (intent: Notice & { recipient: string; kind: Incident['kind']; subject: string }) => number | void;

const business = new Set(['card-review', 'card-forgotten', 'dispatch-working', 'phase-complete']);
export const businessIncident = (oa: OA, incident: Incident) =>
  incident.kind === 'todo-overdue' && business.has(oa.show(incident.subject)?.type ?? '');

export function routeIncidentNotices(core: Core, oa: OA, roster: () => RoleBinding[], notifySuper?: ExternalIncident) {
  const insert = core.insertMessage.bind(core);
  core.insertMessage = (message: Parameters<Core['insertMessage']>[0]) => {
    if (message.type !== 'escalation' || !message.id?.startsWith('agent-reminders:incident:')) return insert(message);
    const incident = oa.incidents?.list().find(item => item.notices.some(notice => notice.id === message.id));
    const notice: Notice | undefined = incident?.notices.find(item => item.id === message.id);
    if (!incident || !notice) return insert(message);
    const recipient = notice.recipient;
    const allowed = businessIncident(oa, incident) && typeof recipient !== 'string' &&
      roster().some(role => (role.role === 'leader' || role.role === 'auditor') &&
        dispatchSessionAddress(role.key) === dispatchSessionAddress(recipient));
    if (allowed) return insert(message);
    if (!businessIncident(oa, incident) && notice.tier === 0 && !core.getMessageById(message.id)) {
      notifySuper?.({ ...notice, recipient: 'super', kind: incident.kind, subject: incident.subject });
    }
    // Preserve one durable OA receipt without adding an item to a model mailbox.
    return insert({ ...message, deliveryContract: 'audit_only' });
  };
}
