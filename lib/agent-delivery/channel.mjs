import { execFile } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { agyInputTexts } from '../agent-state/transcript.mjs';

const exec = promisify(execFile);
const maxTranscriptSize = 32 * 1024 * 1024;
const unknown = { kind: 'unknown' };
const absent = { kind: 'absent' };
const contentText = content => typeof content === 'string' ? content :
  (Array.isArray(content) ? content.filter(part => ['text', 'input_text'].includes(part?.type))
    .map(part => part.text).join('') : '');
const untag = text => typeof text === 'string' ?
  text.replace(/^<hc from="[^"\n]*">([\s\S]*)<\/hc>$/, '$1') : null;
const transportText = text => typeof text === 'string' && text.startsWith('<hc from=') ?
  untag(text.trimEnd()) : text;

export function wireText(text, inputId) {
  return `${text}\n\n[agent-delivery:${inputId}]`;
}

function nativeRows(cli, file, sessionId, steering) {
  if (cli === 'opencode') {
    const data = JSON.parse(file);
    if (!sessionId || data.info?.id !== sessionId || !Array.isArray(data.messages)) return null;
    return data.messages.filter(row => row.type === 'user').map(row => ({
      at: row.time?.created, nativeTurn: row.id, text: row.text ?? contentText(row.content),
    }));
  }
  const rows = [];
  let codexTurn;
  for (const line of file.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const timestamp = row.timestamp ?? row.created_at ?? row.time;
    const at = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
    if (cli === 'codex') {
      const p = row.payload;
      if (row.type === 'event_msg' && ['task_started', 'turn_started'].includes(p?.type)) codexTurn = p.turn_id;
      if (row.type === 'turn_context') codexTurn = p?.turn_id ?? codexTurn;
      if (row.type === 'event_msg' && p?.type === 'user_message') {
        rows.push({ at, nativeTurn: p.turn_id ?? codexTurn, text: p.message, canonical: true });
      } else if (row.type === 'response_item' && p?.role === 'user') {
        rows.push({ at, nativeTurn: p.turn_id ?? codexTurn, text: contentText(p.content) });
      }
    } else if (cli === 'claude' && row.type === 'user' && !row.isSidechain && !row.isMeta &&
      !row.isCompactSummary && !row.toolUseResult && !row.message?.content?.some?.(part => part.type === 'tool_result')) {
      rows.push({ at, nativeTurn: row.uuid, text: contentText(row.message?.content) });
    } else if (cli === 'claude' && steering && row.type === 'attachment' && !row.isSidechain &&
      row.attachment?.type === 'queued_command') {
      rows.push({ at, nativeTurn: row.attachment.source_uuid ?? row.uuid, text: contentText(row.attachment.prompt) });
    } else if (cli === 'kimi' && row.type === 'turn.prompt' && (row.agentId == null || row.agentId === 'main')) {
      rows.push({ at, nativeTurn: row.turnId ?? row.event?.turnId, text: contentText(row.input) });
    } else if (cli === 'agy' && !row.agent_id && !row.agentId && ['USER_EXPLICIT', 'USER'].includes(row.source) &&
      ['USER_INPUT', 'REQUEST'].includes(row.type) && typeof row.content === 'string') {
      rows.push({ at, nativeTurn: row.step_index, text: row.content });
    }
  }
  return rows;
}

function agyInputMarker(expected, inputId) {
  const suffix = `\n\n[agent-delivery:${inputId}]`;
  const prefix = /^\[loom:[a-zA-Z0-9-]+\]\r?\n/.exec(expected)?.[0];
  const hasAttemptId = expected.endsWith(suffix);
  return text => {
    if (hasAttemptId) {
      const marker = /\n\n\[agent-delivery:([^\]\r\n]+)\]$/.exec(text);
      if (marker) return marker[1] === inputId;
    }
    // An intact delivery prefix with a missing attempt suffix may be truncated.
    return Boolean(prefix && text.startsWith(prefix));
  };
}

export function findNativeInput(cli, binding, { prompt, inputId, sentAt, until, steering, recovery }) {
  const { path, sessionId, complete = true } = binding ?? {};
  if (!['codex', 'claude', 'kimi', 'agy', 'opencode'].includes(cli) || typeof path !== 'string' || !isAbsolute(path)) return unknown;
  try {
    if (realpathSync(path) !== path) return unknown;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let file;
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > maxTranscriptSize) return unknown;
      file = readFileSync(fd, 'utf8');
      if (Buffer.byteLength(file) > maxTranscriptSize) return unknown;
    } finally {
      closeSync(fd);
    }
    const partial = cli !== 'opencode' && !file.endsWith('\n');
    const rows = nativeRows(cli, partial ? file.slice(0, file.lastIndexOf('\n') + 1) : file, sessionId, steering);
    if (!rows) return unknown;
    const expected = recovery ? `[loom:${inputId}]\n${prompt}` : prompt;
    const texts = cli === 'agy' ? agyInputTexts : value => [transportText(value)];
    const exact = rows.filter(row => texts(row.text).includes(expected));
    let matches = exact.filter(row => Number.isFinite(row.at) && row.at >= sentAt - 1_000 && row.at <= until);
    if (cli === 'codex' && matches.some(row => row.canonical)) matches = matches.filter(row => row.canonical);
    if (matches.length === 1) {
      const [{ at, nativeTurn, text }] = matches;
      return { kind: 'found', at, nativeTurn, path, sessionId, replyPrompt: cli === 'agy' ? expected : untag(text) };
    }
    if (exact.length || partial || !complete) return unknown;
    if (cli === 'agy') {
      const sameMarker = agyInputMarker(expected, inputId);
      if (rows.some(row => agyInputTexts(row.text).some(sameMarker))) return unknown;
    }
    return absent;
  } catch {
    return unknown;
  }
}

export function inspectOar(session, attempt) {
  if (!session || session.id !== attempt.baseline.sessionId) return unknown;
  const records = session.records();
  const root = row => row.sessionId === session.id && row.agentPath.length === 0;
  const request = records.find(row => root(row) && row.kind === 'request' && row.direction === 'toRuntime' &&
    row.body.inputId === attempt.inputId && row.body.input === attempt.prompt &&
    row.receivedAt >= attempt.sentAt && row.receivedAt <= attempt.until &&
    row.body.kind === (attempt.steering ? 'steer' : 'prompt'));
  if (!request) return attempt.transport === 'not-sent' ? absent : unknown;
  const response = records.find(row => root(row) && row.kind === 'response' && row.requestId === request.id);
  if (response?.body.kind === 'rejected' && ['busy', 'unsupported', 'closed'].includes(response.body.code)) return absent;
  if (response?.body.kind !== 'accepted') return unknown;
  for (const row of records) {
    if (row.kind !== 'frame' || !root(row) || row.seq <= request.seq || row.receivedAt > attempt.until) continue;
    const input = row.body.events?.find(event => event.kind === 'user_message' && event.input === attempt.prompt &&
      (event.inputId === attempt.inputId || attempt.steering && event.inputId == null));
    if (input) return { kind: 'found', at: row.receivedAt, nativeTurn: input.turnId };
    if (!attempt.steering && row.body.events?.some(event => event.kind === 'turn_active' && event.inputId === attempt.inputId)) {
      return { kind: 'found', at: row.receivedAt };
    }
  }
  return unknown;
}

export function createChannels({ sessions, resolveTranscript, resolveHcTarget, hcBinary, transportTimeoutMs }) {
  const hcTarget = async row => resolveHcTarget ? resolveHcTarget(row) : { address: row.address };
  return {
    hcTarget,
    available(row, steering) {
      const session = sessions.get(row.address);
      return row.source === 'oar' ? Boolean(session && session.id === row.sessionId &&
        (!steering || typeof session.steer === 'function')) :
        row.source === 'hc';
    },
    async transmit(row, attempt, preparedHcTarget) {
      if (row.source === 'oar') {
        const session = sessions.get(row.address);
        const method = attempt.steering ? 'steer' : 'prompt';
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(resolve, transportTimeoutMs); });
        const control = Promise.resolve().then(() => session[method](attempt.prompt, { inputId: attempt.inputId }));
        const response = await Promise.race([control, timeout]).finally(() => clearTimeout(timer));
        if (!response) return 'unknown';
        if (response.kind === 'accepted') return 'returned';
        return response.kind === 'rejected' && ['busy', 'unsupported', 'closed'].includes(response.code) ? 'not-sent' : 'unknown';
      }
      // The exit code can prove a guard rejection. The send receipt is never read.
      const guard = row.state === 'done' ? [] : ['--if', attempt.steering ? 'working' : 'idle'];
      const target = attempt.steering ? await hcTarget(row) : preparedHcTarget;
      if (!target) return 'not-sent';
      try {
        if (target.submit) await target.submit(attempt.prompt);
        else await exec(target.binary ?? hcBinary, ['send', ...guard, '--', target.address, attempt.prompt], { timeout: transportTimeoutMs });
        return 'returned';
      } catch (error) {
        return [3, 9, 10, 11].includes(error.code) || error.code === 'ENOENT' ? 'not-sent' : 'unknown';
      }
    },
    async inspect(record, attempt, row, manualRetry) {
      let transportEvidence = unknown;
      if (attempt.baseline.source === 'oar') {
        const session = sessions.get(record.target);
        transportEvidence = session?.id === attempt.baseline.sessionId && session.inspectDelivery ?
          await session.inspectDelivery(record, attempt) : inspectOar(session, attempt);
        if (transportEvidence.kind === 'found') return transportEvidence;
      }
      const binding = await resolveTranscript?.(row, {
        target: record.target, inputId: attempt.inputId, sentAt: attempt.sentAt, until: attempt.until,
        baseline: structuredClone(attempt.baseline), sessionId: attempt.sessionId ?? attempt.baseline.sessionId,
        ...(manualRetry && { manualRetry }),
      });
      const expected = attempt.sessionId ?? attempt.baseline.sessionId;
      const transcript = typeof binding === 'string' ? { path: binding, sessionId: expected } :
        { ...binding, sessionId: binding?.sessionId ?? expected };
      if (expected && transcript.sessionId !== expected) return transportEvidence;
      const evidence = findNativeInput(attempt.baseline.cli, transcript, attempt);
      if (evidence.kind === 'absent' && transcript.complete === true) return { ...evidence, complete: true };
      return evidence.kind === 'unknown' ? transportEvidence : evidence;
    },
  };
}
