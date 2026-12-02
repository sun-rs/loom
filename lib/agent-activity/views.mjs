import { clip, historyText, sourceFile } from './privacy.mjs';
import { ActivityError, jsonBytes } from './store.mjs';

const tooSmall = () => new ActivityError('max-bytes-too-small', 'Byte limit cannot hold the history response metadata.');
const linesOf = value => value ? value.replace(/\n$/, '').split('\n') : [];
const overviewKinds = ['commands', 'files', 'tests', 'errors', 'denials', 'approvals', 'compactions'];

function fit(max, size, make) {
  const full = make(size);
  if (jsonBytes(full) <= max) return full;
  let low = 0;
  let high = size - 1;
  let best = make(0);
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const candidate = make(length);
    if (jsonBytes(candidate) <= max) {
      best = candidate;
      low = length + 1;
    } else high = length - 1;
  }
  if (jsonBytes(best) > max) throw tooSmall();
  return best;
}

export function timing(data) {
  return data.turns.flatMap(turn => turn.durationMs === null || !turn.end ? [] : [{
    kind: 'timing', source: turn.end, start: turn.start, durationMs: turn.durationMs,
  }]);
}

export function viewFacts(data) {
  return [...data.records.flatMap(row => row.facts), ...timing(data)];
}

function testSummary(fact) {
  return fact ? {
    label: fact.label, exitCode: fact.exitCode,
    totals: fact.totals ?? 'unrecognized',
  } : null;
}

export function historySourceName(source, raw) {
  return clip(sourceFile(historyText(source.file, raw), source.fileBasename), 256);
}

function showSource(source, raw) {
  const { fileBasename, ...location } = source;
  location.file = historySourceName(source, raw);
  if (location.pointer != null) location.pointer = clip(historyText(location.pointer, raw), 256);
  if (typeof location.streamId === 'string') location.streamId = clip(historyText(location.streamId, raw), 256);
  return location;
}

export function overviewView(session, data, count, mode, maxBytes, turnOffset = 0, raw = false) {
  if (!Number.isSafeInteger(turnOffset) || turnOffset < 0 || typeof raw !== 'boolean') {
    throw new ActivityError('invalid-options', 'Use a non-negative turn directory offset and a boolean raw flag.');
  }
  const totals = count(viewFacts(data));
  const byTurn = new Map(data.turns.map(turn => [turn.turn, { ...turn, facts: [], firstLoomSeq: null, lastLoomSeq: null }]));
  for (const row of data.records) {
    const number = row.source.turn;
    if (!byTurn.has(number)) byTurn.set(number, { turn: number, durationMs: null, facts: [], firstLoomSeq: null, lastLoomSeq: null });
    const item = byTurn.get(number);
    item.firstLoomSeq ??= row.loomSeq;
    item.lastLoomSeq = row.loomSeq;
    for (const fact of row.facts) {
      const turn = (fact.callSource ?? fact.source).turn;
      if (!byTurn.has(turn)) byTurn.set(turn, { turn, durationMs: null, facts: [], firstLoomSeq: null, lastLoomSeq: null });
      byTurn.get(turn).facts.push(fact);
    }
  }
  const ordered = [...byTurn.values()].sort((a, b) => a.turn - b.turn);
  const metadata = {
    session: { id: clip(historyText(session.id, raw), 100), format: session.format, mode, ...(session.provider ? { provider: session.provider } : {}) },
    turnCount: data.turnCount, recordCount: data.records.length, lastLoomSeq: data.lastLoomSeq,
    counts: Object.fromEntries(overviewKinds.map(kind => [kind, totals[kind]])),
    malformedLines: data.malformedLines, unrecognizedLines: data.unrecognizedLines, pending: Boolean(data.pending),
  };
  const make = length => {
    const end = turnOffset + length;
    const turns = ordered.slice(turnOffset, end).map(row => {
      const counts = count(row.facts);
      return { turn: row.turn, durationMs: row.durationMs, commands: counts.commands, files: counts.files,
        errors: counts.errors, test: testSummary(row.facts.findLast(fact => fact.kind === 'tests')),
        firstLoomSeq: row.firstLoomSeq, lastLoomSeq: row.lastLoomSeq };
    });
    return { ...metadata, turns, truncated: turnOffset > 0 || end < ordered.length,
      nextTurnOffset: end < ordered.length ? end : null };
  };
  return fit(maxBytes, Math.max(0, ordered.length - turnOffset), make);
}

export function compactItem(row, fact, raw) {
  const evidence = fact ?? row.facts.find(entry => entry.kind === 'commands') ?? row.facts[0];
  const summary = evidence?.command ?? evidence?.path ?? evidence?.message ?? evidence?.type ??
    evidence?.tool ?? row.role ?? row.kind;
  const content = historyText(row.content, raw) ?? '';
  const { file, byteOffset, line, pointer, streamId, seq, at } = showSource(fact?.source ?? row.source, raw);
  const preview = fit(354, Math.min(200, [...content.slice(0, 400)].length), length => {
    if (!length) return '';
    if (length === 1) return content.length === 1 ? content : '…';
    return clip(content, length);
  });
  return {
    loomSeq: row.loomSeq, kind: fact?.kind ?? row.kind, turn: (fact?.callSource ?? fact?.source ?? row.source).turn,
    source: { file: clip(file, 100), byteOffset, line, pointer: clip(pointer ?? null, 80) ?? undefined, streamId, seq, at },
    summary: clip(historyText(summary, raw), 100), preview,
    outputStats: { lines: content ? (content.match(/\n/g)?.length ?? 0) + Number(!content.endsWith('\n')) : 0, bytes: Buffer.byteLength(content) },
    ...(evidence?.exitCode !== undefined ? { exitCode: evidence.exitCode } : {}),
    ...(fact?.kind === 'timing' ? { durationMs: fact.durationMs } : {}),
    ...(fact?.kind === 'tests' ? { test: testSummary(fact) } : {}),
    ...(row.contentOmitted ? { contentOmitted: true } : {}),
    ...(row.contentOmitted || preview !== content ? { truncated: true } : {}),
  };
}

function maskParameters(value) {
  if (Array.isArray(value)) return value.map(maskParameters);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [historyText(key), maskParameters(item)]));
  }
  return historyText(value);
}

export function detailView(data, loomSeq, {
  lineOffset = 0, lineLimit, tailLines, columnOffset = 0, maxBytes = 4096, raw = false, field = 'content',
} = {}) {
  const invalid = (value, min) => !Number.isSafeInteger(value) || value < min;
  if (invalid(loomSeq, 1) || invalid(lineOffset, 0) || invalid(columnOffset, 0) || invalid(maxBytes, 1) ||
      !['content', 'command', 'parameters'].includes(field) || typeof raw !== 'boolean' ||
      (lineLimit != null && invalid(lineLimit, 1)) ||
      (tailLines != null && (invalid(tailLines, 1) || lineOffset !== 0 || columnOffset !== 0 || lineLimit != null))) {
    throw new ActivityError('invalid-options', 'Use a valid sequence, detail field, line window or tail, and byte limit.');
  }
  const row = data.records.find(record => record.loomSeq === loomSeq);
  if (!row) throw new ActivityError('record-unavailable', 'History record is unavailable.');
  const command = row.facts.find(fact => fact.kind === 'commands');
  const tool = row.facts.find(fact => fact.kind === 'tools');
  let content = row.content ?? row.facts[0]?.command ?? row.facts[0]?.path ?? '';
  let source = row.source;
  if (field === 'command') {
    content = command?.command ?? '';
    source = command?.source ?? row.source;
  } else if (field === 'parameters') {
    const parameters = raw ? row.parameters : maskParameters(row.parameters);
    content = typeof parameters === 'string' ? parameters : JSON.stringify(parameters) ?? '';
    source = row.parametersSource ?? tool?.source ?? row.source;
  }
  if (field !== 'parameters') content = historyText(content, raw);
  const lines = linesOf(content);
  const totalLines = lines.length;
  const start = tailLines == null ? Math.min(lineOffset, totalLines) : Math.max(0, totalLines - tailLines);
  const firstLine = [...(lines[start] ?? '')];
  if (columnOffset > firstLine.length) throw new ActivityError('invalid-options', 'Column exceeds the selected line.');
  const size = Math.min(totalLines - start, tailLines ?? lineLimit ?? totalLines);
  const contentOmitted = field === 'content' && row.contentOmitted;
  const header = {
    loomSeq, kind: row.kind, ...(field !== 'content' ? { field } : {}), ...(row.role ? { role: row.role } : {}),
    ...(tool ? { tool: clip(historyText(tool.tool, raw), 120), durationMs: tool.durationMs } : {}),
    ...(command ? { command: clip(historyText(command.command, raw), 120), exitCode: command.exitCode } : {}),
    source: showSource(source, raw),
    ...(field === 'content' && row.contentSource ? { contentSource: showSource(row.contentSource, raw) } : {}),
    ...(row.agentPath ? { agentPath: row.agentPath.map(part => clip(historyText(part, raw), 100)) } : {}),
    totalLines, totalBytes: Buffer.byteLength(content), lineOffset: start,
    ...(contentOmitted ? { contentOmitted: true } : {}),
  };
  const make = length => {
    const end = start + length;
    const rows = lines.slice(start, end);
    if (length && columnOffset) rows[0] = firstLine.slice(columnOffset).join('');
    const body = rows.join('\n') + (length && end === totalLines && content.endsWith('\n') ? '\n' : '');
    return { ...header, content: body, truncated: Boolean(start || columnOffset || end < totalLines || contentOmitted),
      nextLineOffset: end < totalLines ? end : null, nextColumnOffset: null };
  };
  const page = fit(maxBytes, size, make);
  if (page.nextLineOffset !== start || !size) return page;
  const partial = fit(maxBytes, firstLine.length - columnOffset, length => ({
    ...page, content: firstLine.slice(columnOffset, columnOffset + length).join(''),
    nextColumnOffset: columnOffset + length,
  }));
  if (partial.nextColumnOffset === columnOffset) throw tooSmall();
  return partial;
}
