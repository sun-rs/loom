import { CommandError } from '../cli/sessions.mjs';
import { writableAgent } from '../lib/agent-state/state.mjs';
import { deliveryFailed, messageIdPattern } from './message.mjs';
import { readInbox } from './store.mjs';

const minute = 60_000;
export const heldDelivery = message => message?.phase === 'upgrade-held';
export const manuallySettled = message => message?.phase === 'cancelled' || message?.received?.manual === true;
export const releasedDelivery = message => message.deliveryActions?.at(-1)?.action === 'release';
export const deliveryFinished = message => Boolean(message.received || message.phase === 'received' || deliveryFailed(message));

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
      '用 loom admin delivery mark-delivered / cancel / release 加此 ID 与 --reason。',
    close: disposition ? { at: disposition.at, by: disposition.by, reason: disposition.action } :
      message.received && { at: message.received.at, reason: 'received' } }];
}

export function recordLegacyReceipt(message, { received, completion }) {
  message.phase = 'received';
  message.received = received;
  if (completion) message.completion = completion;
  delete message.issue;
  delete message.pendingReason;
  delete message.stalledAt;
}

export async function disposeDelivery(store, args, at, by, handlers) {
  const { action, id, reason } = args;
  const { delivery, checkRetry, applyDisposition, settleConfirmedMembers } = handlers;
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
  const previousAction = message.deliveryActions?.at(-1);
  const record = delivery.query({ id })[0];
  const again = action === 'release' && previousAction?.action === action && reason?.trim() !== previousAction.reason &&
    message.stalledAt != null && message.stalledAt >= previousAction.at;
  const repeated = previousAction?.action === action && previousAction.upgradeId === upgradeId && !again;
  const previous = { ...message };
  const checked = action === 'release' && checkRetry(previous, record, repeated);
  const evidence = checked instanceof Promise ? await checked : checked;
  if (checked instanceof Promise &&
      ['phase', 'attemptAt', 'target', 'deliveryActions', 'upgradeHold', 'combinedInto', 'combinedWaves']
        .some(key => previous[key] !== message[key])) {
    return disposeDelivery(store, args, at, by, handlers);
  }
  const recovered = evidence?.receipt;
  if (repeated && (!recovered || previousAction.status === 'delivered')) {
    applyDisposition(message);
    return { id, status: previousAction.status ?? status, action, at: previousAction.at };
  }
  if (deliveryFinished(message) && !(recovered && (repeated || message.received?.carrierId)) ||
      record?.status === 'abandoned' || record?.status === 'delivered' && !recovered) {
    throw new CommandError('state-conflict', 'Delivery is already terminal');
  }
  const attempted = message.attemptAt != null || message.stopAttemptAt != null || record?.attempts?.length ||
    !['queued', 'upgrade-held'].includes(message.phase) || message.upgradeHold?.reason === 'legacy-write-uncertain';
  if (action === 'release' && attempted && reason === undefined) {
    throw new CommandError('invalid-arguments', 'Releasing an attempted delivery requires --reason TEXT');
  }
  if (evidence && !recovered && !evidence.dropped) {
    throw new CommandError('delivery-unconfirmed', 'Original delivery receipt is unconfirmed; use mark-delivered or cancel if independently verified');
  }
  const isolate = action === 'release' && !recovered && Boolean(message.combinedInto || message.combinedWaves?.length);
  const priorInputIds = record?.attempts?.slice(record.retryFrom ?? 0).map(attempt => attempt.inputId);
  const previousBatch = isolate && priorInputIds?.length && message.combinedWaves?.length ?
    { inputIds: priorInputIds, members: [...message.combinedWaves] } : undefined;
  const entry = { action, reason: reason?.trim() ?? 'Super released queue hold', at, by, upgradeId,
    syncJournal: !recovered, ...(recovered && { status: 'delivered' }), ...(isolate && { isolatedPayload: message.text }),
    ...(previousBatch && { previousBatch }),
    previousPhase: message.phase, previousIssue: message.issue, previousReason: message.pendingReason,
    previousAttemptAt: message.attemptAt ?? record?.attempts?.at(-1)?.sentAt, previousStopAttemptAt: message.stopAttemptAt };
  message.deliveryActions = repeated ? [...message.deliveryActions.slice(0, -1),
    { ...previousAction, status: 'delivered', syncJournal: false }] : [...message.deliveryActions ?? [], entry];
  message.phase = action === 'mark-delivered' ? 'received' : status;
  if (action === 'mark-delivered') message.received = { at, manual: true };
  if (action === 'cancel') { message.refusedAt = at; message.issue = 'cancelled-by-super'; }
  if (recovered) recordLegacyReceipt(message, recovered);
  else if (action === 'release') {
    for (const key of ['attemptAt', 'typedAt', 'hostAttempt', 'stopAttemptAt', 'hostStopAttempt', 'stopKeySent',
      'stoppedAt', 'issue', 'pendingReason', 'stalledAt', 'refusedAt', 'waitingForWritable', 'providerPendingUntil']) {
      delete message[key];
    }
    if (attempted && message.mode === 'interrupt') message.mode = 'queue';
    // A frozen carrier may contain messages that Super already disposed of.
    // An explicit retry sends only the selected envelope.
    if (isolate) {
      delete message.combinedInto;
      delete message.combinedWaves;
      delete message.wireBody;
      delete message.payloadDigest;
      if (message.deliveryModule) message.deliveryPayload = message.text;
    }
  }
  if (recovered?.reply) store.messages.push(recovered.reply);
  try { store.save(); }
  catch (error) {
    if (recovered?.reply) store.messages.pop();
    for (const field of Object.keys(message)) delete message[field];
    Object.assign(message, previous);
    throw error;
  }
  applyDisposition(message);
  if (recovered) settleConfirmedMembers();
  return { id, status: recovered ? 'delivered' : status, action, at: repeated ? previousAction.at : at };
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
