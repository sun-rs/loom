const replayable = new Set(['queued', 'target-ended', 'sending', 'stopping', 'stopped']);
const clearFields = [
  'active', 'barrier', 'issue', 'refusedAt', 'attemptAt', 'typedAt', 'stopAttemptAt', 'stopKeySent',
  'stoppedAt', 'hostAttempt', 'hostStopAttempt', 'nativeAttempt', 'providerPendingUntil',
  'waitingForWritable', 'pendingReason', 'stalledAt',
];

export function resumeDeliveryEvidence(events, deliveryId) {
  const confirmedIds = new Set();
  for (const event of events) {
    const id = event.inputId ?? event.deliveryId;
    if (id) confirmedIds.add(id);
    if (event.inputId && event.deliveryId) confirmedIds.add(event.deliveryId);
    if (typeof event.prompt === 'string') {
      const parsed = deliveryId(event.prompt);
      if (parsed) confirmedIds.add(parsed);
    }
    if (Array.isArray(event.inputIds)) for (const id of event.inputIds) confirmedIds.add(id);
  }
  const hadNativeTurns = confirmedIds.size > 0 ||
    events.some(event => ['turn-start', 'turn-end', 'input-received'].includes(event.type) ||
      ['UserPromptSubmit', 'Stop', 'PreInvocation'].includes(event.hook_event_name));
  return { confirmedIds, hadNativeTurns };
}

export function replayDeliveries(messages, target, { firstId, confirmedIds = new Set(), hadNativeTurns = false, save }) {
  const replayed = [];
  const deduplicated = [];
  const before = new Map();

  for (const message of messages) {
    if (confirmedIds.has(message.id)) {
      before.set(message, structuredClone(message));
      message.received = { at: message.attemptAt ?? Date.now(), sessionId: target.sessionId ?? null, recovered: true };
      message.phase = 'received';
      for (const field of ['issue', 'refusedAt', 'pendingReason', 'waitingForWritable']) delete message[field];
      deduplicated.push(message.id);
      continue;
    }
    if (message.id === firstId && hadNativeTurns) {
      deduplicated.push(message.id);
      continue;
    }
    if (!replayable.has(message.phase) && !(message.phase === 'refused' && message.issue === 'target-exited')) continue;
    before.set(message, structuredClone(message));
    message.target = target;
    if (!message.combinedInto) {
      message.phase = 'queued';
      for (const field of clearFields) delete message[field];
      replayed.push(message.id);
    }
  }

  if (before.size) {
    try { save(); }
    catch (error) {
      for (const [message, snapshot] of before) {
        for (const field of Object.keys(message)) delete message[field];
        Object.assign(message, snapshot);
      }
      throw error;
    }
  }
  return { replayed, deduplicated };
}
