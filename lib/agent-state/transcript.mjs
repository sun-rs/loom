import { constants, fstatSync, openSync, readSync, closeSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const tokens = ['input_tokens', 'cached_input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_output_tokens'];
const nativeFile = {
  codex: /\/rollout-[^/]+\.jsonl$/,
  claude: /\/projects\/[^/]+\/[0-9a-f-]{36}\.jsonl$/i,
  agy: /\/brain\/[A-Za-z0-9-]+\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/,
  kimi: /\/agents\/main\/wire\.jsonl$/,
  pi: /\/[^/]+_[0-9a-f-]{36}\.jsonl$/i,
  opencode: /\.json$/,
};
const maximumRead = 16 * 1024 * 1024;

const agyRequestOpen = '<USER_REQUEST>';
const agyRequestClose = '</USER_REQUEST>';

export function agyRequestTexts(content) {
  const frame = content.trim();
  if (!frame.startsWith(agyRequestOpen) || !frame.endsWith(agyRequestClose)) return [content];
  // Keep the raw form as a candidate. Only the boundaries of a whole native
  // envelope can be framing; tags inside the input are ordinary text.
  const body = frame.slice(agyRequestOpen.length, -agyRequestClose.length);
  const framedBody = body.replace(/^\r?\n|\r?\n$/g, '');
  return body === framedBody ? [content, body] : [content, body, framedBody];
}

export function agyInputTexts(content) {
  return agyRequestTexts(content).flatMap(body => {
    const attributed = /^<hc from="[^"\r\n]*">([\s\S]*)<\/hc>$/.exec(body.trimEnd());
    return attributed ? [body, attributed[1]] : [body];
  });
}

export function nativeTranscript(provider, path) {
  return typeof path === 'string' && isAbsolute(path) && Object.hasOwn(nativeFile, provider) &&
    nativeFile[provider].test(path) && realpathSync(path) === path;
}

const text = (content, type) => Array.isArray(content) ?
  content.filter(part => [type, 'text'].includes(part?.type)).map(part => part.text ?? '').join('') : '';
const usage = value => Object.fromEntries(tokens.filter(key => Number.isSafeInteger(value?.[key]) && value[key] >= 0)
  .map(key => [key, value[key]]));
const mark = (type, at, other = {}) => ({ type, at, ...other });

function codex(row, at) {
  const p = row.payload ?? {};
  const id = typeof p.turn_id === 'string' ? p.turn_id : null;
  if (row.type === 'token_usage_record') return [mark('usage', at, { id, key: p.response_id, tokens: usage(p.usage), modern: true })];
  if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant' && p.phase === 'final_answer') {
    return [mark('reply', at, { id, text: text(p.content, 'output_text') })];
  }
  if (row.type === 'response_item' && p.type === 'message' && p.role === 'user') {
    const prompt = text(p.content, 'input_text');
    return !prompt || /^\s*<(environment_context|user_instructions|permissions instructions)>/.test(prompt) ? [] :
      [mark('prompt', at, { id, text: prompt })];
  }
  if (row.type !== 'event_msg') return [];
  if (['task_started', 'turn_started'].includes(p.type)) return [mark('start', at, { id })];
  if (['task_complete', 'turn_complete'].includes(p.type)) return [mark('end', at, { id, text: p.last_agent_message })];
  if (p.type === 'turn_aborted') return [mark('abort', at, { id })];
  if (p.type === 'token_count') return [mark('usage', at, { id, key: p.info?.total_token_usage?.total_tokens, tokens: usage(p.info?.last_token_usage) })];
  if (p.type === 'user_message' && !/^\s*<(environment_context|user_instructions)>/.test(p.message ?? '')) {
    return [mark('prompt', at, { id, text: p.message })];
  }
  if (p.type === 'context_compacted') return [mark('scenario', at, { name: 'compaction' })];
  return [];
}

function claude(row, at) {
  if (row.isSidechain) return [];
  const message = row.message ?? {};
  if (row.type === 'user' && row.subtype === 'compact_boundary' || row.type === 'system' && row.subtype === 'compact_boundary') {
    return [mark('scenario', at, { name: 'compaction' })];
  }
  if (row.type === 'user' && !row.isMeta && !row.isCompactSummary && !row.toolUseResult &&
      !message.content?.some?.(part => part?.type === 'tool_result')) {
    const prompt = typeof message.content === 'string' ? message.content : text(message.content, 'input_text');
    return prompt ? [mark('start', at, { id: row.uuid, text: prompt })] : [];
  }
  if (row.type !== 'assistant') return [];
  const result = [];
  for (const part of Array.isArray(message.content) ? message.content : []) {
    if (part?.type !== 'tool_use') continue;
    if (part.name === 'Bash' && part.input?.run_in_background === true) result.push(mark('scenario', at, { name: 'claude-background-bash' }));
    if (['Agent', 'Task'].includes(part.name)) result.push(mark('scenario', at, { name: 'subagent' }));
  }
  if (message.usage) result.push(mark('usage', at, { key: message.id ?? row.uuid, tokens: usage(message.usage) }));
  if (message.stop_reason === 'end_turn') result.push(mark('end', at, { text: text(message.content, 'output_text') }));
  return result;
}

function agy(row, at) {
  if (row.agent_id || row.agentId) return [];
  if (['USER_EXPLICIT', 'USER'].includes(row.source) && ['USER_INPUT', 'REQUEST'].includes(row.type)) {
    const raw = typeof row.content === 'string' ? row.content : '';
    return [mark('start', at, { id: row.step_index, text: raw })];
  }
  if (row.fullyIdle === false || row.fully_idle === false) return [mark('scenario', at, { name: 'agy-partial-idle' })];
  if (['ABORTED', 'CANCELLED', 'CANCELED', 'INTERRUPTED'].includes(row.status)) return [mark('abort', at)];
  if (row.source !== 'MODEL' || row.type !== 'PLANNER_RESPONSE') return [];
  const result = [mark('usage', at, { key: row.step_index, tokens: usage({ ...row, ...row.usage }) })];
  if (row.tool_calls?.length || row.toolCalls?.length) result.push(mark('invalidate', at));
  else if ((!row.status || row.status === 'DONE') && typeof row.content === 'string' && row.content.trim()) {
    result.push(mark('end', at, { text: row.content, inferred: true }));
  }
  return result;
}

function pi(row, at) {
  const message = row.message;
  if (row.type !== 'message' || !message) return [];
  if (message.role === 'user') return [mark('start', at, { id: row.id, text: text(message.content, 'text') })];
  if (message.role !== 'assistant') return [];
  const u = message.usage;
  const result = u ? [mark('usage', at, { key: row.id, tokens: usage({
    input_tokens: u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), output_tokens: u.output,
    cache_read_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite, reasoning_output_tokens: u.reasoning,
  }) })] : [];
  if (message.stopReason === 'stop') result.push(mark('end', at, { text: text(message.content, 'text') }));
  if (['error', 'aborted'].includes(message.stopReason)) result.push(mark('abort', at));
  return result;
}

function kimi(row, at) {
  if (row.agentId != null && row.agentId !== 'main') return [];
  const turnId = row.turnId ?? row.event?.turnId;
  const id = turnId == null ? undefined : String(turnId);
  if (row.type === 'turn.prompt') return [mark('start', at, { id, text: text(row.input, 'text') })];
  if (row.type === 'turn.ended') return [mark(row.reason === 'completed' ? 'end' : 'abort', at, { id })];
  if (row.type !== 'context.append_loop_event') return [];
  const event = row.event;
  if (event?.type === 'content.part' && event.part?.type === 'text') {
    return [mark('reply-part', at, { id, key: event.step, text: event.part.text })];
  }
  if (event?.type !== 'step.end' || !event.usage) return [];
  const u = event.usage;
  return [mark('usage', at, { id, key: event.uuid, tokens: usage({
    input_tokens: u.inputOther + (u.inputCacheRead ?? 0) + (u.inputCacheCreation ?? 0),
    output_tokens: u.output, cache_read_tokens: u.inputCacheRead, cache_write_tokens: u.inputCacheCreation,
  }) })];
}

function opencodeRows(path, sessionId) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maximumRead) return [];
    const buffer = Buffer.alloc(info.size);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) return [];
      length += count;
    }
    const value = JSON.parse(buffer.toString('utf8'));
    if (typeof sessionId !== 'string' || value.info?.id !== sessionId || !Array.isArray(value.messages)) return [];
    return value.messages.flatMap(row => {
      const time = row.time?.created;
      const at = typeof time === 'number' ? time : Date.parse(time);
      if (!Number.isSafeInteger(at)) return [];
      if (row.type === 'user') return [mark('start', at, { id: row.id, text: row.text })];
      if (row.type === 'idle') return [mark(row.outcome === 'succeeded' ? 'end' : 'abort', at)];
      if (row.type !== 'assistant') return [];
      const u = row.tokens;
      const result = u ? [mark('usage', at, { key: row.id, tokens: usage({
        input_tokens: u.input + (u.cache?.read ?? 0) + (u.cache?.write ?? 0),
        output_tokens: u.output, cache_read_tokens: u.cache?.read, cache_write_tokens: u.cache?.write,
        reasoning_output_tokens: u.reasoning,
      }) })] : [];
      if (row.finish === 'stop') result.push(mark('reply', at, { text: text(row.content?.filter(part => !part.synthetic), 'text') }));
      return result;
    });
  } finally { closeSync(fd); }
}

const decode = { codex, claude, agy, pi, kimi };

export function markers(provider, line) {
  let row;
  try { row = JSON.parse(line); } catch { return []; }
  if (!row || typeof row !== 'object' || !Object.hasOwn(decode, provider)) return [];
  const value = row.timestamp ?? row.created_at ?? row.time;
  const at = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(at)) return [];
  const decoded = decode[provider](row, at);
  const code = row.status_code ?? row.statusCode ?? row.error?.status_code ?? row.payload?.error?.status_code;
  if (Number(code) === 429) decoded.push(mark('incident', at, { kind: 'quota' }), mark('scenario', at, { name: 'rate-limit-429' }));
  return decoded;
}

export function transcriptRows(path, offset = 0) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || offset > info.size) throw new Error('transcript-changed');
    const start = Math.max(offset, info.size - maximumRead);
    const buffer = Buffer.alloc(info.size - start);
    let n = 0;
    while (n < buffer.length) {
      const read = readSync(file, buffer, n, buffer.length - n, start + n);
      if (!read) break;
      n += read;
    }
    const end = buffer.subarray(0, n).lastIndexOf(10) + 1;
    const first = start > offset ? buffer.subarray(0, end).indexOf(10) + 1 : 0;
    return { lines: buffer.subarray(first, end).toString('utf8').split('\n'), offset: start + end,
      inode: info.ino, skipped: start > offset };
  } finally {
    closeSync(file);
  }
}

export function readReply(provider, path, { sentAt, doneAt, prompt, nativeTurn, sessionId, includeInput = false }) {
  if (!Number.isFinite(sentAt) || !Number.isFinite(doneAt) || sentAt > doneAt) return null;
  const candidates = [];
  let active;
  const entries = provider === 'opencode' ? opencodeRows(path, sessionId) :
    transcriptRows(path).lines.flatMap(line => markers(provider, line));
  for (const entry of entries) {
    if (entry.at < sentAt || entry.at > doneAt) continue;
    if (entry.type === 'start') {
      active = { id: entry.id, inputAt: entry.at, prompt: entry.text, usage: new Map(), modern: new Map() };
      candidates.push(active);
    } else if (active && (entry.id == null || active.id === entry.id)) {
      if (entry.type === 'prompt') active.prompt ??= entry.text;
      if (entry.type === 'reply') active.text = entry.text;
      if (entry.type === 'reply-part') {
        active.text = active.step === entry.key ? active.text + entry.text : entry.text;
        active.step = entry.key;
      }
      if (entry.type === 'invalidate') active.complete = false;
      if (entry.type === 'abort') {
        active.complete = false;
        active.abortedAt = entry.at;
      }
      if (entry.type === 'end' && active.abortedAt == null) {
        active.complete = true;
        active.endedAt = entry.at;
        active.text = entry.text || active.text;
      }
      if (entry.type === 'usage') {
        const calls = entry.modern ? active.modern : active.usage;
        if (Object.keys(entry.tokens).length) calls.set(entry.key ?? entry.at, entry.tokens);
      }
    }
  }
  const expected = provider === 'kimi' && nativeTurn != null ? String(nativeTurn) : nativeTurn;
  const matches = candidates.filter(row => (expected == null || expected === row.id) && (provider === 'agy' ?
    typeof row.prompt === 'string' && agyInputTexts(row.prompt).includes(prompt) :
    row.prompt?.replace(/^<hc from="[^"\n]*">([\s\S]*)<\/hc>$/, '$1') === prompt));
  if (matches.length !== 1) return null;
  const [row] = matches;
  const input = { inputAt: row.inputAt, nativeTurn: row.id, ...(row.abortedAt != null && { abortedAt: row.abortedAt }) };
  if (!row.complete || !row.text) return includeInput ? input : null;
  const totals = {};
  const calls = row.modern.size ? row.modern : row.usage;
  for (const call of calls.values()) for (const [key, count] of Object.entries(call)) totals[key] = (totals[key] ?? 0) + count;
  return { text: row.text, usage: totals, ...(includeInput && { ...input, endedAt: row.endedAt }) };
}

export function transcriptCursor(path) {
  const { size, ino } = statSync(path);
  return { offset: size, inode: ino };
}
