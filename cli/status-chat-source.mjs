import { deliveryId, replyConclusion } from '../inbox/message.mjs';
import { safeName } from './artifacts.mjs';
import { readWorkerChatbox } from './history.mjs';

const byteLimit = 65_536;
const toolRecordLimit = 100;
const messagesPerTurn = 3;
export const chatTurnLimit = 24;
export const chatToolLimit = 20;
const bound = (value, limit) => Number.isSafeInteger(value) && value > 0 ? Math.min(value, limit) : limit;

export function outputSize(output) {
  if (typeof output !== 'string') return {};
  const lines = output === '' ? 0 : output.split('\n').length - Number(output.endsWith('\n'));
  return { lines, bytes: Buffer.byteLength(output) };
}

function dispatchText(text) {
  const id = deliveryId(text);
  if (!id) return text;
  const marker = `[loom:${id}]`;
  return text.startsWith(marker) ? text.slice(marker.length).replace(/^\r?\n/, '') : text;
}

// Keep the renderer's chronological turn shape while reading only masked daemon snapshots.
export const workerViewSource = {
  async readTurns(project, addr, { maxBytes, maxTurns, signal } = {}) {
    if (typeof addr !== 'string' || !safeName.test(addr)) return { turns: [] };
    signal?.throwIfAborted();
    const bytes = bound(maxBytes, byteLimit);
    const count = bound(maxTurns, chatTurnLimit);
    const tail = count * messagesPerTurn + 1;
    const readMessages = size => readWorkerChatbox(project, addr, { tail: size, limit: size, maxBytes: bytes });
    let messages = await readMessages(tail);
    signal?.throwIfAborted();
    const byteLimited = Boolean(messages.nextCursor || messages.blockedByMaxBytes);
    if (messages.nextCursor) {
      messages = await readMessages(Math.max(1, messages.items.length));
      signal?.throwIfAborted();
    }
    const grouped = new Map();
    for (const item of messages.items) {
      if (!['user', 'assistant'].includes(item.summary)) continue;
      if (!grouped.has(item.turn)) grouped.set(item.turn, { prompts: [], tools: [], omittedTools: 0 });
      const turn = grouped.get(item.turn);
      if (item.summary === 'user') turn.prompts.push(dispatchText(item.preview));
      else turn.reply = item.preview;
    }
    const selected = [...grouped.keys()].sort((a, b) => a - b).slice(-count);
    let limited = byteLimited || Boolean(messages.truncated) || messages.items.length === tail || grouped.size > count;
    if (!selected.length) return { turns: [], limited };
    const tools = await readWorkerChatbox(project, addr, { kind: 'tools', from: selected[0], to: selected.at(-1),
      limit: toolRecordLimit, maxBytes: bytes });
    signal?.throwIfAborted();
    const selectedTurns = new Set(selected);
    for (const item of tools.items) {
      if (!selectedTurns.has(item.turn)) continue;
      const turn = grouped.get(item.turn);
      if (turn.tools.length >= chatToolLimit) turn.omittedTools++;
      else turn.tools.push({ name: item.summary, exitCode: item.exitCode, ...(!item.contentOmitted && item.outputStats) });
    }
    limited ||= Boolean(tools.nextCursor || tools.blockedByMaxBytes);
    return { turns: selected.map(id => {
      const { prompts, reply, ...turn } = grouped.get(id);
      return { id, prompt: prompts.join('\n\n'), reply, receipt: replyConclusion(reply).tag, ...turn };
    }), limited };
  },
};
