import { replayDeliveries } from '../lib/agent-session/lib/resume-deliveries.mjs';
import { confirmedAttempt } from '../lib/agent-delivery/index.mjs';
import { randomUUID } from 'node:crypto';
import { openStore } from './store.mjs';
import { refusals } from './tui.mjs';
import { writableAgent } from '../lib/agent-state/state.mjs';
import { combinedDeliveryText, deliveryFailed, gateVerdict, receiptFields, replyConclusion, wireText } from './message.mjs';
import { replyForDelivery } from './reply-file.mjs';
import { defaultReplyBytes } from '../cli/policy.mjs';
import { deliveryFinished, disposeDelivery, heldDelivery, manuallySettled, protectQueuedFollowers, protectUpgradeQueue, queueObservation,
  recordLegacyReceipt, releasedDelivery, upgradeQueueBlockers } from './admin.mjs';

export const defaultStallMs = 120_000;
export const defaultWorkingQueueMs = 600_000;
const awaitingDelivery = message => !deliveryFinished(message) && !heldDelivery(message);
export const stalledDelivery = message => awaitingDelivery(message) && message.stalledAt != null;

function deliveryAge(message, at) {
  return Math.max(0, at - message.createdAt);
}

export function stalledDeliveries(messages, at = Date.now()) {
  return messages.filter(stalledDelivery).map(message => ({
    id: message.id, target: message.target.addr, from: message.from?.addr,
    reason: message.pendingReason ?? 'uncertain', ageMs: deliveryAge(message, at), stalledAt: message.stalledAt,
  })).sort((a, b) => b.ageMs - a.ageMs);
}

export const stallText = ({ id, target, reason, ageMs }) =>
  `your message ${id} to ${target} is not received (${reason}, ${Math.floor(ageMs / 1000)}s)`;

export function overdueDeliveries(messages, at, threshold) {
  return messages.flatMap(message => {
    if (deliveryFinished(message) || message.idleAlarm || message.deliveryEscalations?.length) return [];
    const since = releasedDelivery(message) ? message.deliveryActions.at(-1).at : message.createdAt;
    if (at - since <= threshold) return [];
    return [{ message, since, reason: message.pendingReason ?? (heldDelivery(message) ? 'upgrade-protected' :
      message.phase === 'sending' ? 'awaiting-native-confirmation' : 'waiting-writable') }];
  });
}

export function suppressedReplies(messages) {
  return messages.flatMap(({ id, from, target, completion, expectReply }) => expectReply && completion?.relay?.status === 'suppressed' ?
    [{ id, from: from?.addr, target: target.addr, at: completion.at, reason: completion.relay.reason }] : []);
}

export const suppressedReplyText = ({ id, reason }) => `reply to ${id} suppressed (${reason})`;

const isDone = message => message.phase === 'received';
const targetScope = ({ target }) => JSON.stringify([target.addr, target.createdAt, target.pid]);
const draftReply = message => message.expectReply && message.from && !message.startup && !message.gatePacket && message.completion?.unconfirmed;
const pendingReply = message => !deliveryFailed(message) && !heldDelivery(message) && !manuallySettled(message) &&
  (draftReply(message) || !message.completion?.body && !message.completion?.noReply);
const needsObservation = message => pendingReply(message) || Boolean(message.deliveryModule && awaitingDelivery(message) &&
  !manuallySettled(message));
const missingCompletion = message => isDone(message) && !message.received?.manual && !message.completion;
const mayReroute = message => (['queued', 'target-ended'].includes(message.phase) ||
  message.phase === 'refused' && message.issue === 'target-exited') &&
  message.attemptAt == null && message.stopAttemptAt == null && message.mode === 'queue' &&
  (message.requestedMode === 'queue' || message.queuedForHandover === true) && !message.startup && !message.watchResume;
const providerFailures = new Set(['request-timeout', 'runtime-exited', 'retry-exhausted', 'provider-overloaded', 'holder-partial-write']);

export function receipt(message, at = Date.now()) {
  const { id, mode, requestedMode, createdAt, received, phase } = message;
  const issue = message.issue ?? (phase === 'sending' ? 'awaiting-native-confirmation' : undefined);
  const status = deliveryFailed(message) ? phase : received?.manual ? 'delivered' :
    received ? { queue: 'delivered', steer: 'steered', interrupt: 'interrupted' }[mode] : 'queued';
  const deliveryStatus = deliveryFailed(message) || heldDelivery(message) ? phase : stalledDelivery(message) ? 'stalled' :
    message.completion?.body ? 'answered' : received ? 'delivered' :
      message.issue?.startsWith('uncertain') ? 'uncertain' : 'accepted';
  return {
    id, status, deliveryStatus, at: received?.at ?? createdAt, requestedMode, mode,
    downgraded: requestedMode !== mode,
    ...(message.reroutedFrom && { reroutedFrom: message.reroutedFrom, redirectedTo: message.target.addr }),
    ...(awaitingDelivery(message) && { ageMs: deliveryAge(message, at), reason: message.pendingReason ??
      (phase === 'sending' || phase === 'stopping' ? 'uncertain' : 'waiting-writable') }),
    ...(heldDelivery(message) && { reason: 'upgrade-protected', upgradeHold: message.upgradeHold }),
    ...(stalledDelivery(message) && { stalledAt: message.stalledAt }),
    ...(message.target.tui?.transport && { transport: message.target.tui.transport }),
    ...(message.target.tui?.reason && { transportReason: message.target.tui.reason }),
    ...(message.waitingForWritable && { waitingForWritable: message.waitingForWritable }),
    ...(message.partialWrite && { partialWrite: message.partialWrite }),
    ...(message.completion?.unconfirmed && { replyStatus: 'unconfirmed' }),
    ...(message.expectReply && message.completion?.relay && { relay: message.completion.relay }),
    ...(issue ? { issue } : {}),
  };
}

export function pendingWork(messages, addr, parentFor = value => value, targetEnded = () => false) {
  const pending = messages.filter(message => pendingReply(message) && (!targetEnded(message.target.addr) ||
    mayReroute(message) && !targetEnded(parentFor(message.target.addr))));
  const relevant = message => !addr || parentFor(message.target.addr) === addr || parentFor(message.from?.addr) === addr;
  const groups = Map.groupBy(messages.filter(message => message.batchId || message.implicitBatch),
    message => message.batchId ?? message.implicitBatch);
  const ids = new Set(pending.map(message => message.id));
  const summaries = Map.groupBy(messages.filter(message => message.continuationBatch), message => message.continuationBatch);
  const pendingContinuations = [];
  for (const [batch, members] of groups) {
    const first = members[0];
    const parent = parentFor(first.from?.addr);
    if (addr && addr !== parent && !members.some(message => message.target.addr === addr)) continue;
    const expected = first.batchSize ?? members.length;
    const waiting = members.filter(message => ids.has(message.id));
    const results = summaries.get(batch) ?? [];
    const final = results.some(message => message.continuationKind ?
      ['merged', 'timeout'].includes(message.continuationKind) : !message.text.split('\n', 1)[0].endsWith('（阻塞）'));
    if (!waiting.length && final) continue;
    pendingContinuations.push({ batch, parent, createdAt: first.createdAt, expected, submitted: members.length,
      pending: waiting.map(message => ({ addr: message.target.addr, deliveryId: message.id, phase: message.phase })) });
  }
  return { pendingContinuations, pendingDeliveries: pending.filter(relevant).map(message => ({
    ...receipt(message), phase: message.phase, target: parentFor(message.target.addr),
    ...(message.from && { from: parentFor(message.from.addr) }),
  })) };
}

// The adapter-facing transport supplies pane binding, events and native input.
// A headless runtime can supply the same operations when it owns its event stream.
export function inbox(project, transport, report = console.error, { replyLimit, isSeniorSender, delivery } = {}) {
  const store = openStore(project);
  const { messages } = store;
  let receiptCache;
  function invalidateReceipts() { receiptCache = undefined; }
  function ingest() { store.ingest(); invalidateReceipts(); }
  function save() { store.save(); invalidateReceipts(); }
  const currentReceipts = () => receiptCache ??= receiptView();
  if (!delivery) throw new TypeError('inbox requires agent-delivery');
  const recovering = messages.filter(message =>
    message.phase === 'stopping' && !message.stopKeySent && !message.issue);
  for (const message of recovering) message.issue = 'uncertain-stop';
  if (recovering.length) save();

  function route(message, completion) {
    const { from, target } = message;
    const suppress = reason => ({ relay: { status: 'suppressed', reason } });
    if (!from) return suppress('no-sender');
    if (message.replyKey || message.replyTo) return suppress('automatic-reply');
    if (message.batchId || message.implicitBatch) return suppress('continuation-batch');
    const unconfirmed = Boolean(completion.unconfirmed);
    const draft = completion.body ?? completion.unconfirmedBody;
    if (unconfirmed && (!draft || message.gatePacket || message.startup)) return suppress('unconfirmed');
    const conclusion = unconfirmed ? undefined : replyConclusion(completion.body);
    if (message.gatePacket && message.rulingsVersion && completion.body) {
      if (conclusion.reason === 'noreply') return suppress('noreply');
      if (!gateVerdict(completion.body)) return suppress('invalid-gate-format');
    }
    if (from.external && from.addr === 'super') return unconfirmed ? suppress('unconfirmed') : { relay: { status: 'notification' } };
    const fallback = conclusion?.reason === 'missing-tag' && (message.gatePacket || isSeniorSender?.(from.addr));
    if (!unconfirmed && !conclusion.tag && !fallback) return suppress(conclusion.reason);
    if (messages.some(item => item.waveParent === from.addr && item.target.addr === target.addr &&
        item.completion?.sessionId === completion.sessionId && item.completion?.turnId === completion.turnId)) return suppress('wave-result');
    const key = JSON.stringify([target.addr, target.createdAt, completion.sessionId,
      completion.turnId ?? completion.at, from.addr, from.createdAt, ...(unconfirmed ? ['unconfirmed', message.id] : [])]);
    if (messages.some(item => item.replyKey === key)) return suppress('duplicate-turn');
    const reply = {
      id: randomUUID(), replyKey: key, replyTo: message.id, createdAt: Date.now(), target: from, from: target,
      requestedMode: 'queue', mode: 'queue', phase: 'queued',
      ...(unconfirmed && { unconfirmedReply: true }),
      text: `Loom reply from ${target.addr} (${message.id})\n\n${unconfirmed ? '未确认\n\n' + draft :
        fallback ? '未带结论标签\n\n' + completion.body : conclusion.body}`,
    };
    return { relay: { status: 'queued', deliveryId: reply.id }, reply };
  }

  async function reconcileAgentDelivery(message, observation, at) {
    if (heldDelivery(message) || manuallySettled(message)) return;
    const record = delivery.query({ id: message.id })[0] ?? delivery.send(message, message.deliveryPayload);
    const attempt = record.status === 'delivered' ? confirmedAttempt(record) : record.attempts.at(-1);
    const basis = attempt?.completion ?? attempt?.advance ?? attempt?.baseline;
    let observed;
    if (attempt && observation?.events && message.target.backend === 'headless' && !deliveryFailed(message)) {
      const input = { ...message, id: attempt.inputId, attemptAt: attempt.sentAt,
        received: { ...message.received, sessionId: attempt.baseline.sessionId, streamId: attempt.baseline.streamId },
      };
      observed = transport.nativeDelivery(input, observation) ??
        transport.nativeDelivery({ ...input, id: message.id }, observation);
      const markUncertain = () => {
        if (message.issue === 'uncertain') return;
        message.issue = 'uncertain';
        message.pendingReason = 'awaiting-native-confirmation';
        save();
      };
      if (!message.received && record.status !== 'delivered') {
        if (observed?.failed === 'request-timeout') markUncertain();
        else if (observed?.failed && observed.failed !== 'runtime-exited') return failRequest(message, observed.failed, observed.at);
      }
      if (!message.received && observation.state !== 'finished' && !observed?.completion) {
        const receipt = await transport.recoverAttempt?.(input, observation).catch(() => undefined);
        if (receipt?.status === 'refused' && !['status_mismatch', 'steer-unavailable'].includes(receipt.kind)) {
          return failRequest(message, receipt.kind ?? 'input-refused', receipt.at);
        }
        if (receipt?.kind === 'request-timeout' || receipt?.status === 'pending' && receipt.deadlineAt <= Date.now()) markUncertain();
      }
      if (observed?.completion?.noReply && !message.completion) {
        message.completion = observed.completion;
        save();
      }
    }
    let changed = false;
    const phase = record.status === 'queued' ? 'queued' : 'sending';
    if (record.status === 'undelivered' && message.stalledAt == null) {
      message.stalledAt = record.undeliveredAt;
      changed = true;
    }
    if (record.steerRefused && message.mode === 'steer') {
      message.mode = 'queue';
      changed = true;
    }
    if (!deliveryFailed(message) && !message.received && !['delivered', 'abandoned'].includes(record.status) &&
        message.phase !== phase) {
      message.phase = phase;
      changed = true;
    }
    if (attempt && message.attemptAt !== attempt.sentAt) {
      message.attemptAt = attempt.sentAt;
      changed = true;
    }
    if (attempt?.transport === 'returned' && message.typedAt !== attempt.returnedAt) {
      message.typedAt = attempt.returnedAt;
      save();
    }
    if (record.status === 'delivered' && !message.received) {
      message.phase = 'received';
      message.received = record.receipt ?? { at: record.deliveredAt, sessionId: basis?.sessionId,
        turnId: record.proof?.nativeTurn ?? observed?.turnId ?? record.reply?.turnId ?? basis?.turn, inputId: attempt?.inputId, streamId: basis?.streamId };
      delete message.issue;
      delete message.pendingReason;
      delete message.stalledAt;
      delivery.linkReceipt?.(message);
      save();
    }
    if (record.status === 'abandoned' && message.phase !== 'refused') {
      message.phase = 'refused';
      message.refusedAt = record.abandonedAt;
      message.issue = 'delivery-abandoned';
      changed = true;
    }
    if (record.status === 'queued' && observation) {
      const reason = pendingReason(observation);
      const sampled = queueObservation(store.state.queueUpgrade, { ...message, phase: 'queued' }, observation, at);
      if (reason !== message.pendingReason) {
        message.pendingReason = reason;
        changed = true;
      }
      if (sampled) {
        message.queueObservation = sampled;
        changed = true;
      }
    }
    if (record.reply?.text && !message.completion?.body) {
      const body = record.reply.text;
      if (message.received && record.reply.turnId != null &&
          (record.reply.sessionId == null || record.reply.sessionId === message.received.sessionId)) {
        message.received.turnId = record.reply.turnId;
      }
      const completion = { at: record.reply.at ?? basis?.observedAt ?? at, sessionId: basis?.sessionId,
        turnId: record.reply.turnId ?? record.proof?.nativeTurn ?? basis?.turn,
        nativeTurnId: record.reply.nativeTurnId ?? record.proof?.nativeTurn,
        nativeTurnIndex: record.reply.nativeTurnIndex ?? basis?.turn, body, source: 'agent-delivery',
        ...(record.reply.replySource && { replySource: record.reply.replySource }),
        outcome: { kind: 'completed' }, ...receiptFields(body) };
      const { relay, reply } = message.expectReply ? route(message, completion) : {};
      message.completion = { ...completion, ...(relay && { relay }) };
      delivery.linkReceipt?.(message);
      if (reply) messages.push(reply);
      changed = true;
    }
    if (changed) save();
  }

  function legacyReceipt(message, native) {
    if (!native || native.dropped || native.failed || native.corrupted ||
        (native.inputId !== message.id && !native.payloadVerified)) return;
    const received = { at: native.at, sessionId: native.sessionId, turnId: native.turnId,
      streamId: native.streamId, inputId: native.inputId, recovered: true };
    if (!native.completion) return { received };
    const completion = { ...native.completion, ...(native.completion.body && receiptFields(native.completion.body)) };
    const { relay, reply } = message.expectReply ? route(message, completion) : {};
    return { received, completion: { ...completion, ...(relay && { relay }) }, reply };
  }

  function receiptView({ target, confirmedIds, scope = messages } = {}) {
    const carriers = new Map();
    const link = (members, carrier, inputId) => {
      for (const id of members ?? []) {
        const links = carriers.get(id) ?? [];
        links.push({ carrier, inputId });
        carriers.set(id, links);
      }
    };
    for (const carrier of scope) {
      link(carrier.combinedWaves, carrier);
      for (const action of carrier.deliveryActions ?? []) {
        if (action.previousBatch) {
          for (const inputId of action.previousBatch.inputIds ?? [action.previousBatch.inputId]) {
            if (inputId) link(action.previousBatch.members, carrier, inputId);
          }
        }
      }
    }
    const sameDestination = (left, right, sessionId) => {
      const expected = left.sessionId;
      const observed = sessionId ?? right.sessionId;
      return (!expected || !observed || expected === observed) &&
        (left.addr === right.addr || expected && expected === observed && left.provider === right.provider);
    };
    function direct(message, inputId) {
      if (message.received && (!inputId || message.received.inputId === inputId)) return message.received;
      const received = delivery.receipt?.(message.id, message.target, inputId);
      if (received) return received;
      if ((!inputId || inputId === message.id) && confirmedIds?.has(message.id) && sameDestination(message.target, target)) {
        return { at: message.attemptAt ?? Date.now(), sessionId: target.sessionId, inputId: message.id, recovered: true };
      }
    }
    const linksFor = message => (carriers.get(message.id) ?? []).filter(({ carrier }) =>
      carrier.id !== message.id && sameDestination(message.target, carrier.target));
    function fromCarrier(message, carrier, received) {
      if (received && !received.fromCombinedPayload && sameDestination(message.target, carrier.target, received.sessionId) &&
          (!received.manual || carrier.attemptAt != null)) {
        return { ...received, carrierId: carrier.id, fromCombinedPayload: true, recovered: true, inputId: received.inputId ?? carrier.id };
      }
    }
    function receiptFor(message) {
      const received = direct(message);
      if (received) return received;
      for (const { carrier, inputId } of linksFor(message)) {
        const inherited = fromCarrier(message, carrier, direct(carrier, inputId));
        if (inherited) return inherited;
      }
    }
    return { receiptFor, linksFor, fromCarrier };
  }

  function settleConfirmedMembers(view = currentReceipts(), { scope = messages, includeDirect = false } = {}) {
    const settled = [];
    for (const message of scope) {
      if (message.received || manuallySettled(message)) continue;
      const received = view.receiptFor(message);
      if (!received || !includeDirect && !received.carrierId) continue;
      recordLegacyReceipt(message, { received });
      settled.push(message.id);
    }
    if (settled.length) save();
    return settled;
  }

  async function checkLegacyReceipt(message) {
    const observation = await inspect(message.target);
    const native = observation && transport.nativeDelivery?.(message, observation, { receiptOnly: true });
    const expectedSession = message.nativeAttempt?.sessionId ?? message.target.sessionId;
    const dropped = native?.dropped === true && Boolean(observation.row?.sessionId &&
      (!expectedSession || observation.row.sessionId === expectedSession) && (message.nativeAttempt?.streamId ?? observation.streamId));
    return { receipt: legacyReceipt(message, native), dropped };
  }

  function checkRetry(message, record, confirmOnly) {
    const view = receiptView();
    const received = view.receiptFor(message);
    if (received) return { receipt: { received } };
    const links = view.linksFor(message);
    const journalLinks = links.filter(({ carrier, inputId }) => delivery.query({ id: carrier.id })[0]?.attempts
      ?.some(attempt => !inputId || attempt.inputId === inputId));
    const legacyCarrier = links.find(link => !link.inputId && !journalLinks.includes(link))?.carrier;
    const legacyAttempt = message => message.attemptAt != null || message.phase === 'sending' ||
      message.upgradeHold?.reason === 'legacy-write-uncertain';
    function checkLegacy() {
      if (confirmOnly) return;
      if (legacyCarrier && legacyAttempt(legacyCarrier)) {
        return checkLegacyReceipt(legacyCarrier).then(evidence => {
          const inherited = view.fromCarrier(message, legacyCarrier, evidence.receipt?.received);
          return inherited ? { receipt: { received: inherited } } : { dropped: evidence.dropped };
        });
      }
      if (legacyCarrier?.phase === 'received' && !legacyCarrier.received || message.combinedInto && links.length === 0) return {};
      if (!record?.attempts?.length && legacyAttempt(message)) return checkLegacyReceipt(message);
    }
    if (!record?.attempts?.length && !journalLinks.length) return checkLegacy();
    return (async () => {
      if (record?.attempts?.length) {
        const reviewed = await delivery.review?.(message.id);
        const received = reviewed?.receipt;
        if (received && (!message.target.sessionId || !received.sessionId || message.target.sessionId === received.sessionId)) {
          return { receipt: { received } };
        }
      }
      let carriersAbsent = true;
      for (const { carrier, inputId } of journalLinks) {
        const reviewed = await delivery.review?.(carrier.id, inputId);
        const inherited = view.fromCarrier(message, carrier, reviewed?.receipt);
        if (inherited) return { receipt: { received: inherited } };
        carriersAbsent &&= reviewed?.absent === true;
      }
      if (!carriersAbsent) return {};
      return checkLegacy();
    })();
  }

  // One-time import of attempts left by the previous daemon. Ambiguous writes
  // stay isolated for an operator, and never become new journal attempts.
  function migrateLegacyAttempt(message, observation, at) {
    if (message.phase !== 'sending' || message.received || message.deliveryModule) return;
    const recovered = legacyReceipt(message, observation && transport.nativeDelivery?.(message, observation));
    if (recovered) {
      recordLegacyReceipt(message, recovered);
      if (recovered.reply) messages.push(recovered.reply);
    } else {
      const upgrade = store.state.queueUpgrade ??= { id: randomUUID(), startedAt: at, finishedAt: at };
      message.phase = 'upgrade-held';
      message.upgradeHold = { id: upgrade.id, at, target: message.target.addr, reason: 'legacy-write-uncertain',
        ageMs: deliveryAge(message, at) };
    }
    save();
  }

  function targetTurnEnded(message) {
    message.issue = 'target-turn-ended';
    if (message.mode === 'interrupt') {
      message.phase = 'refused';
    } else {
      message.mode = 'queue';
      message.phase = 'queued';
    }
    save();
  }

  function failRequest(message, issue, at = Date.now()) {
    message.phase = 'refused';
    message.issue = issue;
    message.refusedAt = at;
    delete message.providerPendingUntil;
    save();
  }

  async function stop(message, observation) {
    message.phase = 'stopping';
    message.stopAttemptAt ??= Date.now();
    if (observation.hostIncarnation) message.hostStopAttempt = observation.hostIncarnation;
    save();
    try {
      const attempt = await transport.interrupt(message, transport.plan(message.target.provider, 'interrupt').stop, observation);
      if (Number.isFinite(attempt?.deadlineAt)) {
        message.providerPendingUntil = attempt.deadlineAt;
        save();
        return;
      }
      if (attempt?.confirmed === true) return markStopped(message);
    } catch (error) {
      if (providerFailures.has(error.kind)) return failRequest(message, error.kind);
      if (error.kind === 'status_mismatch') return targetTurnEnded(message);
      if (refusals.has(error.kind)) message.phase = 'queued';
      else if (error.kind === 'input-refused') {
        message.phase = 'refused';
        message.issue = 'unsupported-interrupt';
      } else message.issue = 'uncertain-stop';
      save();
      report(error.message);
      return;
    }
    message.stopKeySent = true;
    save();
  }

  function confirmStop(message, observation) {
    if (observation.state === 'busy' && !transport.sameTurn(message.active, observation.active)) {
      targetTurnEnded(message);
      return;
    }
    if (!writableAgent(observation.agent)) return;
    const ended = transport.interruptOutcome?.(message, observation);
    if (ended && !ended.canceled) {
      targetTurnEnded(message);
      return;
    }
    if (ended?.canceled) markStopped(message);
  }

  function markStopped(message) {
    message.phase = 'stopped';
    message.stoppedAt = Date.now();
    delete message.issue;
    save();
  }

  async function admit(message, observation, waves, decorate) {
    const { deliveryAppendix, resultContext, ...extras } = message.payloadFrozen ? {} : await decorate?.(message, waves) ?? {};
    const waveSeparator = waves.length && message.target.provider === 'agy' && !message.combinedWaves ?
      '\n--- Loom result ---\n' : message.waveSeparator;
    const decorated = { ...message, ...extras, waveSeparator };
    const combined = combinedDeliveryText(decorated, waves);
    const automatic = message.replyKey || message.waveBatch || message.continuationBatch || message.projectEvents;
    let text = combined;
    if (!message.payloadFrozen && automatic) {
      const limit = replyLimit?.() ?? defaultReplyBytes;
      const options = { attachFile: Boolean(message.reviewerResult || decorated.gateRejection) };
      const overflow = Buffer.byteLength(combined) > limit;
      text = replyForDelivery(project, resultContext && overflow ? resultContext + '\n\n' + combined : combined, limit, options);
      if (resultContext) {
        const [heading, ...lines] = resultContext.split('\n');
        let preview = heading;
        for (const line of lines) {
          if (Buffer.byteLength(wireText(message.id, preview + '\n' + line + '\n\n' + text)) > limit) break;
          preview += '\n' + line;
        }
        if (preview !== heading) text += '\n\n' + preview;
      }
    } else if (!message.payloadFrozen && waves.length && message.wireBody === undefined) {
      const batch = waves.map(wave => wave.text).join('\n\n');
      const brief = replyForDelivery(project, batch, replyLimit?.());
      if (brief !== batch) text = combinedDeliveryText(decorated, [{ text: brief }]);
    }
    if (!message.payloadFrozen) {
      text = replyForDelivery(project, text, 16_000);
      if (!automatic && resultContext) text += '\n\n' + resultContext;
      if (deliveryAppendix) text += '\n\n' + deliveryAppendix;
    }
    try { await delivery.prepare?.({ ...message, ...extras }); }
    catch (error) {
      if (error.kind !== 'input-refused') throw error;
      return failRequest(message, error.kind);
    }
    Object.assign(message, extras);
    if (message.mode === 'steer' && message.urgent !== true) message.mode = 'queue';
    if (waveSeparator) message.waveSeparator = waveSeparator;
    if (text !== combined) message.wireBody = text;
    message.payloadFrozen = true;
    if (waves.length) {
      message.combinedWaves = waves.map(wave => wave.id);
      for (const wave of waves) wave.combinedInto = message.id;
    }
    message.phase = 'queued';
    message.pendingReason = pendingReason(observation);
    if (observation.hostIncarnation) message.hostAttempt = observation.hostIncarnation;
    message.deliveryModule = true;
    message.deliveryPayload = text;
    delete message.waitingForWritable;
    save();
    delivery.send(message, text);
  }

  function settleCombined(group) {
    const primaries = new Map(group.filter(message => message.combinedWaves).map(message => [message.id, message]));
    let changed = false;
    for (const wave of group.filter(message => message.combinedInto)) {
      const primary = primaries.get(wave.combinedInto);
      if (!primary) continue;
      if (wave.received) {
        if (wave.received.carrierId === primary.id && primary.received && primary.completion && !wave.completion &&
            (!primary.received.inputId || primary.received.inputId === wave.received.inputId)) {
          wave.completion = primary.completion;
          changed = true;
        }
        continue;
      }
      if ([primary, wave].some(item => heldDelivery(item) || manuallySettled(item))) continue;
      if (primary.phase === 'refused') {
        delete wave.combinedInto;
        wave.phase = 'queued';
        for (const key of ['received', 'completion', 'issue', 'refusedAt']) delete wave[key];
        changed = true;
        continue;
      }
      for (const field of ['phase', 'received', 'completion', 'issue', 'refusedAt', 'corruption']) {
        if (wave[field] === primary[field]) continue;
        if (wave[field] != null && JSON.stringify(wave[field]) === JSON.stringify(primary[field])) continue;
        if (primary[field] === undefined) delete wave[field];
        else wave[field] = primary[field];
        changed = true;
      }
    }
    for (const primary of primaries.values()) {
      if (primary.payloadFrozen || group.some(wave => wave.combinedInto === primary.id)) continue;
      delete primary.combinedWaves;
      changed = true;
    }
    if (changed) save();
  }

  async function inspect(target) {
    try {
      return await transport.inspect(target);
    } catch (error) {
      report(error.message);
    }
  }

  async function recoverInterrupt(message, observation) {
    if (message.stopKeySent || !message.hostStopAttempt || !transport.recoverAttempt) return;
    let result;
    try { result = await transport.recoverAttempt(message, observation); }
    catch (error) { report(error.message); return; }
    if (!result) return;
    if (result.status === 'pending' && Number.isFinite(result.deadlineAt)) {
      if (message.providerPendingUntil !== result.deadlineAt || message.issue?.startsWith('uncertain')) {
        message.providerPendingUntil = result.deadlineAt;
        delete message.issue;
        save();
      }
      return;
    }
    if (result.status === 'uncertain') {
      if (message.providerPendingUntil !== undefined) {
        delete message.providerPendingUntil;
        message.issue = 'uncertain-stop';
        save();
      }
      return;
    }
    if (!['absent', 'refused', 'accepted'].includes(result.status)) return;
    delete message.providerPendingUntil;
    if (providerFailures.has(result.kind)) return failRequest(message, result.kind);
    if (result.kind === 'status_mismatch') return targetTurnEnded(message);
    if (result.status === 'accepted') message.stopKeySent = true;
    else if (result.kind === 'input-refused') return failRequest(message, 'unsupported-interrupt');
    else {
      message.phase = 'queued';
      delete message.stopAttemptAt;
    }
    delete message.issue;
    save();
  }

  function pendingReason(observation) {
    const state = observation?.agent?.state;
    if (state == null) return 'agent-state-unreported';
    if (state === 'working') return 'agent-state-working';
    if (state === 'blocked') return 'target-awaiting-user';
    return 'waiting-writable';
  }

  async function observeTarget(all, at, canDispatchMessage) {
    const observation = await inspect(all[0].target);
    const group = all.filter(message => !message.combinedInto);
    for (const message of group) {
      if (heldDelivery(message) || manuallySettled(message)) continue;
      if (message.deliveryModule && delivery.active) await reconcileAgentDelivery(message, observation, at);
      else if (delivery.active) migrateLegacyAttempt(message, observation, at);
      if (!observation || heldDelivery(message) || deliveryFailed(message)) continue;
      if (observation.state === 'finished') {
        if (message.received || !pendingReply(message) ||
            mayReroute(message) && canDispatchMessage?.(message) === false) continue;
        message.phase = 'target-ended';
        message.issue = 'target-ended';
        message.refusedAt = observation.row?.endedAt ?? at;
        delete message.providerPendingUntil;
        delete message.waitingForWritable;
        save();
      } else if (message.phase === 'stopping') {
        await recoverInterrupt(message, observation);
        confirmStop(message, observation);
        if (message.phase === 'stopping' && message.providerPendingUntil <= at) {
          failRequest(message, 'request-timeout', at);
        }
      } else if (message.phase === 'queued' && !message.deliveryModule) {
        const sampled = queueObservation(store.state.queueUpgrade, message, observation, at);
        if (sampled) {
          message.queueObservation = sampled;
          save();
        }
      }
    }
    settleConfirmedMembers(receiptView({ scope: all }), { scope: all });
    settleCombined(all);
    return observation;
  }

  async function processTarget(all, observation, { canDispatch, canDispatchMessage, known, at, coalesceMs, decorate } = {}) {
    const group = all.filter(message => !message.combinedInto);
    const target = group[0]?.target;
    if (!target || !observation || observation.state === 'finished' ||
        !delivery.active) return;
    const byId = new Map(all.map(message => [message.id, message]));
    const { receiptFor } = currentReceipts();
    const eligible = message => awaitingDelivery(message) && !receiptFor(message) &&
      (!canDispatchMessage || canDispatchMessage(message)) && combinedAllowed(message, id => byId.get(id), receiptFor);
    const queued = group.filter(message => !message.deliveryModule && message.phase === 'queued' && eligible(message));
    const streams = queued.filter(message => message.streamAt != null && !releasedDelivery(message)).sort((a, b) => a.streamAt - b.streamAt);
    const receiving = group.some(message => message.phase === 'sending' || missingCompletion(message));
    const completed = group.filter(message => message.received?.at != null && message.completion?.at != null);
    const waiting = streams.filter(message => !message.streamWaited &&
      (observation.state === 'busy' || receiving || completed.some(turn =>
        message.streamAt >= turn.received.at && message.streamAt <= turn.completion.at)));
    for (const message of waiting) message.streamWaited = true;
    if (waiting.length) save();
    if (canDispatch && !canDispatch(target)) return;
    const cutoff = streams[0]?.streamAt + coalesceMs;
    const overdue = streams.some(message => message.streamWaited);
    const cohort = overdue ? streams : streams.filter(message =>
      message.streamCohortReady || at >= cutoff && message.streamAt <= cutoff);
    const stream = cohort[0];
    const pending = queued.filter(message => message.streamAt != null && !releasedDelivery(message) ?
      message === stream : !known || known.has(message.id));
    const priority = pending.find(message => message.superPriority && message.mode === 'queue');
    const rescue = pending.find(releasedDelivery);
    const next = group.find(message => message.phase === 'stopped' && eligible(message)) ??
      pending.find(message => message.mode === 'interrupt') ?? pending.find(message => message.startup) ?? priority ?? rescue ?? (overdue ? stream : undefined) ?? pending[0];
    if (!next) return;
    if (next.mode === 'interrupt' && next.phase === 'queued') {
      if (group.some(message => message.phase === 'stopping' && transport.sameTurn(message.active, next.active))) return;
      const fresh = await inspect(target);
      if (fresh?.agent?.state === 'working' && !fresh.agent.closed && transport.sameTurn(next.active, fresh.active)) {
        await stop(next, fresh);
      } else if (writableAgent(fresh?.agent) || fresh?.agent?.state === 'working') {
        targetTurnEnded(next);
      }
      return;
    }
    const combined = (next.combinedWaves ?? []).map(id => byId.get(id)).filter(Boolean);
    if (next === stream) {
      for (const peer of cohort.slice(1)) peer.streamCohortReady = true;
    }
    await admit(next, observation, combined, decorate);
    return true;
  }

  function rerouteMessage(message, target, quota) {
    message.originalTarget ??= message.target.addr;
    if (quota) message.reroutedFrom ??= message.originalTarget;
    message.target = target;
    message.phase = 'queued';
    if (message.memoryRecipient && message.memoryRecipient !== target.addr ||
        message.roleSkillRecipient && message.roleSkillRecipient !== target.addr ||
        message.roleRules && message.roleRules.addr !== target.addr || message.todoReminders?.length) {
      for (const key of ['wireBody', 'payloadFrozen', 'payloadDigest', 'memoryRecipient',
        'memoryAccess', 'memoryCursor', 'memoryCompaction', 'skillModules', 'skillDeferred',
        'roleSkillVersion', 'roleSkillRecipient', 'roleRules', 'recoveryCheck', 'skillDenialOf', 'skillRedNotices', 'skillCompactionAt',
        'resumeCheckpoint', 'gateRejection', 'todoReminders', 'todoReminderAt']) delete message[key];
    }
    for (const key of ['active', 'issue', 'refusedAt', 'waitingForWritable']) delete message[key];
  }

  function combinedAllowed(message, find, receiptFor) {
    return !message.combinedWaves?.some(id => {
      const member = find(id);
      return member && (releasedDelivery(member) && member.combinedInto !== message.id ||
        heldDelivery(member) || manuallySettled(member) || receiptFor?.(member));
    });
  }

  async function step(routeTarget, { quotaTarget, beforeDispatch, canDispatch, canDispatchMessage, messageIssue,
    now = Date.now, coalesceMs = 0, decorate } = {}) {
    ingest();
    settleConfirmedMembers();
    const dispatchAllowed = blocked => message => !blocked.has(message.id) && canDispatchMessage?.(message) !== false;
    const canSend = record => {
      if (record.id.startsWith('agent-reminders:')) {
        const target = record.target.replace(/^oar:/, '');
        return !messages.some(message => message.target.addr === target && heldDelivery(message));
      }
      const message = messages.find(item => item.id === record.id);
      if (!message || message.combinedInto || !awaitingDelivery(message)) return false;
      const { receiptFor } = currentReceipts();
      const interrupting = message && messages.some(item => item !== message && item.target.addr === message.target.addr &&
        item.mode === 'interrupt' && ['stopping', 'stopped'].includes(item.phase));
      return Boolean(message.target.addr === record.target.replace(/^oar:/, '') && !receiptFor(message) && !manuallySettled(message) &&
        !interrupting && combinedAllowed(message, id => messages.find(item => item.id === id), receiptFor) &&
        canDispatch?.(message.target) !== false && dispatchAllowed(upgradeQueueBlockers(store))(message));
    };
    // Stage every currently admitted message before waking the journal so it can
    // combine the eligible queue just before its native send.
    delivery.setDispatchGate(() => false);
    try { await stage(); }
    finally { delivery.setDispatchGate(canSend); }

    async function processAll(group, observation, options) {
      while (await processTarget(group, observation, options)) {
        // processTarget advances exactly one business envelope per iteration.
      }
    }

    async function stage() {
      function reroute() {
        protectQueuedFollowers(store, now());
        const blocked = upgradeQueueBlockers(store);
        const routed = new Set();
        for (const message of messages) {
          if (blocked.has(message.id) || !mayReroute(message)) continue;
          const quota = quotaTarget?.(message);
          const target = quota ?? routeTarget?.(message);
          if (!target || target.addr === message.target.addr) continue;
          if (message.deliveryModule && (message.memoryAccess || !delivery.retarget?.(message.id, target))) continue;
          rerouteMessage(message, target, Boolean(quota));
          routed.add(targetScope(message));
        }
        if (routed.size && !protectQueuedFollowers(store, now())) save();
        return routed;
      }
      reroute();
      function filterMessages() {
        let filtered = false;
        for (const message of messages) {
          if (!['queued', 'stopped'].includes(message.phase) || message.combinedInto) continue;
          const issue = messageIssue?.(message);
          if (!issue) continue;
          message.phase = 'refused';
          message.refusedAt = now();
          message.issue = issue;
          filtered = true;
        }
        if (filtered) save();
      }
      if (messageIssue) filterMessages();
      const groups = () => Map.groupBy(messages, targetScope);
      const active = [...groups()].filter(([, group]) => group.some(needsObservation));
      if (beforeDispatch) {
        const known = new Set(messages.map(message => message.id));
        const observed = new Map(await Promise.all(active.map(async ([key, group]) =>
          [key, await observeTarget(group, now(), canDispatchMessage)])));
        await beforeDispatch();
        const rerouted = reroute();
        if (messageIssue) filterMessages();
        const at = now();
        const allowed = dispatchAllowed(upgradeQueueBlockers(store));
        await Promise.all([...groups()].filter(([key, group]) => observed.has(key) || rerouted.has(key) ||
          group.some(message => !known.has(message.id) && message.streamAt != null)).map(async ([key, group]) =>
          processAll(group, observed.has(key) ? observed.get(key) : await observeTarget(group, at, canDispatchMessage),
            { canDispatch, canDispatchMessage: allowed, known, at, coalesceMs, decorate })));
      } else {
        await Promise.all(active.map(async ([, group]) => {
          const observation = await observeTarget(group, now(), canDispatchMessage);
          return processAll(group, observation,
            { canDispatch, canDispatchMessage: dispatchAllowed(upgradeQueueBlockers(store)), at: now(), coalesceMs, decorate });
        }));
      }
    }
  }

  async function observe(targets, at) {
    ingest();
    protectQueuedFollowers(store, at);
    const groups = Map.groupBy(messages.filter(message => targets.has(message.target.addr)), targetScope);
    await Promise.all([...groups.values()].filter(group => group.some(needsObservation))
      .map(group => observeTarget(group, at)));
  }

  function routesForTurn(addr, reply) {
    const related = new Set(messages.filter(({ target, completion }) => target.addr === addr &&
      completion && completion.sessionId === reply.sessionId &&
      (completion.at === reply.at || (reply.turnId && completion.turnId === reply.turnId)))
      .map(message => message.id));
    if (related.size) return [...new Set(messages.filter(message => related.has(message.replyTo) &&
      message.replyKey && !deliveryFailed(message)).map(message => message.target.addr))];
  }

  function enqueue(message) {
    const existing = messages.find(item => item.id === message.id);
    if (existing) return existing;
    messages.push(message);
    try { if (!protectQueuedFollowers(store, Date.now())) save(); }
    catch (error) { messages.pop(); throw error; }
    return message;
  }

  function handoverMessages(predecessor, successor, apply = false, quota = false) {
    if (apply) settleConfirmedMembers();
    const affected = messages.filter(message => !message.startup && message.target.addr === predecessor &&
      (mayReroute(message) || !quota && pendingReply(message)));
    const plan = affected.map(message => ({ id: message.id, action: mayReroute(message) ? 'reroute' : 'void' }));
    if (!apply || !affected.length) return plan;
    const before = affected.map(message => ({ ...message }));
    for (const [i, message] of affected.entries()) {
      message.originalTarget ??= predecessor;
      if (plan[i].action === 'reroute') {
        if (message.deliveryModule && (message.memoryAccess || !delivery.retarget?.(message.id, successor))) {
          message.phase = 'refused';
          message.issue = 'handover-void';
          message.refusedAt = Date.now();
          continue;
        }
        rerouteMessage(message, successor, quota);
      } else {
        message.phase = 'refused';
        message.issue = 'handover-void';
        message.refusedAt = Date.now();
      }
    }
    try { save(); } catch (error) {
      for (const [i, message] of affected.entries()) {
        for (const field of Object.keys(message)) delete message[field];
        Object.assign(message, before[i]);
      }
      throw error;
    }
    return plan;
  }

  function refuseQueued(message, issue) {
    if (message.phase !== 'queued') return;
    message.phase = 'refused';
    message.issue = issue;
    save();
  }

  function replayForResume(addr, target, evidence) {
    ingest();
    const scope = messages.filter(message => message.target?.addr === addr);
    const view = receiptView({ target, confirmedIds: evidence.confirmedIds, scope });
    const settled = settleConfirmedMembers(view, { scope, includeDirect: true });
    const pending = messages.filter(message => message.target?.addr === addr &&
      !message.received && !heldDelivery(message) && !manuallySettled(message));
    const result = replayDeliveries(pending, target, { ...evidence, save });
    settleConfirmedMembers();
    return { replayed: result.replayed, deduplicated: [...new Set([...settled, ...result.deduplicated])] };
  }

  function updateMessage(message, changes) {
    const previous = Object.fromEntries(Object.keys(changes).map(key => [key, message[key]]));
    Object.assign(message, changes);
    try { save(); }
    catch (error) { Object.assign(message, previous); throw error; }
  }

  function applyDisposition(message) {
    invalidateReceipts();
    const sequence = message?.deliveryActions?.length;
    const event = sequence && message.deliveryActions.at(-1);
    if (event?.syncJournal && (event.action !== 'release' || !message.received)) {
      delivery.applyDisposition?.(message.id, event, sequence);
    }
  }

  return { step, observe, routesForTurn, enqueue, refuseQueued, handoverMessages, replayForResume, updateMessage,
    protectUpgradeQueue(upgrade) { ingest(); settleConfirmedMembers(); protectUpgradeQueue(store, upgrade); },
    syncDispositions() { settleConfirmedMembers(); messages.forEach(applyDisposition); },
    disposeDelivery(args, at, by) {
      return disposeDelivery(store, args, at, by, { delivery, checkRetry, applyDisposition, settleConfirmedMembers });
    },
    rerouteScheduledMessages: (previous, successor) => handoverMessages(previous, successor, true, true), messages };
}
