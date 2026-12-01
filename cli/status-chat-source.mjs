import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { turnActivity } from '../adapters/codex/activity.mjs';
import { agyTurnPrompt } from '../adapters/agy/lib/parse-agy.mjs';
import { eventPath } from '../daemon/io.mjs';
import { deliveryId, replyConclusion } from '../inbox/message.mjs';
import { safeName } from './artifacts.mjs';
import { correlateHistoryTurns, journalTurns } from './history.mjs';
import { adapterFor, transcriptFor } from './sessions.mjs';
import { nativeRanges, timestamp, transcriptRows, turnTools } from './turns.mjs';

const byteLimit = 1024 * 1024;
const recordLimit = 2000;
export const chatTurnLimit = 24;
export const chatToolLimit = 20;
const bound = (value, limit) => Number.isSafeInteger(value) && value > 0 ? Math.min(value, limit) : limit;

function readWindow(path, maxBytes, tail = false) {
  if (realpathSync(path) !== path) return { text: '', limited: true };
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { text: '', limited: true };
    const { size } = stat;
    let limited = size > maxBytes;
    if (limited && !tail) return { text: '', limited };
    const bytes = Buffer.alloc(Math.min(size, maxBytes));
    const position = size - bytes.length;
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, position + length);
      if (!count) break;
      length += count;
    }
    let text = bytes.toString('utf8', 0, length);
    if (limited) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
    if (tail) {
      const records = text.split('\n');
      const skip = records.length - recordLimit - Number(text.endsWith('\n'));
      if (skip > 0) {
        text = records.slice(skip).join('\n');
        limited = true;
      }
    }
    return { text, limited };
  } finally { closeSync(fd); }
}

function optional(read, fallback) {
  try { return read(); } catch { return fallback; }
}

export function outputSize(output) {
  if (typeof output !== 'string') return {};
  const lines = output === '' ? 0 : output.split('\n').length - Number(output.endsWith('\n'));
  return { lines, bytes: Buffer.byteLength(output) };
}

const nativePrompts = turn => turn.prompts ?? turnActivity.get(turn)?.prompts ?? [agyTurnPrompt.get(turn)].filter(Boolean);
const receiptFor = (reply, { status, unconfirmed } = {}) => unconfirmed ? 'UNCONFIRMED' :
  replyConclusion(reply).tag ?? status;

function withinWorker(turn, worker) {
  const at = timestamp(turn.startedAt ?? turn.endedAt);
  const start = timestamp(worker?.startedAt);
  const end = timestamp(worker?.endedAt ?? worker?.releasedAt);
  return (!Number.isFinite(start) || at >= start) && (!Number.isFinite(end) || at <= end);
}

// WorkerViewSource.readTurns(project, addr, options) returns { turns, limited } in chronological order.
// A turn has { prompt, reply, tools, receipt }; sources may be asynchronous and honor options.signal.
// Replace this adapter with HIST-2 L0/L1/L2 queries once available. The TUI owns presentation and redaction.
export const workerViewSource = {
  readTurns(project, addr, { worker, maxBytes, maxTurns } = {}) {
    if (typeof addr !== 'string' || !safeName.test(addr)) return { turns: [] };
    const bytes = bound(maxBytes, byteLimit);
    const count = bound(maxTurns, chatTurnLimit);
    const empty = { text: '', limited: false };
    const journal = optional(() => readWindow(eventPath(project, addr), bytes, true), empty);
    const inbox = optional(() => readWindow(join(project, '.project', 'inbox', 'state.json'), bytes), empty);
    const messages = optional(() => JSON.parse(inbox.text).messages.filter(message => message?.target?.addr === addr), []);
    const native = worker?.addr === addr ? optional(() => readWindow(transcriptFor(worker), bytes, true), empty) : empty;
    const transcript = optional(() => native.text ? adapterFor(worker).transcript.parse(native.text).turns : [], []);
    const ranges = nativeRanges(transcriptRows(native.text), transcript, worker?.cli);
    const rowsByTurn = new Map(transcript.map((turn, index) => [turn, ranges[index]]));
    const observations = [...journalTurns({ text: journal.text.slice(0, journal.text.lastIndexOf('\n') + 1) }).values()];
    const entries = correlateHistoryTurns(transcript.filter(turn => withinWorker(turn, worker)), observations, messages);
    const byId = new Map(messages.map(message => [message.id, message]));
    const byCompletion = new Map(messages.filter(message => message.completion).map(message => [message.completion, message]));
    const displayed = new Set();
    const summaries = entries.map(({ turn, observation, completion }) => {
      const prompts = nativePrompts(turn);
      const ids = new Set([
        ...(observation?.end?.inputIds ?? []), ...prompts.map(deliveryId),
        ...(observation?.rows.flatMap(({ row }) => row.type === 'input-received' ? [row.inputId] : []) ?? []),
      ].filter(Boolean));
      const matching = [...ids].map(id => byId.get(id)).filter(Boolean);
      const completedDelivery = byCompletion.get(completion);
      if (completedDelivery && !matching.includes(completedDelivery)) matching.push(completedDelivery);
      for (const message of matching) displayed.add(message);
      const end = observation?.end;
      const done = completion ?? matching.find(message => message.completion)?.completion;
      const reply = done?.body ?? turn.reply ?? end?.finalReply ?? end?.unconfirmedBody ?? done?.unconfirmedBody;
      const prompt = matching.map(message => message.text).filter(text => typeof text === 'string').join('\n\n') || prompts.join('\n\n');
      return { prompt, reply, at: timestamp(turn.startedAt ?? turn.endedAt),
        receipt: receiptFor(reply, { status: end?.outcome?.kind ?? turn.status,
          unconfirmed: done?.unconfirmed ?? ((turn.reply == null || !rowsByTurn.has(turn)) && Boolean(end?.unconfirmed || observation?.unconfirmed)) }),
        turn, observation };
    });
    for (const message of messages) {
      if (displayed.has(message)) continue;
      const reply = message.completion?.body ?? message.completion?.unconfirmedBody;
      summaries.push({ prompt: message.text, reply, at: timestamp(message.createdAt),
        receipt: receiptFor(reply, { status: message.phase, unconfirmed: message.completion?.unconfirmed }) });
    }
    summaries.sort((a, b) => (a.at || 0) - (b.at || 0));
    const turns = summaries.slice(-count).map(({ at, turn, observation, ...summary }) => {
      const relayed = observation ? turnTools(worker?.cli, turn, observation.rows) : [];
      const recorded = turn ? turnTools(worker?.cli, turn, rowsByTurn.get(turn) ?? []) : [];
      const tools = relayed.some(tool => tool.output != null) || !recorded.length ? relayed : recorded;
      return { ...summary, tools: tools.slice(0, chatToolLimit).map(({ name, status, exitCode, output }) =>
        ({ name, status, exitCode, ...outputSize(output) })), omittedTools: Math.max(0, tools.length - chatToolLimit) };
    });
    return { turns, limited: native.limited || journal.limited || inbox.limited || summaries.length > count };
  },
};
