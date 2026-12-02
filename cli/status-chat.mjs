import { stripVTControlCharacters } from 'node:util';
import { wrapText } from '../lib/agent-cli-render/src/index.mjs';
import { classifySensitive } from '../lib/agent-memory/lib/classifier.mjs';
import { sanitizeEntry } from '../lib/agent-memory/memory/sanitize.mjs';
import { chatToolLimit, chatTurnLimit, outputSize } from './status-chat-source.mjs';
import { row, truncate, widthOf } from './status-layout.mjs';

const environment = /<(environment_context|environment|env)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const terminalString = /(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g;
const quotedAssignment = /^[ \t]*(?:export[ \t]+)?[A-Z_][A-Z0-9_]*[ \t]*=[ \t]*(["'])[^]*?\1/gm;
const assignment = /^\s*(?:export\s+)?["']?[A-Z_][A-Z0-9_]*["']?\s*=(?!=)|["']?[A-Z_][A-Z0-9_]+["']?\s*:\s*["']/;
const namedSecret = /\b[\w-]*(?:token|secret|credential|password|passwd|api[-_]?key|authorization|cookie)["']?\s*[:=]/i;

export function chatText(value, limit = 2400) {
  if (typeof value !== 'string') return '';
  const text = stripVTControlCharacters(value.replace(terminalString, '')).replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(environment, '[REDACTED]').replace(quotedAssignment, '[REDACTED]');
  const { entry } = sanitizeEntry(text, { classifySensitive });
  const redacted = (entry ?? '[REDACTED]').split('\n').map(line =>
    (assignment.test(line) || namedSecret.test(line)) ? '[REDACTED]' : line).join('\n').trim();
  return redacted.length > limit ? redacted.slice(0, limit).trimEnd() + ' …' : redacted;
}

const label = (value, limit) => chatText(value, limit).replace(/\s+/g, ' ');

export function chatTabBar(tabs, active, width, paint) {
  const current = tabs.indexOf(active);
  const captions = tabs.map((tab, index) => `[${index + 1}: ${tab ? label(tab.title, 40) || 'Worker' : 'Status'}]`);
  let start = 0;
  while (start < current && widthOf(captions.slice(start, current + 1).join('  ')) + 2 > width) start++;
  let text = '';
  const hits = [];
  for (let index = start; index < captions.length; index++) {
    const from = widthOf(text) + (text ? 3 : 1);
    const prefix = tabs.length > 1 && tabs[index] === active ? '› ' : '';
    const caption = truncate(prefix + captions[index], width - from + 1);
    if (!caption || (index > current && caption.endsWith('…'))) break;
    text += (text ? '  ' : '') + paint(tabs[index] === active ? 'selected' : 'muted', caption);
    hits.push({ from, to: from + widthOf(caption) - 1, item: { chatTabIndex: index } });
  }
  return { ...row(text), hits };
}

export function chatRows(snapshot, width, paint) {
  const turns = snapshot?.turns?.slice(-chatTurnLimit) ?? [];
  const rows = [];
  const block = (heading, body) => [row(paint('accent', truncate(heading, width))),
    ...wrapText(body, width).map(line => row(truncate(line, width)))];
  if (snapshot?.limited) rows.push(...block('Recent history', 'Showing records within the chat history limits.'), row());
  if (!turns.length) rows.push(...wrapText(!snapshot ? 'Loading chat records…' : snapshot.unavailable ?
    'Chat records unavailable.' : 'No chat records available for this worker.', width).map(line => row(line)));
  for (const turn of turns) {
    if (!turn || typeof turn !== 'object') continue;
    rows.push(...block('Dispatch', chatText(turn.prompt) || 'Dispatch text unavailable.'),
      ...block('Reply', chatText(turn.reply) || 'Reply unavailable.'));
    const tools = Array.isArray(turn.tools) ? turn.tools : [];
    if (tools.length) rows.push(row(paint('accent', truncate('Tools', width))));
    for (const tool of tools.slice(0, chatToolLimit)) {
      const { name, status, exitCode, output } = tool ?? {};
      const { lines, bytes } = typeof output === 'string' ? outputSize(output) : tool ?? {};
      const count = Number.isSafeInteger(lines) && lines >= 0 && Number.isSafeInteger(bytes) && bytes >= 0 ?
        `${lines} ${lines === 1 ? 'line' : 'lines'} · ${bytes} bytes folded` : 'output unavailable';
      const summary = [label(name, 64) || 'Tool', label(status, 32), Number.isSafeInteger(exitCode) ? `exit ${exitCode}` : '', count];
      rows.push(...wrapText(summary.filter(Boolean).join(' · '), width).map(line => row(truncate(line, width))));
    }
    const omitted = (Number.isSafeInteger(turn.omittedTools) ? Math.max(0, turn.omittedTools) : 0) + Math.max(0, tools.length - chatToolLimit);
    if (omitted) rows.push(row(truncate(`${omitted} more tools`, width)));
    rows.push(...wrapText('Receipt · ' + (label(turn.receipt, 80) || 'pending or unavailable'), width)
      .map(line => row(paint('muted', truncate(line, width)))), row());
  }
  if (turns.length) rows.pop();
  return rows;
}

export const chatTitle = (tab, width, paint) => row(paint('accent', truncate('Chatbox · ' +
  [label(tab.projectName, 60), label(tab.title, 90) || 'Worker', label(tab.addr, 60)].filter(Boolean).join(' / '), width)));
