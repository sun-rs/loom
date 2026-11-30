import { CommandError } from '../cli/sessions.mjs';
import { messageIdPattern } from './message.mjs';
import { readInbox } from './store.mjs';

const minute = 60_000;
export const heldDelivery = message => message?.phase === 'upgrade-held';
export const manuallySettled = message => message?.phase === 'cancelled' || message?.received?.manual === true;
export const releasedDelivery = message => message.deliveryActions?.at(-1)?.action === 'release';

export function protectUpgradeQueue(store, { id, startedAt, finishedAt }) {
  if (store.state.queueUpgrade?.id === id) return;
  store.ingest();
  const upgrade = { id, startedAt, finishedAt };
  // The release marker and all holds commit together before the dispatcher can run.
  const previous = store.state.queueUpgrade;
  const affected = store.messages.filter(message => message.phase === 'queued' && !message.received &&
    message.createdAt < startedAt - 60 * minute);
  const holds = affected.map(message => message.upgradeHold);
  for (const message of affected) {
    message.phase = 'upgrade-held';
    message.upgradeHold = { id, at: finishedAt, ageMs: startedAt - message.createdAt };
  }
  store.state.queueUpgrade = upgrade;
  try { store.save(); }
  catch (error) {
    for (const [index, message] of affected.entries()) {
      message.phase = 'queued';
      message.upgradeHold = holds[index];
    }
    store.state.queueUpgrade = previous;
    throw error;
  }
}

export function deliveryDecision(message, project) {
  if (!message.upgradeHold) return [];
  const { id, ageMs, at } = message.upgradeHold;
  const disposition = message.deliveryActions?.find(event => event.upgradeId === id);
  return [{ id: `delivery-upgrade:${id}:${message.id}`, kind: 'decision', stage: 'upgrade-delivery', project,
    subject: message.id, owner: 'super', createdAt: at,
    text: `投递 ${message.id} 排队 ${Math.floor(ageMs / minute)}m。用 loom admin delivery mark-delivered / cancel / release 加此 ID，前两项需 --reason。`,
    close: disposition && { at: disposition.at, by: disposition.by, reason: disposition.action } }];
}

export function disposeDelivery(store, { action, id, reason }, at, by) {
  const status = new Map([['mark-delivered', 'delivered'], ['cancel', 'cancelled'], ['release', 'queued']]).get(action);
  if (!status || typeof id !== 'string' || !messageIdPattern.test(id) ||
      (reason !== undefined || action !== 'release') && (typeof reason !== 'string' || !reason.trim() ||
        Buffer.byteLength(reason) > 2048 || /[\p{Cc}\p{Cf}]/u.test(reason))) {
    throw new CommandError('invalid-arguments', 'Expected a delivery action, full ID and applicable --reason TEXT');
  }
  store.ingest();
  const message = store.messages.find(entry => entry.id === id);
  if (!message) throw new CommandError('not-found', 'No delivery with that ID');
  const upgradeId = message.upgradeHold?.id;
  const retry = message.deliveryActions?.find(event => event.action === action && event.upgradeId === upgradeId);
  if (retry) return { id, status, action, at: retry.at };
  if (!['queued', 'upgrade-held'].includes(message.phase) || message.received) {
    throw new CommandError('state-conflict', 'Delivery is no longer queued');
  }
  if (action === 'release' && (message.attemptAt != null || message.stopAttemptAt != null)) {
    throw new CommandError('state-conflict', 'Resolve the existing native write attempt with mark-delivered or cancel');
  }
  const carrier = message.combinedInto ? store.messages.find(item => item.id === message.combinedInto) : message;
  if (carrier?.combinedWaves?.length) {
    const cohort = store.messages.filter(item => item === carrier || carrier.combinedWaves.includes(item.id));
    if (cohort.some(item => item !== message && (action === 'release' ? manuallySettled(item) : releasedDelivery(item)))) {
      throw new CommandError('state-conflict', 'Frozen batch members must agree on whether to release the batch');
    }
  }
  const previous = { ...message };
  message.deliveryActions = [...message.deliveryActions ?? [], { action, reason: reason?.trim(), at, by, upgradeId,
    previousPhase: message.phase, previousIssue: message.issue }];
  message.phase = action === 'mark-delivered' ? 'received' : status;
  if (action === 'mark-delivered') message.received = { at, manual: true };
  if (action === 'cancel') { message.refusedAt = at; message.issue = 'cancelled-by-super'; }
  try { store.save(); }
  catch (error) {
    for (const field of Object.keys(message)) delete message[field];
    Object.assign(message, previous);
    throw error;
  }
  return { id, status, action, at };
}

export function checkUpgradeQueue(project, at) {
  // Inspect the dispatcher's saved observations without opening its writer or touching a target.
  const { queueUpgrade, messages } = readInbox(project);
  const start = queueUpgrade?.finishedAt;
  const findings = [];
  if (start == null) return { status: 'no-upgrade', checkedAt: at, findings };
  const windowEnd = start + 30 * minute;
  const scope = { upgradeId: queueUpgrade.id, windowStart: start, windowEnd, checkedAt: at, findings };
  if (at < start || at > windowEnd) return { ...scope, status: 'outside-window' };
  let unobserved = 0;
  const protectedCount = messages.filter(heldDelivery).length;
  for (const message of messages) {
    const ageMs = at - message.createdAt;
    if (message.phase !== 'queued' || ageMs <= 5 * minute) continue;
    const observation = message.queueObservation;
    if (observation?.upgradeId !== queueUpgrade.id || observation.state === 'unknown') unobserved++;
    else if (observation.state === 'idle' && at - observation.since > 5 * minute) {
      findings.push({ id: message.id, target: message.target.addr, ageMs, idleSince: observation.since });
    }
  }
  return { ...scope, status: findings.length ? 'blocked' : unobserved ? 'incomplete' : 'ok', protectedCount, unobserved };
}

export function queueObservation(upgrade, message, observation, at) {
  if (!upgrade || at < upgrade.finishedAt || at > upgrade.finishedAt + 30 * minute || message.phase !== 'queued') return;
  const state = observation?.state ?? 'unknown';
  if (message.queueObservation?.upgradeId !== upgrade.id || message.queueObservation.state !== state) {
    return { upgradeId: upgrade.id, state, since: at };
  }
}
