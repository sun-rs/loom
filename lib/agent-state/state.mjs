import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';

export const apps = Object.freeze({ 'claude-code': 'claude', antigravity: 'agy', 'opencode-mini': 'opencode', 'kimi-code': 'kimi' });
const states = new Set(['idle', 'working', 'done', 'blocked', 'error']);
const blocks = new Set(['permission', 'question', 'auth']);
export const terminalAddress = /^t[0-9a-z]+$/;
export const isTurn = turn => Number.isSafeInteger(turn) && turn >= 0;
export const canWrite = state => state === 'done' || state === 'idle';
export const writableAgent = row => Boolean(row && !row.closed && canWrite(row.state));

export const hcEnvelope = frame => frame?.method === 'event' && frame.jsonrpc === '2.0' ? frame.params : null;
function providerFor(app) {
  if (typeof app !== 'string') return null;
  const name = app.toLowerCase();
  return Object.hasOwn(apps, name) ? apps[name] : name;
}

export function oscEvent(frame, receivedAt) {
  const wire = hcEnvelope(frame);
  if (wire) {
    const { terminal: address, seq, type, data } = wire;
    if (!terminalAddress.test(address ?? '') || !isTurn(seq) || !isTurn(receivedAt)) return null;
    if (type === 'turn' && isTurn(data?.turn) && (data.state == null || states.has(data.state) || data.state === 'quota')) {
      return { source: 'hc', address, at: receivedAt, seq, signal: 'turn', state: data.state, turn: data.turn };
    }
    if (type !== 'status' || data?.reported === false ||
        (!states.has(data?.status?.state) && data?.status?.state !== 'quota')) return null;
    const records = Object.fromEntries(Object.entries(data.records ?? {}).filter(([, row]) => states.has(row?.state))
      .map(([id, row]) => [id, { provider: providerFor(row.app), state: row.state }]));
    return statusEvent(address, data.status, receivedAt, { seq, signal: 'status', records });
  }
  const event = frame?.event && typeof frame.event === 'object' ? frame.event : frame;
  const row = typeof event?.terminal === 'object' ? event.terminal : event;
  const status = row?.status ?? event?.status;
  const address = row?.address ?? event?.address ?? event?.terminal;
  const at = row?.status_ms ?? event?.status_ms ?? event?.at_ms;
  const created = row?.created_ms ?? event?.created_ms;
  const turn = status?.turn ?? row?.turn ?? event?.turn;
  if (!terminalAddress.test(address ?? '') || (!states.has(status?.state) && status?.state !== 'quota') || !Number.isSafeInteger(at) ||
      (created != null && (!Number.isSafeInteger(created) || at < created))) return null;
  return statusEvent(address, status, at, { created, turn: isTurn(turn) ? turn : null });
}

function statusEvent(address, status, at, fields) {
  return {
    source: 'hc', address, at, provider: providerFor(status.app), state: status.state === 'quota' ? 'error' : status.state, turn: null,
    kind: status.state === 'blocked' ? (blocks.has(status.kind) ? status.kind : 'unknown') :
      status.state === 'quota' || status.state === 'error' && status.kind === 'quota' ? 'quota' : null,
    ...fields,
  };
}

export function hcSnapshotEvent(row, receivedAt, seq) {
  const event = oscEvent({ ...row, status_ms: row.status_ms ?? receivedAt });
  return row.reported !== false && event && { ...event, at: receivedAt, since: event.at, seq, signal: 'snapshot' };
}

const sameState = (a, b) => a?.state === b.state && (a.kind ?? null) === (b.kind ?? null);
const sameObservation = (a, b) => sameState(a, b) && a.turn === b.turn &&
  a.provider === b.provider && isDeepStrictEqual(a.records, b.records);

function readCheckpoint(path, project) {
  let raw;
  try { raw = readFileSync(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const value = JSON.parse(raw);
  if (value?.version !== 1 || value.project !== project) throw new Error('invalid current checkpoint header');
  function rows(entries, key, valid) {
    if (!Array.isArray(entries)) throw new Error('invalid current checkpoint rows');
    const result = new Map();
    for (const row of entries) {
      if (typeof row?.[key] !== 'string' || result.has(row[key]) || !valid(row)) throw new Error('invalid current checkpoint row');
      result.set(row[key], row);
    }
    return result;
  }
  for (const row of Array.isArray(value.terminals) ? value.terminals : []) {
    if (row?.event?.state === 'quota') row.event = { ...row.event, state: 'error', kind: 'quota' };
  }
  return {
    terminals: rows(value.terminals, 'address', row => !row.event ||
      (row.event.address === row.address && states.has(row.event.state) && isTurn(row.event.at) &&
       (row.event.turn == null || isTurn(row.event.turn)))),
    items: rows(value.items, 'id', () => true),
  };
}

export class Current {
  terminals = new Map();
  items = new Map();

  constructor(project, archiveDir = null, stateDir = archiveDir) {
    this.project = project;
    this.archiveDir = archiveDir;
    this.checkpoint = stateDir && join(stateDir, encodeURIComponent(project) + '.current.json');
    const restored = this.checkpoint && readCheckpoint(this.checkpoint, project);
    if (restored) {
      this.terminals = restored.terminals;
      this.items = restored.items;
    }
  }

  save() {
    if (!this.checkpoint) return;
    const partial = this.checkpoint + '.' + randomUUID() + '.partial';
    const body = JSON.stringify({ version: 1, project: this.project,
      terminals: [...this.terminals.values()], items: [...this.items.values()] }) + '\n';
    try {
      writeFileSync(partial, body, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(partial, this.checkpoint);
    } finally {
      rmSync(partial, { force: true });
    }
  }

  setRow(map, key, next) {
    const old = map.get(key);
    if (isDeepStrictEqual(old, next)) return;
    if (next) map.set(key, next);
    else map.delete(key);
    try { this.save(); } catch (error) {
      if (old) map.set(key, old);
      else map.delete(key);
      throw error;
    }
  }

  register(info) {
    const old = this.terminals.get(info.address);
    this.setRow(this.terminals, info.address, { ...old, ...info });
  }

  clearStatus(address, { turn, seq } = {}) {
    const row = this.terminals.get(address);
    if (!row) return;
    const { event, workingSince, ...rest } = row;
    this.setRow(this.terminals, address, { ...rest, turn: turn ?? event?.turn ?? row.turn,
      seq: seq ?? event?.seq ?? row.seq });
  }

  apply(event, { reconcile = false } = {}) {
    const old = this.terminals.get(event.address);
    if (!old || (old.provider && event.provider && old.provider !== event.provider)) return null;
    if (old.created != null && event.created != null && old.created !== event.created) return null;
    const prior = old.event;
    if (event.state === 'quota') event = { ...event, state: 'error', kind: 'quota' };
    const state = event.state ?? prior?.state;
    if (!isTurn(event.at)) return null;
    const lastTurn = prior?.turn ?? old.turn ?? null;
    const lastSeq = prior?.seq ?? old.seq;
    const turn = isTurn(event.turn) ? event.turn : lastTurn;
    if (event.at < (prior?.at ?? 0) || turn < (lastTurn ?? 0) ||
        (!reconcile && event.seq != null && lastSeq != null && event.seq <= lastSeq)) return null;
    const turnFrame = event.source === 'hc' && event.signal === 'turn' && isTurn(event.seq) && turn > (lastTurn ?? -1) ?
      { turn, seq: event.seq, at: event.at } : old.turnFrame;
    if (!states.has(state)) {
      if (event.signal !== 'turn' || !isTurn(turn)) return null;
      const next = { ...old, turn, seq: event.seq, turnFrame };
      this.setRow(this.terminals, event.address, next);
      return next;
    }
    const nextEvent = { ...event, state, turn, source: event.source ?? old.source ?? 'hc',
      provider: event.provider ?? prior?.provider ?? old.provider ?? null };
    if (event.seq == null && lastSeq != null && !reconcile) nextEvent.seq = lastSeq;
    if (event.records === undefined && prior?.records && (!reconcile || sameState(prior, nextEvent))) nextEvent.records = prior.records;
    if (event.kind === undefined && (state === prior?.state || state === 'blocked')) {
      nextEvent.kind = prior?.state === state ? prior.kind : 'unknown';
    }
    if (!reconcile && prior && event.at === prior.at && nextEvent.seq === prior.seq && sameObservation(prior, nextEvent)) return null;
    nextEvent.since = sameState(prior, nextEvent) && prior.outcome === nextEvent.outcome ?
      prior.since ?? prior.at : event.since ?? event.at;
    const started = state !== 'working' ? undefined : prior?.state === 'working' && turn === prior.turn ?
      old.workingSince ?? nextEvent.since : event.since ?? event.at;
    const next = { ...old, created: event.created ?? old.created, event: nextEvent, workingSince: started, turnFrame };
    this.setRow(this.terminals, event.address, next);
    return next;
  }

  close(id, at, result) {
    const item = this.items.get(id);
    if (!item) return;
    this.archive({ ...item, closedAt: at, result }, at);
    this.setRow(this.items, id, undefined);
  }

  syncItems(items, at) {
    const next = new Map(items.map(item => [item.id, item]));
    const old = this.items;
    if (isDeepStrictEqual(old, next)) return;
    for (const [id, item] of old) if (!next.has(id)) {
      this.archive({ ...item, closedAt: at, result: 'removed-from-current-board' }, at);
    }
    this.items = next;
    try { this.save(); } catch (error) { this.items = old; throw error; }
  }

  archive(entry, at, retirementId) {
    if (!this.archiveDir) return;
    const date = new Date(at).toISOString().slice(0, 10);
    const path = join(this.archiveDir, `${date}.jsonl`);
    if (retirementId && this.archiveDate !== date) {
      let history = '';
      try { history = readFileSync(path, 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      this.retirements = new Set(history.split('\n').filter(Boolean).map(line => JSON.parse(line).retirementId));
      this.archiveDate = date;
    }
    if (retirementId && this.retirements.has(retirementId)) return;
    appendFileSync(path, JSON.stringify({ ...entry, ...(retirementId && { retirementId }) }) + '\n', { mode: 0o600, flush: true });
    if (retirementId) this.retirements.add(retirementId);
  }

  retire(address, at, observation) {
    const row = this.terminals.get(address) ?? observation;
    if (!row) return;
    const { state, kind, turn, streamId } = row.event ?? {};
    const retirementId = JSON.stringify([address, streamId, row.created, at]);
    this.archive({ address, source: row.source, cli: row.provider, state, kind, turn, streamId, closedAt: at }, at, retirementId);
    if (this.terminals.has(address)) this.setRow(this.terminals, address, undefined);
  }
}
