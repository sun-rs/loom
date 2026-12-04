// Orca 833d887e: src/cli/orchestration/tasks/task-agent-views.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See ORCA-LICENSE.
import { escapeTerminalControlCharacters } from './card-list-escape.ts';

export function listCards(cards, { json = false, offset = 0 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError('无效的分页参数');
  const items = cards.slice(offset, offset + 10).map((task) => ({
    id: task.id,
    title: task.title,
    owner: task.owner,
    assignee: task.assignee,
    state: task.state,
  }));
  if (json) return { count: cards.length, ids: items.map(({ id }) => id) };
  // Each row uses at most 100 UTF-8 bytes, excluding its newline.
  return items.map(({ id, title, owner, assignee, state }) =>
    `${clip(id, 28)} ${clip(title, 24)} ${clip(address(owner), 20)} ${clip(address(assignee), 18)} ${state}`
  ).join('\n');
}

const address = value => value ? `${value.runtime}/${value.nativeId}` : '—';

function clip(value, limit) {
  const text = escapeTerminalControlCharacters(value.replace(/\s+/gu, ' ').trim(), true);
  if (Buffer.byteLength(text) <= limit) return text;
  let output = '';
  for (const char of text) {
    if (Buffer.byteLength(output + char) > limit - 3) break;
    output += char;
  }
  return output + '…';
}
