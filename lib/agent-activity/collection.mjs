import { clip, redact, sourceFile, testTotals } from './privacy.mjs';
import { ActivityError, digest, sha256, validId } from './store.mjs';

const id = value => validId(value) || Number.isSafeInteger(value) ? String(value) : null;
const stream = value => id(value) === null ? '' : sha256(String(value));
const position = source => [source.fileIdentity, source.byteOffset, source.pointer, source.streamId, source.seq, source.sha256];
export function transportOf(source) {
  if (source.seq != null) return digest([source.streamId, source.seq, source.pointer]);
  return source.fileIdentity ? digest([source.fileIdentity, source.byteOffset, source.pointer]) : null;
}
export const toolKey = (scope, callId) => digest(['tool', scope ?? '', id(callId)]);
const fullOutputs = new Set(['claude', 'opencode', 'kimi']);
const subagents = new Set(['agy', 'kimi']);
const roles = new Set(['user', 'assistant', 'developer', 'reasoning']);

function supersedes(row, prior) {
  if (row.priority > prior.priority) return true;
  if (row.kind !== 'messages' || row.priority !== prior.priority || row.content === prior.content) return false;
  const current = row.source;
  const old = prior.source;
  if (current.seq != null && old.seq != null) return current.streamId === old.streamId && current.seq > old.seq;
  return current.fileIdentity != null && current.fileIdentity === old.fileIdentity && current.byteOffset > old.byteOffset;
}

function fallbackKey(kind, source, facts) {
  // Keep the identities computed by earlier snapshots, including pruned records.
  const { fileBasename, ...location } = source;
  location.file = clip(sourceFile(redact(source.file), fileBasename), 256);
  if (typeof location.streamId === 'string') location.streamId = clip(redact(location.streamId), 256);
  const projected = facts.map(fact => ({ ...fact, source: location,
    ...(typeof fact.path === 'string' ? { path: clip(redact(fact.path), 2048) } : {}),
    ...(typeof fact.type === 'string' ? { type: clip(redact(fact.type), 100) } : {}),
  }));
  return digest([kind, position(location), projected]);
}

export function record(history, kind, key, source, content, facts = [], extra = {}) {
  const stable = key ?? fallbackKey(kind, source, facts);
  const alias = source.fileIdentity ? digest([source.fileIdentity, source.byteOffset, stable]) : null;
  const value = { key: stable, alias, kind, source, content, facts, ...extra };
  const existing = history.records.get(stable);
  if (!existing || supersedes(value, existing)) history.records.set(stable, value);
}

export function capture(maxBytes) {
  const fragments = new Map();
  let buffered = 0;
  const records = new Map();
  const turns = new Map();
  const turnIdentity = new Map();
  // Keep unfinished fragments in memory until completion. Omit overlong streams as a unit.
  function take(key) {
    const value = fragments.get(key);
    if (value) buffered -= value.bytes;
    fragments.delete(key);
    return value;
  }
  function append(key, scope, input, chunk, transport, turn) {
    if (typeof chunk !== 'string' || !chunk) return;
    let value = fragments.get(key);
    if (!value) {
      if (fragments.size >= 1024) throw new ActivityError('stream-full', 'Too many unfinished history streams.');
      value = { scope, input, turn, chunks: [], seen: new Set(), bytes: 0, omitted: false };
      fragments.set(key, value);
    }
    if (value.omitted || transport !== null && value.seen.has(transport)) return;
    const size = Buffer.byteLength(chunk);
    if (buffered + size > maxBytes || value.seen.size >= 65_536) {
      buffered -= value.bytes;
      Object.assign(value, { chunks: [], bytes: 0, omitted: true });
      value.seen.clear();
      return;
    }
    value.chunks.push(chunk);
    value.bytes += size;
    buffered += size;
    if (transport !== null) value.seen.add(transport);
  }
  return { records, turns, turnIdentity, fragments, take, append };
}

export function collectMessage(history, scope, inputId, messageId, role, content, source, partial = false) {
  if (typeof content !== 'string' && messageId == null) return;
  role = roles.has(role) ? role : 'assistant';
  const key = messageId == null ? null : digest(['message', scope, id(inputId), id(messageId)]);
  if (!key && partial) return;
  if (partial) {
    if (history.records.has(key)) return;
    const transport = transportOf(source);
    history.append(key, scope, id(inputId), content, transport, source.turn);
    const pending = history.fragments.get(key);
    if (pending) pending.role = role;
    return;
  }
  const pending = key && history.take(key);
  const body = content ?? (pending?.chunks.length ? pending.chunks.join('') : null);
  if (body === null && !pending?.omitted) return;
  record(history, 'messages', key, source, body, [],
    { role, priority: content == null ? 1 : 2, contentOmitted: body === null });
}

export function closeMessages(history, scope, inputId, source, confirmed) {
  const input = id(inputId);
  for (const [key, value] of history.fragments) {
    if (key === value.tool || value.scope !== scope ||
        (input !== null ? value.input !== input : value.turn !== source.turn)) continue;
    const pending = history.take(key);
    if (confirmed) record(history, 'messages', key, source, pending.chunks.join('') || null, [],
      { role: pending.role ?? 'assistant', priority: 0, contentOmitted: pending.omitted });
  }
}

function sideSource(value, content, turn) {
  if (!validId(value?.file) || !Number.isSafeInteger(value.byteOffset) || value.byteOffset < 0 ||
      (value.line != null && (!Number.isSafeInteger(value.line) || value.line < 1)) ||
      (value.sha256 != null && !/^[a-f0-9]{64}$/.test(value.sha256))) {
    throw new ActivityError('invalid-sidecar', 'Native enrichment requires a source location and optional original checksum.');
  }
  return {
    file: value.file, byteOffset: value.byteOffset, line: value.line ?? null,
    ...(validId(value.pointer) ? { pointer: value.pointer } : {}),
    sha256: value.sha256 ?? sha256(content), checksumOf: value.sha256 == null ? 'content' : 'source',
    at: null, turn,
  };
}

export function enrich(session, load, records, turnsByKey) {
  if (!load) return;
  let items;
  try { items = load({ ...session }); } catch {
    throw new ActivityError('source-unavailable', 'Native enrichment source is unavailable.');
  }
  if (!Array.isArray(items)) throw new ActivityError('invalid-sidecar', 'Native enrichment must return an array.');
  for (const item of items) {
    if (item?.projectId != null && item.projectId !== session.projectId) {
      throw new ActivityError('project-mismatch', 'Native enrichment belongs to another project.');
    }
    const scope = stream(item?.streamId);
    const parent = records.get(toolKey(scope, item?.callId));
    if (typeof item?.content !== 'string') throw new ActivityError('invalid-sidecar', 'Native enrichment requires final text.');
    if (item.kind === 'output' && fullOutputs.has(session.provider)) {
      if (!parent) continue;
      const content = item.content;
      const contentSource = sideSource(item.source, item.content, parent.source.turn);
      const facts = parent.facts.map(fact => fact.kind === 'tests' ?
        { ...fact, totals: testTotals(content) } : fact);
      records.set(parent.key, { ...parent, content, contentSource, contentOmitted: false, facts });
    } else if (item.kind === 'subagent' && subagents.has(session.provider)) {
      const turn = parent?.source.turn ?? turnsByKey.get(scope + '/' + stream(item.inputId));
      if (turn === undefined) continue;
      if (!id(item.eventId) || !Array.isArray(item.agentPath) || !item.agentPath.length ||
          !item.agentPath.every(validId)) throw new ActivityError('invalid-sidecar', 'Child enrichment requires a stable event and agent path.');
      const key = digest(['child', scope, id(item.inputId), item.agentPath, id(item.eventId)]);
      if (records.has(key)) continue;
      const source = sideSource(item.source, item.content, turn);
      records.set(key, { kind: 'subagents', key, alias: null, content: item.content, source, facts: [],
        agentPath: item.agentPath.slice(0, 16) });
    } else throw new ActivityError('invalid-sidecar', 'Native enrichment kind is unsupported for this provider.');
  }
}

function moveRecord(row, turns) {
  const source = value => value && turns.has(value.turn) ? { ...value, turn: turns.get(value.turn) } : value;
  const facts = row.facts.map(fact => ({
    ...fact, source: source(fact.source),
    ...(fact.callSource ? { callSource: source(fact.callSource) } : {}),
    ...(fact.resultSource ? { resultSource: source(fact.resultSource) } : {}),
  }));
  return { ...row, source: source(row.source), facts };
}

export function integrate(previous, history, session, adapter, clock) {
  const records = new Map(previous.records.map(row => [row.key, row]));
  const seen = { ...previous.seen };
  const turns = new Map(previous.turns.map(turn => [turn.identity, turn]));
  const mapping = new Map();
  let { turnCount, lastLoomSeq } = previous;
  let added = 0;
  let changed = false;
  for (const [local, info] of history.turns) {
    const prior = turns.get(info.identity);
    const turn = prior?.turn ?? ++turnCount;
    mapping.set(local, turn);
    if (!prior || !prior.expired && !prior.end && info.end) {
      turns.set(info.identity, { ...info, turn, start: { ...info.start, turn },
        end: info.end ? { ...info.end, turn } : null });
      changed = true;
    }
  }
  function insert(row) {
    if (seen[row.key] != null || (row.alias != null && seen[row.alias] != null)) return;
    if (!Number.isSafeInteger(lastLoomSeq + 1)) throw new ActivityError('store-full', 'History sequence is exhausted.');
    const loomSeq = ++lastLoomSeq;
    seen[row.key] = loomSeq;
    if (row.alias != null) seen[row.alias] = loomSeq;
    records.set(row.key, { ...row, loomSeq, storedAt: clock() });
    added++;
    changed = true;
  }
  for (const local of history.records.values()) {
    const row = moveRecord(local, mapping);
    const existing = records.get(row.key);
    if (!existing) insert(row);
    else if (!existing.contentSource && supersedes(row, existing)) {
      records.set(row.key, { ...row, content: row.content ?? existing.content, loomSeq: existing.loomSeq, storedAt: existing.storedAt });
      changed = true;
    }
  }
  if (adapter) {
    const fused = new Map(records);
    enrich(session, adapter, fused,
      new Map([...turns.values()].filter(turn => turn.key !== null).map(turn => [turn.key, turn.turn])));
    for (const row of fused.values()) {
      const prior = records.get(row.key);
      if (!prior) insert(row);
      else if (row !== prior && digest(prior) !== digest(row)) {
        records.set(row.key, row);
        changed = true;
      }
    }
  }
  return { added, changed, lastLoomSeq, turnCount, seen, records: [...records.values()], turns: [...turns.values()] };
}
