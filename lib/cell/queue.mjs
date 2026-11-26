import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeDirectory } from '../../cli/project.mjs';
import { readText, writeState } from '../../daemon/io.mjs';

const maxTimerDelay = 2_147_483_647;
const queuePath = project => join(runtimeDirectory(project), 'schedule-queue.json');
const invalidQueue = () => new Error('Invalid schedule queue state');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const deadline = value => value === null || Number.isFinite(value);
const publicFields = ['id', 'task', 'wave', 'cli', 'model', 'reason', 'resetsAt', 'detail'];
const requestFields = ['role', 'project', 'parent', 'caller', 'workerCaller', 'cwd', 'prompt', 'task', 'wave',
  'cli', 'model', 'mode', 'defaultMode', 'effort', 'profileChoice', 'fast', 'deliver', 'barrier',
  'handover-from', 'trust-workspace', 'expect-red', 'integration', 'tier', 'keep-warm', 'reason'];
const publicEntry = entry => Object.fromEntries(publicFields.filter(field => Object.hasOwn(entry, field))
  .map(field => [field, entry[field]]));

function privateEntry(entry) {
  if (!object(entry) || !['id', 'task', 'wave', 'cli', 'model', 'reason'].every(field => text(entry[field])) ||
      !deadline(entry.resetsAt) || entry.detail !== undefined && typeof entry.detail !== 'string' ||
      entry.previousAddr != null && !text(entry.previousAddr) || !object(entry.request) ||
      !text(entry.request.cwd) || !text(entry.request.prompt)) throw invalidQueue();
  const request = Object.fromEntries(requestFields.filter(field => {
    const value = entry.request[field];
    return Object.hasOwn(entry.request, field) && (value === null || ['string', 'boolean'].includes(typeof value));
  }).map(field => [field, entry.request[field]]));
  return { ...publicEntry(entry), request, ...(entry.previousAddr != null && { previousAddr: entry.previousAddr }) };
}

function load(saved) {
  if (saved === null) return { version: 1, pending: [], completed: [] };
  let state;
  try { state = JSON.parse(saved); }
  catch { throw invalidQueue(); }
  if (state?.version !== 1 || !Array.isArray(state.pending) || !Array.isArray(state.completed) ||
      !state.completed.every(text)) throw invalidQueue();
  const pending = state.pending.map(privateEntry);
  const ids = [...state.completed, ...pending.map(entry => entry.id)];
  if (new Set(ids).size !== ids.length) throw invalidQueue();
  return { version: 1, pending, completed: state.completed };
}

export function readScheduleQueue(project) {
  return load(readText(queuePath(project), null)).pending.map(publicEntry);
}

export function createScheduleQueue(project, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  resume, onError = () => {} } = {}) {
  const directory = runtimeDirectory(project);
  const path = queuePath(project);
  let saved = readText(path, null);
  let state = load(saved);
  let timer;
  let closed = false;
  let processing = false;
  let work = Promise.resolve();
  const parked = new Set();
  const list = () => state.pending.map(publicEntry);

  function verifyFile() {
    const actual = readText(path, null);
    if (actual !== null && actual !== saved) throw new Error('Schedule queue state changed on disk');
    return actual !== null;
  }

  function save(next) {
    verifyFile();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const contents = JSON.stringify(next) + '\n';
    try {
      writeState(path, contents);
    } catch (error) {
      // A directory sync can fail after the atomic rename made the file visible.
      try {
        if (readText(path, null) === contents) {
          saved = contents;
          state = next;
        }
      } catch { /* Preserve the original write error. */ }
      throw error;
    }
    saved = contents;
    state = next;
  }

  function cancelTimer() {
    if (!timer) return;
    clearTimer(timer.handle);
    timer = undefined;
  }

  function arm() {
    if (closed || processing) return;
    let earliest = Infinity;
    for (const { id, resetsAt } of state.pending) {
      if (resetsAt !== null && !parked.has(id)) earliest = Math.min(earliest, resetsAt);
    }
    if (timer?.deadline === earliest) return;
    cancelTimer();
    if (earliest === Infinity) return;
    const scheduled = { deadline: earliest };
    timer = scheduled;
    scheduled.handle = setTimer(() => {
      if (timer !== scheduled) return;
      timer = undefined;
      return run(false);
    }, Math.min(maxTimerDelay, Math.max(0, earliest - now())));
  }

  async function processReady(explicit) {
    if (closed) return;
    processing = true;
    try {
      const at = now();
      const ready = state.pending.filter(({ id, resetsAt }) =>
        (explicit || !parked.has(id)) && (resetsAt === null ? explicit : resetsAt <= at));
      for (const entry of ready) {
        if (closed) break;
        const { id } = entry;
        try {
          if (!verifyFile()) save(state);
          const attemptedAt = now();
          const result = await resume({ ...entry, request: { ...entry.request } });
          if (result?.kind === 'dispatched') {
            save({ ...state, pending: state.pending.filter(item => item.id !== id), completed: [...state.completed, id] });
            parked.delete(id);
          } else if (result?.kind === 'deferred' && text(result.reason) && deadline(result.resetsAt)) {
            const { reason, resetsAt } = result;
            if (reason !== entry.reason || resetsAt !== entry.resetsAt) {
              save({ ...state, pending: state.pending.map(item => item.id === id ? { ...item, reason, resetsAt } : item) });
            }
            if (resetsAt !== null && resetsAt <= attemptedAt) parked.add(id);
            else parked.delete(id);
          } else {
            throw new Error('Invalid schedule queue resume result');
          }
        } catch (error) {
          parked.add(id);
          await onError(error);
        }
      }
    } finally {
      processing = false;
      arm();
    }
  }

  function run(explicit) {
    if (closed) return work;
    const operation = work.then(() => processReady(explicit));
    work = operation.catch(() => {});
    return operation;
  }

  arm();
  return {
    enqueue(entry) {
      if (closed) throw new Error('Schedule queue is closed');
      const existing = state.pending.find(item => item.id === entry?.id);
      if (existing) {
        // Recover a lost file on an idempotent retry using the last valid state.
        if (!verifyFile()) save(state);
        return publicEntry(existing);
      }
      const item = privateEntry(entry);
      if (!state.completed.includes(item.id)) {
        try { save({ ...state, pending: [...state.pending, item] }); }
        finally { arm(); }
      } else if (!verifyFile()) {
        save(state);
      }
      return publicEntry(item);
    },
    list,
    wake: () => run(true),
    close() {
      closed = true;
      cancelTimer();
      return work;
    },
  };
}
