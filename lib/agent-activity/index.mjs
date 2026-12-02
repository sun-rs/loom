import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { newIndex, materialize, project } from './evidence.mjs';
import { capture, integrate } from './collection.mjs';
import { ActivityError, digest, jsonBytes, openStore, projectKeyOf, sessionKeyOf, sha256, validId } from './store.mjs';
import { detailView, overviewView, compactItem, historySourceName, timing, viewFacts } from './views.mjs';
import { formats, streamOnly } from './formats.mjs';
import { clip, historyText, redact, sourceFile } from './privacy.mjs';
import { isoMillis } from './time.mjs';
export { openActivityFile } from './file.mjs';

const kinds = ['commands', 'files', 'tests', 'errors', 'denials', 'approvals', 'tools', 'timing', 'compactions'];
const signalKinds = new Set(['errors', 'denials', 'approvals']);
// Increment this when parsing, redaction or ordering changes the view.
const viewVersion = 4;
const probeBytes = 256;
const blockBytes = 64 * 1024;
const rawRoles = new Set(['super', 'auditor', 'leader']);
const defaultRetentionMs = 30 * 24 * 60 * 60 * 1000;

function rangeOf(range) {
  const from = range?.from ?? 0;
  const to = range?.to ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to) {
    throw new ActivityError('invalid-range', 'Range requires integers 0 <= from <= to.');
  }
  return { from, to };
}

function timeBound(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15) return value;
  if (typeof value === 'string') {
    const at = isoMillis(value);
    if (at !== null) return at;
  }
  throw new ActivityError('invalid-time-range', 'Use an ISO 8601 date or zoned timestamp, or an integer epoch millisecond value.');
}

function setting(value, fallback, maximum) {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) {
    throw new ActivityError('invalid-options', 'Activity limit is outside the supported bounds.');
  }
  return result;
}

function read(file, offset, length) {
  const bytes = file.read(offset, length);
  if (!Buffer.isBuffer(bytes) || bytes.length !== length) throw new ActivityError('source-changed', 'Source changed during read.');
  return bytes;
}

function signature(file, at) {
  const width = Math.min(at, probeBytes);
  if (!width) return null;
  const hash = createHash('sha256').update(read(file, 0, width));
  if (at > width) hash.update(read(file, at - width, width));
  return hash.digest('hex');
}

function stampOf(file) {
  const { identity, revision, size } = file.stat();
  const isStampPart = value => typeof value === 'string' || typeof value === 'bigint' || Number.isSafeInteger(value);
  if (!isStampPart(identity) || !isStampPart(revision) || !Number.isSafeInteger(size) || size < 0) {
    throw new ActivityError('source-unavailable', 'Transcript source has invalid metadata.');
  }
  return { identity: digest([typeof identity, String(identity)]), revision: digest([typeof revision, String(revision)]), size };
}

function hashPrefix(file, size) {
  const hash = createHash('sha256');
  for (let position = 0; position < size; position += blockBytes) {
    hash.update(read(file, position, Math.min(blockBytes, size - position)));
  }
  return hash;
}

function sameRevision(a, b) {
  return a?.identity === b.identity && a.size === b.size && a.revision === b.revision;
}

function parse(bytes) {
  try {
    const row = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    return row && typeof row === 'object' && !Array.isArray(row) ? row : null;
  } catch {
    return null;
  }
}

function jsonLines(file, size, start, line, limit, hash, hashedUntil, captureSource) {
  const entries = [];
  let segments = [];
  let length = 0;
  let offset = start;
  for (let position = start; position < size;) {
    const block = read(file, position, Math.min(blockBytes, size - position));
    if (hash) hash.update(block.subarray(Math.max(0, hashedUntil - position)));
    for (let i = 0; i < block.length;) {
      const newline = block.indexOf(10, i);
      const stop = newline < 0 ? block.length : newline;
      length += stop - i;
      if (length <= limit) segments.push(block.subarray(i, stop));
      else segments = [];
      if (newline < 0) break;
      line++;
      const bytes = length <= limit ? Buffer.concat(segments, length) : null;
      if (!bytes || bytes.toString('utf8').trim()) {
        const original = captureSource && bytes ? {
          sha256: createHash('sha256').update(bytes).update('\n').digest('hex'), byteLength: length + 1,
        } : {};
        entries.push({ row: bytes && parse(bytes), line, byteOffset: offset, ...original });
      }
      offset = position + newline + 1;
      segments = [];
      length = 0;
      i = newline + 1;
    }
    position += block.length;
  }
  return { entries, offset, line, pending: size > offset };
}

function readSnapshot(file, size, limit, captureSource) {
  if (size > limit) throw new ActivityError('source-too-large', 'JSON export exceeds the snapshot limit.');
  const bytes = read(file, 0, size);
  const row = parse(bytes);
  if (captureSource && (!row || bytes.at(-1) !== 10)) {
    return { entries: [], offset: 0, line: 0, pending: Boolean(size) };
  }
  if (!row) throw new ActivityError('invalid-export', 'JSON export is incomplete or invalid.');
  const original = captureSource ? { sha256: sha256(bytes), byteLength: size } : {};
  return { entries: [{ row, byteOffset: 0, ...original }], offset: size, line: 0, pending: false };
}

function applyEntries(entries, base, descriptor, format, options) {
  const index = base?.index ?? newIndex();
  if (options.capture && !index.history) index.history = capture(options.maxBufferedBytes);
  let malformedLines = base?.malformedLines ?? 0;
  let recognized = base?.recognized ?? 0;
  let unrecognizedLines = base?.unrecognizedLines ?? 0;
  let nonStreamBatch = false;
  if (entries.some(({ row }) => {
    const version = row?.schemaVersion ?? row?.schema_version;
    return version != null && version !== 1 && version !== '1';
  })) throw new ActivityError('unsupported-version', 'Unsupported transcript schema version.');
  const prepared = format.prepare?.(entries, descriptor.wireVersion, base?.formatState);
  if (format.prepare && !prepared) throw new ActivityError('unsupported-version', 'Unsupported or conflicting Kimi wire version.');
  entries = prepared?.entries ?? entries;
  const projectBound = descriptor.projectId != null;
  const sourcePath = descriptor.logicalFile ?? descriptor.path ?? 'session-host';
  const fileBasename = projectBound && descriptor.logicalFile == null;
  const file = options.capture ? sourcePath : clip(sourceFile(redact(sourcePath), fileBasename), 2048);
  for (const { row, ...position } of entries) {
    const partial = options.capture && row && streamOnly(row, descriptor.format);
    nonStreamBatch ||= !partial;
    if (!row) {
      malformedLines++;
      continue;
    }
    const key = row.uuid ?? row.messageId ?? row.payload?.message_id ?? row.eventId ??
      (descriptor.format === 'agy' ? row.step_index : null);
    const origin = options.capture ? {
      ...position, ...(fileBasename ? { fileBasename } : {}), ...(options.fileIdentity ? { fileIdentity: options.fileIdentity } : {}),
      ...(key != null ? { messageId: digest(key) } : {}),
    } : position;
    if (project(index, format.decode, row, { file, ...origin }, options, projectBound, Boolean(partial))) {
      if (!partial) recognized++;
    } else unrecognizedLines++;
  }
  if (!options.capture && !recognized && entries.some(item => item.row)) {
    throw new ActivityError('unsupported-format', 'Source does not contain records for the selected transcript format.');
  }
  return { index, malformedLines, unrecognizedLines, recognized, nonStreamBatch, facts: options.capture ? [] : materialize(index), formatState: prepared?.formatState };
}

function load(descriptor, format, options, cached, checkStamp) {
  const strict = descriptor.projectId != null;
  let file;
  let stage;
  try {
    file = strict ? options.openSource(descriptor.path, {
      projectId: descriptor.projectId, sessionId: descriptor.id, format: descriptor.format,
    }) : options.openSource(descriptor.path);
    const stamp = stampOf(file);
    checkStamp?.(stamp);
    if (sameRevision(cached?.stamp, stamp)) return cached;

    let base = !format.snapshot && cached && cached.stamp.identity === stamp.identity &&
      stamp.size > cached.stamp.size ? cached : null;
    let prefix;
    if (base && strict) {
      // The previous window probes cannot prove append-only behavior for an arbitrary reader.
      prefix = hashPrefix(file, base.stamp.size);
      if (prefix.copy().digest('hex') !== base.contentDigest) base = null;
    } else if (base && signature(file, base.offset) !== base.signature) {
      base = null;
    }
    const hash = strict && !format.snapshot ? (base ? prefix : createHash('sha256')) : null;
    const batch = format.snapshot ? readSnapshot(file, stamp.size, options.maxSnapshotBytes, options.capture) :
      jsonLines(file, stamp.size, base?.offset ?? 0, base?.line ?? 0, options.maxRecordBytes, hash, base?.stamp.size ?? 0, options.capture);
    const tail = format.snapshot || strict ? null : signature(file, batch.offset);
    if (!sameRevision(stamp, stampOf(file))) throw new ActivityError('source-changed', 'Source changed during read.');
    stage = { base, batch, stamp, signature: tail, contentDigest: hash?.digest('hex') };
  } catch (error) {
    if (error instanceof ActivityError) throw error;
    throw new ActivityError('source-unavailable', 'Transcript source is unavailable.');
  } finally {
    if (file) {
      try { file.close(); } catch { throw new ActivityError('source-unavailable', 'Transcript source could not be closed.'); }
    }
  }
  const { base, batch, stamp, signature: tail, contentDigest } = stage;
  // Reject an incompatible append before applying any of it to the live index.
  const state = applyEntries(batch.entries, base, descriptor, format,
    options.capture ? { ...options, fileIdentity: stamp.identity } : options);
  return { ...state, stamp, offset: batch.offset, line: batch.line, pending: batch.pending, signature: tail, contentDigest };
}

function status(state) {
  return { malformedLines: state.malformedLines, pending: state.pending, turnCount: state.index.count };
}

function countsFor(facts, state, format, range, unplacedKinds = new Set()) {
  const complete = state.recognized && !state.malformedLines && !state.pending && range.from <= state.index.count;
  const counts = Object.fromEntries(kinds.map(kind => [kind,
    complete && format.zero.includes(kind) && !unplacedKinds.has(kind) ? 0 : null]));
  const paths = new Set();
  let toolDurationMs = null;
  let turnDurationMs = null;
  let toolsWithDuration = 0;
  let turnsWithDuration = 0;
  for (const fact of facts) {
    counts[fact.kind] = (counts[fact.kind] ?? 0) + 1;
    if (fact.kind === 'files') paths.add(fact.pathKey);
    if (fact.kind === 'tools' && fact.durationMs !== null) {
      toolDurationMs = (toolDurationMs ?? 0) + fact.durationMs;
      toolsWithDuration++;
    }
    if (fact.kind === 'timing') {
      turnDurationMs = (turnDurationMs ?? 0) + fact.durationMs;
      turnsWithDuration++;
    }
  }
  if (paths.size) counts.files = paths.size;
  return { ...counts, toolDurationMs, toolsWithDuration, turnDurationMs, turnsWithDuration };
}

function inRange(fact, { from, to }) {
  const turn = (fact.callSource ?? fact.source).turn;
  return turn >= from && turn <= to;
}

function summary(facts, counts, max) {
  const lastTest = facts.findLast(fact => fact.kind === 'tests');
  const display = value => value ?? '未知';
  const test = lastTest ? '执行 ' + lastTest.label + ' exit ' + display(lastTest.exitCode) +
    ' ' + (lastTest.totals ? lastTest.totals.passed + '/' + lastTest.totals.total : '未识别') : null;
  return clip([test, '命令 ' + display(counts.commands), '文件改动 ' + display(counts.files),
    '报错 ' + display(counts.errors), '沙箱拒绝 ' + display(counts.denials), '审批请求 ' + display(counts.approvals),
    '工具调用 ' + display(counts.tools), '压缩 ' + display(counts.compactions)].filter(Boolean).join('；'), max);
}

function timelineOrder(a, b) {
  return a.source.turn - b.source.turn ||
    (a.source.at ?? Infinity) - (b.source.at ?? Infinity) ||
    a.source.byteOffset - b.source.byteOffset;
}

const cursorExpired = () => new ActivityError('cursor-expired', 'History changed or the cursor belongs to another query. Start a new page.');

function pageCursor(base, stamp, offset) {
  return String(offset) + '.' + digest([base, stamp, offset]);
}

function serializePage(facts, start, cap, metadata, makeCursor, maxBytes, shape = ({ pathKey, ...item }) => item) {
  const count = Math.max(0, Math.min(facts.length - start, cap));
  function response(length, blocked = false) {
    const next = start + length;
    const items = facts.slice(start, next).map(shape);
    const more = next < facts.length;
    return {
      kind: metadata.kind, items, ...metadata,
      truncated: (start > 0 && facts.length > 0) || more || items.some(item => item.truncated),
      nextOffset: more ? next : null,
      ...(makeCursor ? { nextCursor: more ? makeCursor(next) : null } : {}),
      ...(blocked ? { blockedByMaxBytes: true } : {}),
    };
  }
  const size = response => Buffer.byteLength(JSON.stringify(response), 'utf8');
  const full = response(count);
  if (maxBytes == null || size(full) <= maxBytes) return structuredClone(full);

  let best = response(0, count > 0);
  let low = 1;
  let high = count - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = response(middle);
    if (size(candidate) <= maxBytes) {
      best = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  if (size(best) > maxBytes) {
    throw new ActivityError('max-bytes-too-small', 'Byte limit cannot hold the history response metadata.');
  }
  return structuredClone(best);
}

const validProject = validId;

export function createActivity({
  openSource, cursors = new Map(), projectId: configuredProject, tailLines, tailChars, maxItems, summaryChars, maxRecordBytes, maxSnapshotBytes,
  storeRoot, sidecars = {}, retentionMs, now = Date.now, maxStoreBytes, maxBufferedBytes, authorizeRaw, auditRaw,
} = {}) {
  if (((storeRoot == null || openSource != null) && typeof openSource !== 'function') || !(cursors instanceof Map)) {
    throw new ActivityError('invalid-options', 'Provide a synchronous source reader and an optional cursor Map.');
  }
  if (configuredProject != null && !validProject(configuredProject)) {
    throw new ActivityError('invalid-options', 'Project id must be a non-empty string.');
  }
  if (!sidecars || typeof sidecars !== 'object' || Array.isArray(sidecars) ||
      Object.values(sidecars).some(adapter => typeof adapter !== 'function') ||
      typeof now !== 'function' ||
      (retentionMs != null && (!Number.isSafeInteger(retentionMs) || retentionMs < 0))) {
    throw new ActivityError('invalid-options', 'Invalid history sidecar, clock or retention configuration.');
  }
  const store = storeRoot == null ? null : openStore(storeRoot, configuredProject,
    setting(maxStoreBytes, 64 * 1024 * 1024, 256 * 1024 * 1024));
  const collection = new Map();
  const options = {
    openSource,
    tailLines: setting(tailLines, 20, 200),
    tailChars: setting(tailChars, 4000, 16000),
    maxItems: setting(maxItems, 100, 500),
    summaryChars: setting(summaryChars, 200, 200),
    maxRecordBytes: setting(maxRecordBytes, 1024 * 1024, 16 * 1024 * 1024),
    maxSnapshotBytes: setting(maxSnapshotBytes, 16 * 1024 * 1024, 64 * 1024 * 1024),
    maxBufferedBytes: setting(maxBufferedBytes, 16 * 1024 * 1024, 64 * 1024 * 1024),
  };
  function projectFor(session, callerProject, required = false) {
    if (!required && callerProject == null && configuredProject == null && session?.projectId == null) return null;
    const projectId = callerProject ?? configuredProject;
    if (!validProject(projectId) || !validProject(session?.projectId)) {
      throw new ActivityError('project-required', 'History requires both a caller project and a session project.');
    }
    if (projectId !== session.projectId || (configuredProject != null && projectId !== configuredProject)) {
      throw new ActivityError('project-mismatch', 'History session is bound to another project.');
    }
    return projectId;
  }
  function descriptorFor(session, requirePath) {
    if (typeof session?.id !== 'string' || !session.id || (requirePath && !validId(session.path))) {
      throw new ActivityError('invalid-session', 'Provide a session id, transcript format and source path.');
    }
    if (typeof session.format !== 'string' || !Object.hasOwn(formats, session.format)) {
      throw new ActivityError('unsupported-format', 'Unsupported transcript format.');
    }
    if (session.schemaVersion != null && session.schemaVersion !== 1 && session.schemaVersion !== '1') {
      throw new ActivityError('unsupported-version', 'Unsupported transcript schema version.');
    }
    if (session.logicalFile != null && (typeof session.logicalFile !== 'string' || !session.logicalFile)) {
      throw new ActivityError('invalid-session', 'Provide a non-empty logical source name.');
    }
    const timeBasis = session.timeBasis ?? 'epoch';
    if (!['epoch', 'relative'].includes(timeBasis)) {
      throw new ActivityError('invalid-session', 'Time basis must be epoch or relative.');
    }
    const format = formats[session.format];
    if (format.prepare && session.wireVersion != null && typeof session.wireVersion !== 'string') {
      throw new ActivityError('unsupported-version', 'Unsupported Kimi wire version.');
    }
    return { format, timeBasis };
  }
  function refresh(session, projectId, filters, cursor) {
    const { format, timeBasis } = descriptorFor(session, true);
    const key = digest([viewVersion, projectId, session.id, session.format, session.path, session.logicalFile, format.prepare ? session.wireVersion : null,
      timeBasis, options.tailLines, options.tailChars, options.maxRecordBytes, options.maxSnapshotBytes]);
    const pageKey = filters && digest([key, filters]);
    let state;
    try {
      state = load({ ...session, projectId }, format, options, cursors.get(key), stamp => {
        if (cursor && cursor.token !== pageCursor(pageKey, stamp, cursor.offset)) throw cursorExpired();
      });
    } catch (error) {
      if (cursor && ['source-unavailable', 'source-changed'].includes(error.code)) throw cursorExpired();
      throw error;
    }
    cursors.set(key, state);
    return { state, format, timeBasis, makeCursor: offset => pageCursor(pageKey, state.stamp, offset) };
  }
  function sessionFor(session, callerProject, requirePath = false) {
    projectFor(session, callerProject, true);
    const { format, timeBasis } = descriptorFor(session, requirePath);
    const mode = session.mode ?? (session.format === 'oar' ? 'worker' : 'tui');
    if (mode !== (session.format === 'oar' ? 'worker' : 'tui') ||
        (session.provider != null && (typeof session.provider !== 'string' ||
          !Object.hasOwn(formats, session.provider) || session.provider === 'oar' || mode !== 'worker'))) {
      throw new ActivityError('invalid-session', 'History source does not match the selected role and provider.');
    }
    const binding = digest([session.format, mode, session.provider ?? null, timeBasis, session.wireVersion ?? null]);
    return { format, timeBasis, binding, mode };
  }
  function stored(session, binding) {
    const state = store.read(session);
    if (state.binding && state.binding !== binding) {
      throw new ActivityError('invalid-session', 'History session has a different source binding.');
    }
    return state;
  }
  function clock() {
    const date = now();
    if (!Number.isSafeInteger(date)) throw new ActivityError('invalid-options', 'History clock requires integer epoch milliseconds.');
    return date;
  }
  function rawAccess(session, raw, role, subject, operation) {
    if (typeof raw !== 'boolean') throw new ActivityError('invalid-options', 'Use a boolean raw flag.');
    if (!raw) return null;
    const forbidden = () => new ActivityError('raw-forbidden', 'Raw history requires explicit authorization for a senior caller.');
    const auditUnavailable = () => new ActivityError('raw-audit-unavailable', 'Raw history audit could not be recorded.');
    if (!rawRoles.has(role) || !validId(subject) || typeof authorizeRaw !== 'function') throw forbidden();
    const { projectId, id: sessionId } = session;
    try {
      const allowed = authorizeRaw({ role, subject, projectId, sessionId, operation });
      if (types.isPromise(allowed)) allowed.catch(() => {});
      if (allowed !== true) throw forbidden();
    } catch {
      throw forbidden();
    }
    if (typeof auditRaw !== 'function') throw auditUnavailable();
    const projectKey = projectKeyOf(projectId);
    const sessionKey = sessionKeyOf(projectKey, sessionId);
    return (result, scope) => {
      try {
        const recorded = auditRaw({
          actor: { role, subject: digest(subject) },
          at: clock(), projectKey, sessionKey, operation, scope,
          bytes: jsonBytes(result), truncated: result.truncated,
        });
        if (types.isPromise(recorded)) recorded.catch(() => {});
        if (recorded !== undefined && recorded !== true) throw auditUnavailable();
      } catch {
        throw auditUnavailable();
      }
    };
  }
  function collect(session, descriptor, previous, events) {
    const fromFile = events === undefined;
    const key = digest([session.projectId, session.id, descriptor.binding, fromFile ? session.path : null, session.logicalFile]);
    const base = collection.get(key);
    const config = { ...options, capture: true };
    try {
      let loaded;
      if (fromFile) {
        if (typeof options.openSource !== 'function') throw new ActivityError('invalid-options', 'Provide a transcript reader.');
        loaded = load(session, descriptor.format, config, base);
      } else {
        const entries = events.map((row, i) => {
          if (!row || typeof row !== 'object' || Array.isArray(row)) {
            throw new ActivityError('invalid-source', 'OAR events must be structured objects.');
          }
          let json;
          try { json = JSON.stringify(row); } catch { throw new ActivityError('invalid-source', 'OAR event cannot be serialized.'); }
          if (!json) throw new ActivityError('invalid-source', 'OAR event cannot be serialized.');
          const byteLength = Buffer.byteLength(json);
          if (byteLength > options.maxRecordBytes) throw new ActivityError('source-too-large', 'OAR event exceeds the record limit.');
          const parsed = parse(Buffer.from(json));
          if (!parsed) throw new ActivityError('invalid-source', 'OAR events must serialize to objects.');
          return { row: parsed, sha256: sha256(json), byteLength, byteOffset: 0,
            ...(parsed.seq == null ? { pointer: '/events/' + i } : {}) };
        });
        let start = base;
        if (!start && previous) {
          const index = newIndex();
          index.count = previous.turnCount;
          index.history = capture(options.maxBufferedBytes);
          for (const turn of previous.turns) {
            index.history.turns.set(turn.turn, { ...turn });
            index.history.turnIdentity.set(turn.identity, turn.turn);
            if (turn.key !== null) {
              index.turns.set(turn.key, turn.turn);
            }
            if (turn.start.at !== null) index.beginnings.set(turn.turn, turn.start);
            if (turn.end) index.ended.add(turn.turn);
          }
          start = { index, recognized: previous.recognized, unrecognizedLines: previous.unrecognizedLines };
        }
        loaded = applyEntries(entries, start, session, descriptor.format, config);
      }
      collection.set(key, loaded);
      return { loaded, key };
    } catch (error) {
      if (fromFile || error.code === 'stream-full') collection.delete(key);
      throw error;
    }
  }
  function transient(session, descriptor) {
    const { loaded } = collect(session, descriptor);
    return {
      ...loaded, records: [...loaded.index.history.records.values()].map((row, i) => ({ ...row, loomSeq: i + 1 })),
      turns: [...loaded.index.history.turns.values()], turnCount: loaded.index.count,
      stamp: loaded.stamp, lastLoomSeq: loaded.index.history.records.size,
    };
  }
  function view(session, callerProject, descriptor = sessionFor(session, callerProject, !store)) {
    const data = store ? stored(session, descriptor.binding) : transient(session, descriptor);
    return { ...descriptor, data, state: {
      index: { count: data.turnCount }, malformedLines: data.malformedLines,
      pending: Boolean(data.pending), recognized: data.recognized && !data.pruned && !data.unrecognizedLines,
    } };
  }
  const api = {
    ingest(session, { projectId: callerProject, events } = {}) {
      if (!store) throw new ActivityError('store-required', 'History ingest requires an injected store.');
      const descriptor = sessionFor(session, callerProject, events === undefined);
      if (events !== undefined && (descriptor.mode !== 'worker' || !Array.isArray(events) || session.path != null)) {
        throw new ActivityError('invalid-source', 'Pass an OAR event batch or a transcript path.');
      }
      const previous = stored(session, descriptor.binding);
      const { loaded, key } = collect(session, descriptor, previous, events);
      const adapter = session.provider && Object.hasOwn(sidecars, session.provider) ? sidecars[session.provider] : null;
      try {
        const { added, changed, ...data } = integrate(previous, loaded.index.history, session, adapter, clock);
        const cursor = events === undefined && !(descriptor.format.snapshot && loaded.pending) ?
          { byteOffset: loaded.offset, line: loaded.line } : previous.cursor;
        const checkpoint = events === undefined && loaded.nonStreamBatch;
        const sourceStamp = checkpoint && !loaded.pending ? loaded.stamp : previous.sourceStamp;
        const recovered = previous.recoveredTail === true;
        if (changed || recovered || checkpoint && (cursor.byteOffset !== previous.cursor.byteOffset || cursor.line !== previous.cursor.line ||
            (!loaded.pending && previous.pending) || loaded.malformedLines !== previous.malformedLines ||
            loaded.unrecognizedLines !== previous.unrecognizedLines ||
            (sourceStamp && !sameRevision(sourceStamp, previous.sourceStamp ?? {})))) {
          store.commit(session, previous, { ...data, binding: descriptor.binding, cursor, sourceStamp,
            recognized: loaded.recognized, malformedLines: loaded.malformedLines,
            unrecognizedLines: loaded.unrecognizedLines, pending: Boolean(loaded.pending) });
        }
        return { added, lastLoomSeq: data.lastLoomSeq, cursor, pending: Boolean(loaded.pending), recovered };
      } catch (error) {
        if (events === undefined) collection.delete(key);
        throw error;
      }
    },
    prune(session, { projectId: callerProject, dryRun = true, retentionMs: retention = retentionMs ?? defaultRetentionMs } = {}) {
      if (!store) throw new ActivityError('store-required', 'History retention requires an injected store.');
      const { binding } = sessionFor(session, callerProject);
      const previous = stored(session, binding);
      if (typeof dryRun !== 'boolean' || !Number.isSafeInteger(retention) || retention < 0) {
        throw new ActivityError('invalid-options', 'Provide a non-negative retention period and an optional dry-run flag.');
      }
      const cutoff = clock() - retention;
      const records = previous.records.filter(row => row.storedAt > cutoff);
      const removed = previous.records.length - records.length;
      if (!dryRun && removed) {
        const retainedTurns = new Set(records.map(row => row.source.turn));
        const turns = previous.turns.map(turn => retainedTurns.has(turn.turn) ? turn :
          { turn: turn.turn, key: turn.key, identity: turn.identity, expired: true, start: { at: null }, end: null, durationMs: null });
        store.commit(session, previous, { records, turns, pruned: previous.pruned + removed });
      } else if (!dryRun && previous.revision) {
        store.sweep(session, previous.revision);
      }
      return { dryRun, removed, lastLoomSeq: previous.lastLoomSeq };
    },
    deleteProject(projectId) {
      if (!store) throw new ActivityError('store-required', 'History project deletion requires an injected store.');
      const result = store.deleteProject(projectId);
      collection.clear();
      return result;
    },
    overview(session, { projectId: callerProject, maxBytes, turnOffset, raw = false, role, subject } = {}) {
      const descriptor = sessionFor(session, callerProject, !store);
      const audit = rawAccess(session, raw, role, subject, 'overview');
      const { data, state, format, mode } = view(session, callerProject, descriptor);
      const counts = facts => countsFor(facts, state, format, rangeOf());
      const result = overviewView(session, data, counts, mode, setting(maxBytes, 2048, Number.MAX_SAFE_INTEGER), turnOffset, raw);
      audit?.(result, { turnOffset: turnOffset ?? 0, turns: result.turns.length, nextTurnOffset: result.nextTurnOffset });
      return result;
    },
    detail(session, loomSeq, { projectId: callerProject, role, subject, raw = false, ...opts } = {}) {
      const descriptor = sessionFor(session, callerProject, !store);
      const audit = rawAccess(session, raw, role, subject, 'detail');
      const result = detailView(view(session, callerProject, descriptor).data, loomSeq, { ...opts, raw });
      audit?.(result, { loomSeq, field: result.field ?? 'content', lineOffset: result.lineOffset,
        lineLimit: opts.lineLimit ?? null, tailLines: opts.tailLines ?? null, columnOffset: opts.columnOffset ?? 0,
        nextLineOffset: result.nextLineOffset, nextColumnOffset: result.nextColumnOffset });
      return result;
    },
    timeline(session, opts = {}) {
      return api.query(session, { ...opts, kind: 'timeline', compact: true });
    },
    summarize(session, turnRange, { projectId: callerProject } = {}) {
      const range = rangeOf(turnRange);
      const result = store ? view(session, callerProject) : refresh(session, projectFor(session, callerProject));
      const { state, format } = result;
      const facts = (store ? viewFacts(result.data) : state.facts).filter(fact => inRange(fact, range));
      const counts = countsFor(facts, state, format, range);
      return { line: summary(facts, counts, options.summaryChars), counts, ...status(state) };
    },
    query(session, {
      kind, range: requestedRange, turn, since, until, projectId: callerProject, cursor: token, maxBytes, limit, offset = 0,
      grep, tail, caseSensitive = false, compact = false, raw = false, role, subject,
    } = {}) {
      const layered = Boolean(store) || compact || grep != null || tail != null || caseSensitive || raw === true;
      if (layered) kind ??= 'timeline';
      const timeline = kind === 'timeline';
      const projectId = projectFor(session, callerProject,
        layered || timeline || turn != null || since != null || until != null || token != null || maxBytes != null);
      const extended = projectId !== null;
      if (turn != null && (requestedRange != null ||
          (typeof turn !== 'number' && (typeof turn !== 'object' || Array.isArray(turn))))) {
        throw new ActivityError('invalid-range', 'Provide either a turn number, a turn interval or a range.');
      }
      const range = rangeOf(typeof turn === 'number' ? { from: turn, to: turn } : turn ?? requestedRange);
      if (!timeline && kind !== 'incidents' && !kinds.includes(kind) &&
          !(layered && ['messages', 'subagents'].includes(kind))) throw new ActivityError('invalid-kind', 'Unknown evidence category.');
      if (!Number.isSafeInteger(offset) || offset < 0 || (limit != null && (!Number.isSafeInteger(limit) || limit < 1)) ||
          (token != null && offset !== 0)) {
        throw new ActivityError('invalid-slice', 'Use a non-negative offset or a cursor, and a positive limit.');
      }
      if (maxBytes != null) setting(maxBytes, undefined, Number.MAX_SAFE_INTEGER);
      if (typeof raw !== 'boolean' || typeof caseSensitive !== 'boolean' || (grep != null && !validId(grep)) ||
          (tail != null && (!Number.isSafeInteger(tail) || tail < 1))) {
        throw new ActivityError('invalid-options', 'Use boolean view flags, a non-empty keyword or a positive tail size.');
      }
      const after = timeBound(since);
      const before = timeBound(until);
      if (after !== null && before !== null && after > before) {
        throw new ActivityError('invalid-time-range', 'Since must be earlier than or equal to until.');
      }
      let cursor;
      if (token != null) {
        const match = typeof token === 'string' && /^(0|[1-9][0-9]{0,15})\.[a-f0-9]{64}$/.exec(token);
        if (!match || !Number.isSafeInteger(Number(match[1]))) throw cursorExpired();
        cursor = { token, offset: Number(match[1]) };
      }
      if (layered) {
        const descriptor = sessionFor(session, callerProject, !store);
        const audit = rawAccess(session, raw, role, subject, timeline ? 'timeline' : 'query');
        let result;
        try { result = view(session, callerProject, descriptor); } catch (error) {
          if (cursor && ['source-unavailable', 'source-changed'].includes(error.code)) throw cursorExpired();
          throw error;
        }
        const { state, format, timeBasis, data, binding } = result;
        const pageKey = digest([viewVersion, session.projectId, session.id, binding, kind, range, after, before,
          grep, caseSensitive, tail, raw, store ? null : [session.path, session.logicalFile, options.maxRecordBytes, options.maxSnapshotBytes]]);
        const makeCursor = offset => pageCursor(pageKey, data.stamp, offset);
        if (cursor && cursor.token !== makeCursor(cursor.offset)) throw cursorExpired();
        const timed = after !== null || before !== null;
        const matchesTime = at => !timed || timeBasis === 'epoch' && at !== null &&
          at >= (after ?? -Infinity) && at <= (before ?? Infinity);
        const rangeFacts = viewFacts(data).filter(fact => inRange(fact, range));
        const unplaced = new Set(timed ? rangeFacts.filter(fact => fact.source.at === null || timeBasis === 'relative')
          .map(fact => fact.kind) : []);
        const metadata = { kind, counts: countsFor(rangeFacts.filter(fact => matchesTime(fact.source.at)), state, format, range, unplaced),
          ...status(state), timeBasis, missingTime: 0, relativeTime: 0, lastLoomSeq: data.lastLoomSeq };
        const normalize = caseSensitive ? value => value : value => value.toLowerCase();
        const keyword = grep == null ? null : normalize(grep);
        let items = [];
        const timingByRecord = new Map();
        if (kind === 'timing') {
          const lastPerTurn = new Map(data.records.map(row => [row.source.turn, row.loomSeq]));
          for (const fact of timing(data)) timingByRecord.set(lastPerTurn.get(fact.source.turn), fact);
        }
        for (const row of data.records) {
          const timedFact = timingByRecord.get(row.loomSeq);
          const matches = timeline || kind === 'messages' || kind === 'subagents' ?
            (timeline || row.kind === kind ? [null] : []) :
            timedFact ? [timedFact] : row.facts.filter(fact => kind === 'incidents' ? signalKinds.has(fact.kind) : fact.kind === kind);
          for (const fact of matches) {
            if (!inRange(fact ?? row, range)) continue;
            const at = (fact ?? row).source.at;
            if (at === null) metadata.missingTime++;
            else if (timeBasis === 'relative') metadata.relativeTime++;
            if (!matchesTime(at)) continue;
            if (keyword !== null) {
              const fields = [row.content, row.role, row.kind,
                ...row.facts.flatMap(({ tool, command, path, type, label }) => [tool, command, path, type, label])];
              if (!normalize(historySourceName(row.source, raw)).includes(keyword) &&
                  !fields.some(value => typeof value === 'string' && normalize(historyText(value, raw)).includes(keyword))) continue;
            }
            items.push([row, fact]);
          }
        }
        if (tail != null) items = items.slice(-tail);
        const start = cursor?.offset ?? offset;
        const count = Math.min(limit ?? 20, options.maxItems);
        const page = serializePage(items, start, count,
          metadata, makeCursor, maxBytes ?? 4096, ([row, fact]) => compactItem(row, fact, raw));
        audit?.(page, { kind, range, since: after, until: before, hasGrep: keyword !== null, caseSensitive,
          tail: tail ?? null, offset: start, limit: count, nextOffset: page.nextOffset,
          firstLoomSeq: page.items[0]?.loomSeq ?? null, lastLoomSeq: page.items.at(-1)?.loomSeq ?? null });
        return page;
      }
      const { state, format, timeBasis, makeCursor } = refresh(session, projectId,
        [kind, range.from, range.to, after, before], cursor);
      const rangeFacts = state.facts.filter(fact => inRange(fact, range));
      const matchesKind = fact => timeline || (kind === 'incidents' ? signalKinds.has(fact.kind) : fact.kind === kind);
      const timed = after !== null || before !== null;
      const unplacedKinds = new Set();
      let missingTime = 0;
      let relativeTime = 0;
      const filtered = rangeFacts.filter(fact => {
        const { at } = fact.source;
        if (at === null || timeBasis === 'relative') {
          if (matchesKind(fact)) {
            if (at === null) missingTime++;
            else relativeTime++;
          }
          if (timed) unplacedKinds.add(fact.kind);
          return !timed;
        }
        return !timed || at >= (after ?? -Infinity) && at <= (before ?? Infinity);
      });
      const facts = filtered.filter(matchesKind);
      if (timeline) facts.sort(timelineOrder);
      const metadata = {
        kind, counts: countsFor(filtered, state, format, range, unplacedKinds), ...status(state),
        ...(extended ? { timeBasis, missingTime, relativeTime } : {}),
      };
      return serializePage(facts, cursor?.offset ?? offset, Math.min(limit ?? options.maxItems, options.maxItems),
        metadata, extended ? makeCursor : null, maxBytes);
    },
  };
  return api;
}
