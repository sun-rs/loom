import { dispatchSessionAddress } from '../../packages/orch/src/index.ts';
import { assert, until } from './common.mjs';

export async function ackCurrent(oa, stateRow, dispatch, owner, escalation, killedAt) {
  const expectedSubjects = new Map([
    ['exited', dispatchSessionAddress(stateRow)],
    ['dispatch-failed', dispatch.id],
  ]);
  const confirmed = [];
  const live = (kind, subject) => oa.incidents.list().filter(incident =>
    incident.state === 'open' && incident.kind === kind && incident.subject === subject &&
    incident.evidence.openId === stateRow.openId && incident.triggeredAt >= killedAt);

  // Use the receipt on the live ledger and the real confirmation deadline.
  // Handle whichever first-tier notice arrives first.
  await until('both current first notices confirmed', () => {
    for (const [kind, subject] of expectedSubjects) {
      if (confirmed.some(item => item.kind === kind)) continue;
      const rows = live(kind, subject);
      assert.ok(rows.length <= 1, 'duplicate open incidents for ' + kind);
      const [incident] = rows;
      if (!incident) continue;
      if (kind === 'exited') assert.equal(incident.evidence.cursor, stateRow.nativeFault.cursor);
      assert.equal(incident.tier, 0);
      assert.deepEqual(incident.route, [owner, escalation]);
      assert.equal(incident.notices.length, 1);
      const notice = incident.notices[incident.tier];
      assert.equal(notice.tier, incident.tier);
      assert.equal(notice.incidentId, incident.id);
      assert.equal(notice.id, 'agent-reminders:incident:' + incident.id + ':' + notice.tier);
      assert.deepEqual(notice.recipient, owner);
      if (notice.state !== 'awaiting-confirmation') continue;
      const ackAt = Date.now();
      assert.ok(killedAt <= notice.receivedAt && notice.receivedAt <= ackAt && ackAt < notice.confirmBy);
      const qualifier = { tier: notice.tier, noticeId: notice.id };
      assert.equal(oa.incidents.ack(incident.id, owner, { ...qualifier, tier: notice.tier + 1 }), false);
      assert.equal(oa.incidents.ack(incident.id, owner, { ...qualifier, noticeId: notice.id + ':wrong' }), false);
      const first = oa.incidents.ack(incident.id, owner, qualifier);
      const repeat = oa.incidents.ack(incident.id, owner, qualifier);
      assert.equal(first, true);
      assert.equal(repeat, false);
      const current = oa.incidents.list().find(item => item.id === incident.id);
      assert.equal(current.state, 'confirmed');
      assert.ok(notice.receivedAt <= current.confirmedAt && current.confirmedAt < notice.confirmBy);
      confirmed.push({ id: incident.id, kind, subject, openId: stateRow.openId, ...qualifier, first, repeat,
        receiptMs: notice.receivedAt - killedAt, ackMs: current.confirmedAt - killedAt, confirmBy: notice.confirmBy });
    }
    return confirmed.length === expectedSubjects.size;
  }, 30000);
  return confirmed;
}
