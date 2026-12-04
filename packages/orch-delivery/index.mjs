// @ts-check
import { randomUUID } from 'node:crypto';
import { createChannels } from './channel.mjs';
import { addressOf, freezeMessage } from './contract.ts';
import { openJournal } from './journal.mjs';

/** @typedef {import('./contract.ts').DeliveryRecord} DeliveryRecord */
/** @typedef {import('./contract.ts').DeliveryEvent} DeliveryEvent */
/** @typedef {import('./contract.ts').Options} DeliveryOptions */
/** @typedef {import('./contract.ts').DeliveryMessage} DeliveryMessage */
/** @typedef {import('./contract.ts').LiveSession} LiveSession */
/** @typedef {import('./contract.ts').Disposition} Disposition */
/** @typedef {Omit<DeliveryEvent, 'eventId'>} Event */
/** @typedef {Parameters<ReturnType<typeof openJournal>['saveBatch']>[0]} Entries */

/** @param {DeliveryRecord} record */
const lastAttempt = record => record.attempts.at(-1);
/** @param {DeliveryRecord} record */
const terminal = record => ['completed', 'failed', 'cancelled', 'closed'].includes(record.status);

/** One controller owns each journal. Register only sessions already attached to the same Hist.
 * @param {DeliveryOptions} options
 */
export function createCubeDelivery({
  directory, history, onEvent, confirmMs = 15_000, retryMs = 1_000, maxRetries = 2,
  longQueueMs = 600_000, transportTimeoutMs = 75_000,
}) {
  if (typeof directory !== 'string' || !directory ||
    ![confirmMs, retryMs, longQueueMs, transportTimeoutMs].every(value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) ||
    !Number.isSafeInteger(maxRetries) || maxRetries < 0 || (onEvent != null && typeof onEvent !== 'function')) {
    throw new TypeError('无效的投递配置');
  }

  const channels = createChannels(history);
  const journal = openJournal(directory);
  const records = new Map(journal.messages.sort((a, b) => a.order - b.order).map(record => [record.id, record]));
  /** @type {Map<string, LiveSession>} */
  const sessions = new Map();
  /** @type {Map<string, Promise<void>>} */
  const transmitting = new Map();
  const controller = new AbortController();
  let order = journal.messages.at(-1)?.order ?? 0;
  let closed = false;
  /** @type {Promise<void> | undefined} */
  let closePromise;
  /** @type {NodeJS.Immediate | undefined} */
  let scheduled;
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  let notifying = false;
  let notifyAfter = 0;

  /** @param {DeliveryRecord} record @param {Event['type']} type @returns {Event} */
  const eventOf = (record, type) => ({ type, at: Date.now(), id: record.id, target: record.target, record });
  /** @param {DeliveryRecord} record @param {Event['type'][]} types */
  function save(record, ...types) {
    journal.saveBatch([{ record }, ...types.map(type => ({ event: eventOf(record, type) }))]);
    records.set(record.id, record);
  }

  function schedule() {
    if (closed || scheduled) return;
    scheduled = setImmediate(() => {
      scheduled = undefined;
      if (!closed) pump();
    });
  }

  const watching = (async () => {
    const { signal } = controller;
    const heads = history.sessions();
    const fromCursor = heads.length ? Math.min(...heads.map(head => head.lastCursor)) : 0;
    for await (const row of history.subscribe({ all: true, fromCursor, signal })) {
      if (row.type === 'gap' || row.source === 'oar-record') schedule();
    }
  })();
  void watching.catch(error => process.emitWarning(String(error), { code: 'CUBE_DELIVERY_HIST' }));

  /** @param {DeliveryRecord} record @param {LiveSession | undefined} binding @param {number} now */
  function check(record, binding, now) {
    const last = lastAttempt(record);
    if (!last) return record;
    const proofs = record.attempts.map(attempt => ({ attempt, ...channels.inspect(record.to, attempt, binding?.key.openId) }));
    // Keep looking at earlier IDs even after a later attempt reached its write fence.
    const eligible = proofs.filter(proof => !record.started || proof.attempt.inputId === record.started.inputId);
    const match = eligible.find(proof => proof.started || proof.completion) ??
      eligible.find(proof => proof.observed) ??
      eligible.find(proof => proof.accepted && !proof.drop && !proof.attempt.dropped);
    const latest = proofs.at(-1);
    /** @type {Entries} */
    const entries = [];
    /** @param {DeliveryRecord} next @param {Event['type']} type */
    const stage = (next, type) => {
      record = next;
      entries.push({ record, event: eventOf(record, type) });
    };
    const accepted = match?.accepted ?? (!latest?.drop && last.transport?.kind === 'accepted' ?
      { inputId: last.inputId, at: last.returnedAt ?? last.sentAt, openId: last.baseline.openId } : undefined);
    if (accepted && !record.started && record.accepted?.inputId !== accepted.inputId) {
      stage({ ...record, accepted, status: 'input_accepted', reason: undefined }, 'input_accepted');
    }
    if (match?.observed && record.observed?.inputId !== match.observed.inputId) {
      record = { ...record, observed: match.observed };
      entries.push({ record });
    }
    if (match?.started && !record.started) {
      stage({ ...record, started: match.started, status: 'turn_started', reason: undefined }, 'turn_started');
    }
    if (match?.completion) {
      stage({ ...record, completion: match.completion, status: 'completed', reason: undefined }, 'completed');
    }
    if (entries.length) {
      journal.saveBatch(entries);
      records.set(record.id, record);
    }
    if (record.status === 'completed') return record;

    const gap = proofs.some(proof => proof.gap);
    const replaced = latest?.replaced;
    if (record.started && !gap && !replaced) return record;
    const negative = latest?.drop ?? (last.transport?.kind === 'absent' ? last.transport : latest?.refusal);
    if (!record.started && !match?.observed && !gap && negative &&
      (latest?.drop || (!match && !record.accepted && last.transport?.kind !== 'accepted')) &&
      proofs.slice(0, -1).every(proof => proof.attempt.transport?.kind === 'absent')) {
      if (record.status === 'queued') return record;
      const attempts = [...record.attempts.slice(0, -1), { ...last, transport: negative, dropped: Boolean(latest?.drop) }];
      const retry = negative.retryable && attempts.length <= maxRetries;
      const next = /** @type {DeliveryRecord} */ ({ ...record, attempts, accepted: undefined, reason: negative.reason,
        status: retry ? 'queued' : 'failed', retryAt: retry ? now + retryMs : undefined });
      save(next, 'rejected', ...(retry ? [] : /** @type {const} */ (['failed'])));
      return next;
    }
    if (gap || replaced || (record.status !== 'queued' && now >= last.deadline)) {
      const reason = replaced ? 'incarnation_replaced' : gap ? 'history_gap' : last.transport?.reason ?? 'confirmation_pending';
      const status = !record.started && (record.stalledAt !== undefined || now >= last.deadline) ? 'stalled' : 'verifying';
      if (record.status !== status || record.reason !== reason) {
        const stalledAt = status === 'stalled' ? record.stalledAt ?? now : record.stalledAt;
        /** @type {DeliveryRecord} */
        const next = { ...record, status, reason, stalledAt };
        if (status === 'stalled' && record.stalledAt !== undefined) save(next);
        else save(next, status);
        return next;
      }
    }
    return record;
  }

  /** @param {DeliveryRecord} record @param {LiveSession} binding */
  function transmit(record, binding) {
    const sentAt = Date.now();
    const inputId = randomUUID();
    const attempt = {
      inputId, sentAt, deadline: sentAt + transportTimeoutMs + confirmMs, prompt: record.text,
      baseline: { openId: binding.key.openId, cursor: channels.cursor(binding.key), durable: binding.session.capabilities.queue.durable },
    };
    // Freeze the attempt before any call into the runtime.
    save({ ...record, attempts: [...record.attempts, attempt], status: 'pending', retryAt: undefined,
      reason: undefined, stalledAt: undefined });
    const operation = channels.transmit(binding, attempt, transportTimeoutMs)
      .catch((/** @type {unknown} */ error) => ({ kind: /** @type {const} */ ('unknown'), reason: String(error) }))
      .then(transport => {
        const returnedAt = Date.now();
        const current = records.get(record.id);
        if (!current || lastAttempt(current)?.inputId !== inputId) return;
        save({ ...current, attempts: [...current.attempts.slice(0, -1),
          { ...attempt, transport, returnedAt, deadline: returnedAt + confirmMs }] });
      }).finally(() => {
        transmitting.delete(record.target);
        schedule();
      });
    transmitting.set(record.target, operation);
  }

  /** @param {number} now */
  function notify(now) {
    if (!onEvent || notifying || now < notifyAfter) return;
    const event = journal.next();
    if (!event) return;
    notifying = true;
    void Promise.resolve().then(() => onEvent(event)).then(() => {
      if (!closed) journal.ack(event.eventId);
      notifyAfter = 0;
    }).catch(() => { notifyAfter = Date.now() + retryMs; }).finally(() => {
      notifying = false;
      schedule();
    });
  }

  function pump() {
    clearTimeout(timer);
    let next = Infinity;
    const now = Date.now();
    /** @type {Map<string, string>} */
    const heads = new Map();
    for (const original of records.values()) {
      const { target } = original;
      if (terminal(original)) continue;
      const inFlight = transmitting.has(target);
      const binding = sessions.get(target);
      const record = inFlight ? original : check(original, binding, now);
      if (record.started || terminal(record)) continue;
      const blockedBy = heads.get(target);
      if (!blockedBy) heads.set(target, record.id);
      if (record.status === 'queued') {
        const due = record.queuedAt + longQueueMs;
        const report = !record.longQueueReported && now >= due;
        if (!record.longQueueReported && !report) next = Math.min(next, due);
        if (report) save({ ...record, blockedBy, longQueueReported: true }, 'long-queue');
        else if (record.blockedBy !== blockedBy) save({ ...record, blockedBy });
      }
      if (blockedBy || inFlight) continue;
      if (record.status !== 'queued') {
        const deadline = lastAttempt(record)?.deadline ?? 0;
        if (deadline > now) next = Math.min(next, deadline);
        continue;
      }
      if (!binding) continue;
      if (!channels.available(binding)) {
        next = Math.min(next, now + retryMs);
        continue;
      }
      if (now < (record.retryAt ?? 0)) next = Math.min(next, record.retryAt ?? 0);
      else {
        const current = records.get(record.id) ?? record;
        // Inspect all older attempt IDs again at the native write fence.
        const fenced = lastAttempt(current) ? check(current, binding, now) : current;
        if (fenced.status === 'queued') transmit(fenced, binding);
      }
    }
    notify(now);
    if (onEvent && !notifying && notifyAfter > now) next = Math.min(next, notifyAfter);
    if (Number.isFinite(next)) timer = setTimeout(schedule, Math.min(2_147_483_647, Math.max(1, next - Date.now())));
  }

  /** @param {DeliveryMessage} message */
  function send(message) {
    if (closed) throw new Error('投递实例已关闭');
    const { previous, envelope } = freezeMessage(message, message.id ?? randomUUID(), records, channels.readFinal);
    if (previous) return structuredClone(previous);
    /** @type {DeliveryRecord} */
    const record = { ...envelope, status: 'queued', queuedAt: Date.now(), order: ++order, attempts: [] };
    save(record, 'queued');
    schedule();
    return structuredClone(record);
  }

  /** @param {import('./contract.ts').Binding} key @param {import('@botiverse/oar').Session} session */
  function bind(key, session) {
    if (closed || session.id !== key.nativeId || !key.openId) throw new Error('Invalid delivery session binding');
    const target = addressOf(key);
    if (sessions.has(target)) throw new Error('Delivery session already bound');
    /** @type {LiveSession} */
    const binding = { key: { ...key }, session };
    sessions.set(target, binding);
    schedule();
    return () => { if (sessions.get(target) === binding) { sessions.delete(target); schedule(); } };
  }

  /** @param {DeliveryRecord} previous @param {Disposition & {at: number}} disposition @returns {DeliveryRecord} */
  function dispositionRecord(previous, disposition) {
    return { ...previous, disposition, status: disposition.action === 'cancel' ? 'cancelled' : 'closed' };
  }

  /** @param {string} id @param {Disposition} disposition */
  function applyDisposition(id, { action, inputId, reason }) {
    if (closed) throw new Error('投递实例已关闭');
    if ((action !== 'cancel' && action !== 'close') || typeof reason !== 'string' || !reason.trim()) {
      throw new TypeError('Invalid delivery disposition');
    }
    const previous = records.get(id);
    if (!previous || (previous.status !== 'verifying' && previous.status !== 'stalled') ||
        lastAttempt(previous)?.inputId !== inputId) return false;
    const at = Date.now();
    const checked = check(previous, sessions.get(previous.target), at);
    schedule();
    if (checked.started || (checked.status !== 'verifying' && checked.status !== 'stalled')) return false;
    const updated = dispositionRecord(checked, { action, inputId, reason, at });
    save(updated, action === 'cancel' ? 'cancelled' : 'closed');
    return true;
  }

  /** @param {import('./contract.ts').Query} [filter] */
  function query({ id, to, status, replyTo } = {}) {
    return [...records.values()].filter(record => (id == null || record.id === id) &&
      (to == null || record.target === addressOf(to)) && (status == null || record.status === status) &&
      (replyTo == null || record.replyTo === replyTo)).map(record => structuredClone(record));
  }

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    controller.abort();
    sessions.clear();
    clearTimeout(timer);
    if (scheduled) clearImmediate(scheduled);
    closePromise = Promise.allSettled([...transmitting.values(), watching]).then(() => journal.close());
    return closePromise;
  }

  schedule();
  return { send, query, bind, applyDisposition, close, wake: schedule };
}
