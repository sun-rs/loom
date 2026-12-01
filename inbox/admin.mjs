import { CommandError } from '../cli/sessions.mjs';
import { writableAgent } from '../lib/agent-state/state.mjs';
import { messageIdPattern } from './message.mjs';
import { readInbox } from './store.mjs';

const minute = 60_000;
export const heldDelivery = message => message?.phase === 'upgrade-held';
export const manuallySettled = message => message?.phase === 'cancelled' || message?.received?.manual === true;
export const releasedDelivery = message => message.deliveryActions?.at(-1)?.action === 'release';

function initialHoldReason(message, startedAt) {
  if (message.createdAt >= startedAt) return;
  if (message.stalledAt != null) return 'stalled';
  if (message.waitingForWritable || message.pendingReason?.startsWith('waiting-') ||
      ['agent-state-working', 'agent-state-unreported', 'draft-held', 'target-awaiting-user'].includes(message.pendingReason)) {
    return 'waiting-writable';
  }
  if (message.createdAt < startedAt - 60 * minute) return 'age';
}

function holdQueue(store, upgrade, at, initial) {
  const heads = new Map();
  const changes = [];
  for (const message of store.messages) {
    const target = message.target.addr;
    if (heldDelivery(message)) {
      if (!heads.has(target)) heads.set(target, message.id);
      continue;
    }
    if (message.phase !== 'queued' || message.received || message.upgradeHold?.id === upgrade.id) continue;
    const blockedBy = heads.get(target);
    const reason = blockedBy ? 'behind-protected' : initial ? initialHoldReason(message, upgrade.startedAt) : undefined;
    if (!reason) continue;
    heads.set(target, blockedBy ?? message.id);
    changes.push([message, message.upgradeHold]);
    message.phase = 'upgrade-held';
    message.upgradeHold = { id: upgrade.id, at, ageMs: Math.max(0, (initial ? upgrade.startedAt : at) - message.createdAt),
      reason, target, ...(blockedBy && { blockedBy }) };
  }
  if (!initial && !changes.length) return false;
  const previous = store.state.queueUpgrade;
  // The release marker and all holds commit together before dispatch.
  store.state.queueUpgrade = upgrade;
  try { store.save(); }
  catch (error) {
    for (const [message, hold] of changes) {
      message.phase = 'queued';
      message.upgradeHold = hold;
    }
    store.state.queueUpgrade = previous;
    throw error;
  }
  return true;
}

export function protectUpgradeQueue(store, { id, startedAt, finishedAt }) {
  if (store.state.queueUpgrade?.id === id) return;
  store.ingest();
  holdQueue(store, { id, startedAt, finishedAt }, finishedAt, true);
}

export function protectQueuedFollowers(store, at) {
  const upgrade = store.state.queueUpgrade;
  return Boolean(upgrade && holdQueue(store, upgrade, at, false));
}

export function upgradeQueueBlockers(store) {
  const blocked = new Set();
  if (!store.state.queueUpgrade) return blocked;
  const targets = new Set();
  for (const message of store.messages) {
    const addr = message.target.addr;
    const original = message.upgradeHold?.target ?? addr;
    if (targets.has(addr) || targets.has(original)) blocked.add(message.id);
    // A release records consent immediately. Its queue position stays reserved
    // until the native receipt or a terminal disposition is recorded.
    if (heldDelivery(message) || message.upgradeHold && releasedDelivery(message) && !message.received &&
        ['queued', 'sending', 'stopped', 'stopping'].includes(message.phase)) {
      targets.add(addr);
      targets.add(original);
    }
  }
  return blocked;
}

export function deliveryDecision(message, project) {
  if (!message.upgradeHold) return [];
  const { id, ageMs, at, reason, blockedBy } = message.upgradeHold;
  const disposition = message.deliveryActions?.find(event => event.upgradeId === id);
  return [{ id: `delivery-upgrade:${id}:${message.id}`, kind: 'decision', stage: 'upgrade-delivery', project,
    subject: message.id, owner: 'super', createdAt: at,
    text: `投递 ${message.id} 排队 ${Math.floor(ageMs / minute)}m${reason ? ` · ${reason}` : ''}${blockedBy ? ` · 前序 ${blockedBy}` : ''}。` +
      '用 loom admin delivery mark-delivered / cancel / release 加此 ID，前两项需 --reason。',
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
  protectQueuedFollowers(store, at);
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

export function checkUpgradeQueue(project, at, queued) {
  // Inspect the dispatcher's saved observations without opening its writer or touching a target.
  const { queueUpgrade, messages } = readInbox(project);
  const start = queueUpgrade?.finishedAt;
  const findings = [];
  const protectedItems = messages.filter(heldDelivery).map(({ id, target, upgradeHold }) => ({
    id, target: target.addr, reason: upgradeHold?.reason ?? 'age',
    ...(upgradeHold?.blockedBy && { blockedBy: upgradeHold.blockedBy }),
  }));
  const protectedCount = protectedItems.length;
  const evidence = { checkedAt: at, findings, protectedCount,
    ...(protectedCount && { reason: 'pending-super-disposition', protected: protectedItems }) };
  if (start == null) return { ...evidence, ok: false, status: 'no-upgrade' };
  const windowEnd = start + 30 * minute;
  const scope = { ...evidence, upgradeId: queueUpgrade.id, windowStart: start, windowEnd };
  if (at < start || at > windowEnd) return { ...scope, ok: false, status: 'outside-window' };
  let unobserved = 0;
  const moduleQueue = new Set(queued?.map(record => record.id));
  for (const message of messages) {
    const ageMs = at - message.createdAt;
    if ((message.phase !== 'queued' && !moduleQueue.has(message.id)) || ageMs <= 5 * minute) continue;
    const observation = message.queueObservation;
    if (observation?.upgradeId !== queueUpgrade.id || observation.state === 'unknown') unobserved++;
    else if (observation.state === 'idle' && at - observation.since > 5 * minute) {
      findings.push({ id: message.id, target: message.target.addr, ageMs, idleSince: observation.since });
    }
  }
  const status = protectedCount || findings.length ? 'blocked' : unobserved ? 'incomplete' : 'ok';
  return { ...scope, ok: status === 'ok', status, unobserved };
}

export function queueObservation(upgrade, message, observation, at) {
  if (!upgrade || at < upgrade.finishedAt || at > upgrade.finishedAt + 30 * minute || message.phase !== 'queued') return;
  const agent = observation?.agent;
  const state = writableAgent(agent) ? 'idle' : agent?.state ?? 'unknown';
  if (message.queueObservation?.upgradeId !== upgrade.id || message.queueObservation.state !== state) {
    return { upgradeId: upgrade.id, state, since: agent?.since ?? at };
  }
}
