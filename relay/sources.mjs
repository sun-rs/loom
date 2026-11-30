import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseAgyTranscriptLine } from '../adapters/agy/transcript.mjs';
import { CLAUDE_BUCKET_NAME_MAX_LENGTH, encodeClaudeProjectPaths, isClaudeProjectOwnBucketName, isSafeClaudeSessionId } from '../adapters/claude/locate.mjs';
import { isClaudeStopSummary, isClaudeTranscriptEnd, parseClaude, parseTranscriptRow } from '../adapters/claude/parse.mjs';
import { parseCodexTranscriptLine } from '../adapters/codex/transcript.mjs';
import { deliveryId } from '../inbox/message.mjs';

const grace = 2500;
const oarAddress = /^oar-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const nonempty = value => typeof value === 'string' && value.trim() ? value : undefined;
const within = (parent, path) => path === parent || path?.startsWith(`${parent}/`);
const claudeTurnCache = new Map();
function existingPath(path) {
  try { return path && realpathSync(path); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
function isRegularEntry(path, kind) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(info && (kind === 'file' ? info.isFile() : info.isDirectory()));
}
function locateClaudeTranscriptSync(cwd, sessionId, configDir = process.env.CLAUDE_CONFIG_DIR) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !isSafeClaudeSessionId(sessionId)) return;
  if (typeof cwd !== 'string' || !cwd.trim()) return;
  const root = existingPath(resolve(configDir || join(homedir(), '.claude'), 'projects'));
  if (!root || !isRegularEntry(root, 'directory')) return;
  const filename = `${sessionId}.jsonl`;
  const directory = resolve(cwd);
  const physical = existingPath(directory) ?? directory;
  const encoded = new Set([...encodeClaudeProjectPaths(directory), ...encodeClaudeProjectPaths(physical)]);
  for (const bucket of encoded) {
    const bucketDir = join(root, bucket);
    const path = join(bucketDir, filename);
    if (isRegularEntry(bucketDir, 'directory') && isRegularEntry(path, 'file')) return path;
  }
  const longNames = [...encoded].filter(name => name.length > CLAUDE_BUCKET_NAME_MAX_LENGTH);
  if (!longNames.length) return;
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
  const matches = [];
  for (const bucket of entries) {
    if (!bucket.isDirectory() || !longNames.some(name => isClaudeProjectOwnBucketName(bucket.name, name))) continue;
    const path = join(root, bucket.name, filename);
    if (isRegularEntry(path, 'file')) matches.push(path);
  }
  return matches.length === 1 ? matches[0] : undefined;
}
function jsonl(path) {
  if (!path) return [];
  try {
    const lines = readFileSync(path, 'utf8').split('\n');
    return lines.slice(0, -1).flatMap(line => {
      try { const row = JSON.parse(line); return row && typeof row === 'object' ? [row] : []; }
      catch { return []; }
    });
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

// A native Stop associates the path with the worker. Without hooks, Claude
// resolves its bound transcript from sessionId + encoded cwd under ~/.claude/projects.
function transcriptPath(provider, cwd, terminal, stop) {
  const supplied = stop?.transcript_path ?? stop?.transcriptPath;
  if (typeof supplied === 'string' && supplied.startsWith('/')) {
    const names = provider === 'agy' ? /^(transcript_full|transcript)\.jsonl$/ : /^[a-z0-9][a-z0-9-]*\.jsonl$/i;
    const paths = provider === 'agy' ? [join(dirname(supplied), 'transcript_full.jsonl'), supplied] : [supplied];
    const path = paths.map(existingPath).find(path => path && names.test(basename(path)));
    const store = { codex: '/.codex/sessions/', claude: '/.claude/projects/', agy: '/.gemini/antigravity-cli/brain/' }[provider];
    if (path && !/\/(provider-homes|memories[^/]*)\//.test(path) && (within(cwd, path) || path.includes(store))) return path;
  }
  const names = [`${terminal.address}.jsonl`, ...(provider === 'agy' ? ['transcript_full.jsonl'] : []), 'transcript.jsonl'];
  for (const name of names) {
    const path = existingPath(join(cwd, '.project/relay', name));
    if (within(cwd, path) && basename(path) === name) return path;
  }
  if (provider === 'claude') {
    const args = terminal.argv ?? [];
    const argFor = flag => {
      const idx = args.indexOf(flag);
      if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
      const eq = args.find(arg => typeof arg === 'string' && arg.startsWith(`${flag}=`));
      return eq?.slice(flag.length + 1);
    };
    const session = stop?.session_id ?? stop?.sessionId ?? argFor('--session-id') ?? argFor('--resume');
    if (session && isSafeClaudeSessionId(session)) {
      const located = locateClaudeTranscriptSync(cwd, session);
      if (located && existingPath(located) === located) return located;
    }
  }
}

export function terminalEvents(project, addr, terminal, sessionId) {
  const cwd = existingPath(terminal.cwd);
  if (!within(project, cwd)) return [];
  const path = join(project, '.project/relay/events', `${addr}.jsonl`);
  if (existingPath(path) !== path) return [];
  return jsonl(path).map(row => ({
    ...row.payload, ...row, receivedAt: typeof row.receivedAt === 'number' ? row.receivedAt : Date.parse(row.receivedAt),
  })).filter(row => (sessionId ? (row.session_id ?? row.conversationId) === sessionId :
    row.cwd === cwd || row.workspacePaths?.includes(cwd)) && !row.agent_id && !row.isSidechain &&
    Number.isFinite(row.receivedAt) && row.receivedAt >= terminal.created_ms);
}

export function boundTranscript(provider, terminal, stop) {
  return jsonl(transcriptPath(provider, realpathSync(terminal.cwd), terminal, stop));
}

export const provesClaudeTurnEnd = turn => turn.status === 'completed' && turn.boundary && Boolean(turn.reply) && !turn.pendingTools;

function readClaudeTranscriptSnapshot(path, id) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) return { turns: [], compactions: [], apiErrors: [] };
  const revision = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  const cached = claudeTurnCache.get(path);
  if (cached?.revision === revision && cached.id === id) return cached;
  const rows = jsonl(path).filter(row => row.sessionId === id && !row.agent_id && !row.isSidechain && !row.parent_tool_use_id && !row.parentToolUseId);
  const compactions = rows
    .filter(row => (row.type === 'compact_boundary' || row.type === 'system' && row.subtype === 'compact_boundary') &&
      Number.isFinite(Date.parse(row.timestamp)))
    .map(row => Date.parse(row.timestamp));
  const apiErrors = rows
    .filter(row => row.type === 'assistant' && row.isApiErrorMessage && Number.isFinite(Date.parse(row.timestamp)))
    .map(row => ({ at: Date.parse(row.timestamp), error: row.apiError ?? row.error ?? 'api_error' }));
  const last = rows.findLastIndex(row => row.type === 'user' || row.type === 'assistant' || row.type === 'system');
  // A non-continuing Stop summary at the end can be the only
  // boundary available while the process is between native writes.
  const stopSummary = last >= 0 && isClaudeStopSummary(rows[last]);
  const boundaries = new Map(rows.filter(isClaudeTranscriptEnd).map(row => [row.timestamp, row.subtype]));
  if (stopSummary) {
    boundaries.set(rows[last].timestamp, rows[last].subtype);
    rows[last] = { ...rows[last], subtype: 'turn_duration' };
  }
  const turns = parseClaude(rows.map(row => JSON.stringify(row)).join('\n'), { includeEndTurn: true }).turns
    .map(turn => ({ ...turn, boundary: boundaries.get(turn.endedAt) }));
  const entry = { revision, id, turns, compactions, apiErrors };
  claudeTurnCache.delete(path);
  if (claudeTurnCache.size >= 16) claudeTurnCache.delete(claudeTurnCache.keys().next().value);
  claudeTurnCache.set(path, entry);
  return entry;
}

function withEndTurnEdges(turns, through) {
  return turns.map(turn => !turn.boundary && turn.endTurnAt && Date.parse(turn.endTurnAt) <= through ?
    { ...turn, boundary: 'end_turn', endedAt: turn.endTurnAt } : turn);
}

export function completedClaudeTurns(path, id, { includeEndTurn = false } = {}) {
  const { turns } = readClaudeTranscriptSnapshot(path, id);
  return includeEndTurn ? withEndTurnEdges(turns, Infinity) : turns;
}

export function claudeCompactionEvents(row, events) {
  const { cwd, sessionId } = row;
  if (!isSafeClaudeSessionId(sessionId)) return events;
  const directory = existingPath(cwd);
  if (!directory) return events;
  const path = transcriptPath('claude', directory, row, { session_id: sessionId, transcript_path: row.transcriptPath });
  if (!path || basename(path) !== `${sessionId}.jsonl`) return events;
  const { compactions } = readClaudeTranscriptSnapshot(path, sessionId);
  const added = compactions.filter(at => at >= row.startedAt && !events.some(event =>
    event.session_id === sessionId && event.hook_event_name === 'PostCompact' && Math.abs(event.receivedAt - at) <= 5_000));
  if (!added.length) return events;
  return [...events, ...added.map(receivedAt => ({
    cwd, session_id: sessionId, receivedAt, hook_event_name: 'PostCompact',
    transcript_path: path, source: 'claude transcript compact_boundary',
  }))].sort((a, b) => (a.receivedAt ?? a.at) - (b.receivedAt ?? b.at));
}

const eventRank = row => row.hook_event_name === 'UserPromptSubmit' ? 0 :
  ['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name) ? 1 : 2;

// 续接模块使用，阶段④随续接模块重做
export function withClaudeTranscriptStops(terminal, events, sessionId, { hcDoneAt } = {}) {
  const bound = events.filter(row => !row.agent_id && !row.isSidechain && row.session_id);
  const id = sessionId ?? bound.at(-1)?.session_id;
  if (!id) return events;
  const session = bound.filter(row => row.session_id === id);
  const starts = [];
  const byPrompt = new Map();
  for (const row of session) {
    const key = row.prompt_id ?? row.turn_id;
    if (row.hook_event_name === 'UserPromptSubmit') {
      const entry = { row, key };
      starts.push(entry);
      if (key) byPrompt.set(key, entry);
    } else if (['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name)) {
      const entry = key ? byPrompt.get(key) : starts.at(-1);
      if (entry) entry.ended = true;
    }
  }
  const pendingBackground = (stop, anchor = byPrompt.get(stop.prompt_id ?? stop.turn_id)?.row) =>
    stop.session_id === id && stop.hook_event_name === 'Stop' && session.some(event =>
      event.backgroundBash && event.receivedAt <= stop.receivedAt &&
      (anchor ? event.receivedAt >= anchor.receivedAt : stop.prompt_id && event.prompt_id === stop.prompt_id));
  const markPending = () => events.map(event => pendingBackground(event) ? { ...event, paused: true } : event);
  const cwd = existingPath(terminal.cwd);
  if (!cwd) return markPending();
  const binding = session.findLast(row => row.transcript_path ?? row.transcriptPath);
  const supplied = binding?.transcript_path ?? binding?.transcriptPath ?? terminal.transcriptPath;
  const path = supplied ?
    (typeof supplied === 'string' && basename(supplied) === `${id}.jsonl` && existingPath(supplied) === supplied &&
      transcriptPath('claude', cwd, terminal, { transcript_path: supplied, session_id: id }) === supplied ? supplied : undefined) :
    transcriptPath('claude', cwd, terminal, { session_id: id });
  if (!path) return markPending();
  const { turns: recorded, compactions, apiErrors } = readClaudeTranscriptSnapshot(path, id);
  const turns = hcDoneAt === undefined ? recorded : withEndTurnEdges(recorded, hcDoneAt);
  if (!turns.length && !compactions.length) return markPending();
  function decorate(stop, turn) {
    if (turn.status === 'paused') return { ...stop, paused: true };
    if (!turn.backgroundPrompts || turn.status !== 'completed') return stop;
    const ids = turn.backgroundPrompts.map(deliveryId).filter(Boolean);
    const original = starts.find(({ row }) => ids.includes(row.deliveryId ?? deliveryId(row.prompt)));
    return { ...stop, backgroundDeliveryIds: ids, backgroundPromptId: original?.key,
      backgroundReply: turn.reply, nativeTurnId: turn.id };
  }
  const decorated = events.map(row => {
    if (row.session_id !== id || row.hook_event_name !== 'Stop') return row;
    const anchor = byPrompt.get(row.prompt_id ?? row.turn_id)?.row;
    const turn = turns.findLast(turn => Date.parse(turn.startedAt) <= row.receivedAt &&
      (!anchor?.prompt || turn.prompts.some(prompt => prompt === anchor.prompt.trim() ||
        deliveryId(prompt) && deliveryId(prompt) === deliveryId(anchor.prompt))));
    if (pendingBackground(row, anchor) && !turn?.backgroundPrompts) return { ...row, paused: true };
    return turn ? decorate(row, turn) : row;
  });
  const fallbackStop = (turn, fields) => ({
    cwd: terminal.cwd, session_id: id, receivedAt: Date.parse(turn.endedAt), hook_event_name: 'Stop',
    last_assistant_message: turn.reply, transcript_path: path, source: 'claude transcript ' + (turn.boundary ?? 'turn_duration'),
    ...(provesClaudeTurnEnd(turn) && { hookGap: true }), ...fields,
  });
  const stops = starts.flatMap(({ row, key, ended }, index) => {
    if (ended) return [];
    const next = starts[index + 1]?.row.receivedAt ?? Infinity;
    const marker = row.deliveryId ?? deliveryId(row.prompt);
    const turn = turns.find(({ endedAt, prompts, status, boundary, reply, pendingTools }) =>
      (status === 'paused' || provesClaudeTurnEnd({ status, boundary, reply, pendingTools })) &&
      Date.parse(endedAt) >= row.receivedAt && Date.parse(endedAt) < next && prompts.some(prompt =>
        marker ? deliveryId(prompt) === marker : prompt === row.prompt?.trim()));
    if (!turn) return [];
    return [decorate(fallbackStop(turn, { prompt_id: key, deliveryId: marker }), turn)];
  });
  const knownInputs = new Set(starts.map(({ row }) => row.deliveryId ?? deliveryId(row.prompt)).filter(Boolean));
  const nativeEnds = session.filter(row => ['Stop', 'StopFailure', 'Interrupt'].includes(row.hook_event_name));
  const since = terminal.created_ms ?? terminal.startedAt ?? 0;
  const synthetic = [];
  for (const [index, turn] of turns.entries()) {
    const began = Date.parse(turn.startedAt);
    const ended = Date.parse(turn.endedAt);
    const next = turns[index + 1] ? Date.parse(turns[index + 1].startedAt) : Infinity;
    const withinSession = Number.isFinite(began) && began >= since;
    const promptMarkers = [...new Set(turn.prompts.map(deliveryId).filter(Boolean))];
    const missingMarkers = promptMarkers.filter(marker => !knownInputs.has(marker));
    const hasStartNear = starts.some(({ row }) => Math.abs(row.receivedAt - began) <= 5_000);
    if (withinSession) {
      for (const prompt of turn.prompts) {
        const marker = deliveryId(prompt);
        if (marker ? !knownInputs.has(marker) : !session.length && !hasStartNear) {
          synthetic.push({
            cwd: terminal.cwd, session_id: id, receivedAt: began, hook_event_name: 'UserPromptSubmit',
            prompt, ...(marker && { deliveryId: marker }), transcript_path: path, source: 'claude transcript',
          });
        }
      }
    }
    const hasNativeEnd = Number.isFinite(began) && nativeEnds.some(row =>
      row.receivedAt >= began && row.receivedAt <= (Number.isFinite(ended) ? ended + grace : Infinity) && row.receivedAt < next);
    if (provesClaudeTurnEnd(turn)) {
      if (turn.backgroundPrompts && ![...decorated, ...stops].some(stop => stop.nativeTurnId === turn.id && stop.backgroundDeliveryIds)) {
        stops.push(decorate(fallbackStop(turn), turn));
      }
      if (withinSession && !hasNativeEnd) {
        if (missingMarkers.length) {
          for (const marker of missingMarkers) stops.push(fallbackStop(turn, { deliveryId: marker }));
        } else if (!session.length && !promptMarkers.length) {
          stops.push(fallbackStop(turn));
        }
      }
    } else if (withinSession && !hasNativeEnd) {
      if (turn.status === 'paused' && (!session.length || missingMarkers.length) && Number.isFinite(ended)) {
        stops.push(decorate(fallbackStop(turn, { ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }) }), turn));
      } else if (turn.status === 'interrupted' && Number.isFinite(ended) && (!session.length || missingMarkers.length)) {
        synthetic.push({
          cwd: terminal.cwd, session_id: id, receivedAt: ended, hook_event_name: 'Interrupt', is_interrupt: true,
          ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }), transcript_path: path, source: 'claude transcript interrupted',
        });
      } else {
        const apiError = apiErrors.findLast(err => err.at >= began && err.at < next);
        if (apiError && (!session.length || missingMarkers.length)) {
          synthetic.push({
            cwd: terminal.cwd, session_id: id, receivedAt: apiError.at, hook_event_name: 'StopFailure', error: apiError.error,
            ...(missingMarkers[0] && { deliveryId: missingMarkers[0] }), transcript_path: path, source: 'claude transcript api_error',
          });
        }
      }
    }
  }
  for (const at of compactions) {
    if (at >= since && !session.some(row => row.hook_event_name === 'PostCompact' && Math.abs(row.receivedAt - at) <= 5_000)) {
      synthetic.push({
        cwd: terminal.cwd, session_id: id, receivedAt: at, hook_event_name: 'PostCompact',
        transcript_path: path, source: 'claude transcript compact_boundary',
      });
    }
  }
  const added = [...stops, ...synthetic];
  return added.length ? [...decorated, ...added].sort((a, b) => a.receivedAt - b.receivedAt || eventRank(a) - eventRank(b)) : decorated;
}

export function finalFromStop(provider, stop, rows) {
  if (stop.paused || stop.fullyIdle === false) return;
  const direct = provider === 'codex' && nonempty(stop.last_assistant_message) ||
    provider === 'agy' && nonempty(stop.finalReply) || provider === 'claude' && nonempty(stop.backgroundReply);
  if (direct) return { body: direct, source: `${provider} Stop` };
  const text = transcriptReply(provider, rows, stop);
  if (text) return { ...text, source: `${provider} Stop + transcript` };
}

export function transcriptReply(provider, rows, stop = {}) {
  let last;
  let turn = stop.turn_id;
  for (const [index, row] of rows.entries()) {
    const timestamp = Date.parse(row.timestamp ?? row.created_at ?? '');
    if (Number.isFinite(timestamp) && timestamp > stop.receivedAt) continue;
    if (provider === 'codex') {
      const payload = row.payload ?? {};
      if (payload.type === 'task_started') {
        turn = payload.turn_id;
        if (!stop.turn_id || turn === stop.turn_id) last = undefined;
      }
      if (stop.turn_id && turn !== stop.turn_id) continue;
      const body = payload.type === 'task_complete' ? payload.last_agent_message :
        payload.type === 'agent_message' && payload.phase !== 'commentary' ? payload.message : undefined;
      if (nonempty(body)) last = { body, at: timestamp };
      for (const item of parseCodexTranscriptLine(row)) {
        if (item.kind === 'user') last = undefined;
        if (item.kind === 'assistant' && item.raw.phase !== 'commentary') last = { body: item.text, at: timestamp };
      }
    } else if (provider === 'agy') {
      for (const item of parseAgyTranscriptLine(row)) {
        if (item.kind === 'user') last = undefined;
        if (item.kind === 'assistant' && !(row.tool_calls?.length || row.toolCalls?.length)) {
          last = { body: item.text, messageId: `${row.step_index ?? index}:${row.created_at ?? ''}`, at: timestamp };
        }
      }
    } else if (!row.isSidechain && !row.parent_tool_use_id && !row.parentToolUseId) {
      if (row.type === 'user' && !(Array.isArray(row.message?.content) &&
        row.message.content.some(part => part.type === 'tool_result'))) last = undefined;
      const items = parseTranscriptRow(row);
      if (items.some(item => item.kind === 'tool_use')) last = undefined;
      else {
        const body = items.filter(item => item.kind === 'assistant_text').map(item => item.text).join('\n');
        const messageId = row.message?.id ?? row.uuid;
        if (nonempty(body)) last = { body: messageId && last?.messageId === messageId ? `${last.body}\n${body}` : body, messageId, at: timestamp };
      }
    }
  }
  return last;
}

export async function observe(project, worker, progress, hc, now = Date.now(), withEvidence = false) {
  const { addr, provider, id, status } = worker;
  if (oarAddress.test(addr)) {
    const path = join(project, '.project/relay/events', `${addr}.jsonl`);
    if (existingPath(path) !== path) return [];
    const observed = progress.events ??= {};
    return jsonl(path).flatMap(event => {
      if (event.addr !== addr || event.type !== 'turn-end' || !Number.isFinite(event.at) ||
        typeof event.eventId !== 'string' || !event.eventId.startsWith(`${addr}:`) || observed[event.eventId] ||
        !(event.finalReply === null || nonempty(event.finalReply))) return [];
      observed[event.eventId] = true;
      return [{
        key: event.eventId, at: event.at, source: 'OAR turn-end',
        body: event.finalReply ?? `FAILED ${id}\n无原生最终回复`,
        failed: event.finalReply === null,
        ...(withEvidence && { evidenceInput: { nativeTurnIndex: event.turn, sessionId: event.sessionId } }),
      }];
    });
  }
  const terminal = await hc('get', addr);
  const cwd = existingPath(terminal.cwd);
  if (!within(project, cwd)) return [];
  const hooks = terminalEvents(project, addr, terminal);
  const activity = provider === 'claude' ? withClaudeTranscriptStops(terminal, hooks) : hooks;
  const events = activity.filter(row =>
    provider === 'agy' ? row.fullyIdle === true && row.conversationId && row.executionNum != null :
      ['Stop', 'StopFailure'].includes(row.hook_event_name) && !row.agent_id && !row.paused);
  const observed = progress.events ??= {};
  const frame = `${terminal.created_ms}:${terminal.turn}`;
  if (!progress.frame && status !== 'dispatched') {
    progress.frame = frame;
    progress.since = now;
  }
  const replies = [];
  for (const stop of events) {
    const session = stop.session_id ?? stop.conversationId;
    const native = stop.turn_id;
    const event = `event:${session}:${native ?? stop.receivedAt}`;
    if (observed[event] || stop.receivedAt <= progress.since) continue;
    const stillFinishing = terminal.status?.state === 'working' && terminal.status_ms <= stop.receivedAt;
    if (stillFinishing && now - stop.receivedAt < grace) continue;
    const covered = stillFinishing ? `${terminal.created_ms}:${terminal.turn + 1}` : frame;
    const rows = provider === 'codex' && nonempty(stop.last_assistant_message) ? [] : boundTranscript(provider, terminal, stop);
    const text = finalFromStop(provider, stop, rows);
    const failed = stop.hook_event_name === 'StopFailure' || Boolean(stop.error) ||
      /(?:ERROR|USER_CANCELED|MAX_(?:FORCED_)?INVOCATIONS|MAX_TOKEN_BUDGET_EXCEEDED)$/.test(stop.terminationReason ?? '');
    if (!text && !failed) continue;
    const key = `turn:${session}:${native ?? text?.messageId ?? stop.receivedAt}`;
    if (observed[key] && now - stop.receivedAt < grace) continue;
    if (!observed[key] && !(progress.fallback === covered && stop === events.at(-1))) {
      const source = text?.source ?? `${provider} Stop failure`;
      replies.push({ key, body: text?.body ?? `FAILED ${id}\n${stop.terminationReason ?? source}`, source, failed,
        at: stop.receivedAt, sessionId: session, turnId: native,
        ...(withEvidence && { evidenceInput: { cwd, sessionId: session, nativeTurnId: native, argv: terminal.argv,
          transcriptPath: () => transcriptPath(provider, cwd, terminal, stop) } }),
      });
    }
    observed[event] = observed[key] = true;
    progress.frame = covered;
    progress.lastReceipt = stop.receivedAt;
  }
  const statusWord = terminal.status?.state;
  const exit = terminal.state === 'finished';
  const latestStop = activity.findLast(row => row.hook_event_name === 'Stop' || row.fullyIdle !== undefined);
  if (!exit && (latestStop?.paused || latestStop?.fullyIdle === false)) return replies;
  const stopped = exit || ['blocked', 'error', 'done'].includes(statusWord) || statusWord === 'idle' && terminal.turn > 0;
  if (replies.length || !stopped || progress.frame === frame || now - (terminal.finished_ms ?? terminal.status_ms) < grace) return replies;
  const wait = await hc('wait', addr, '--timeout', '1');
  if (!wait.ended || !['status', 'exit'].includes(wait.reason) || wait.turn !== terminal.turn) return replies;
  const parsed = transcriptReply(provider, jsonl(transcriptPath(provider, cwd, terminal, events.at(-1))));
  const text = parsed?.at <= progress.lastReceipt ? undefined : parsed;
  if (!text) return replies;
  const failed = wait.status === 'error' || wait.status === 'blocked' || exit && terminal.exit_code !== 0;
  progress.frame = progress.fallback = frame;
  progress.lastReceipt = terminal.status_ms ?? terminal.finished_ms ?? now;
  replies.push({ key: `hc:${frame}`, body: text.body, source: 'hc wait + transcript',
    failed, at: terminal.finished_ms ?? terminal.status_ms ?? now,
    ...(withEvidence && { evidenceInput: { cwd, argv: terminal.argv,
      transcriptPath: () => transcriptPath(provider, cwd, terminal, events.at(-1)) } }),
  });
  return replies;
}
