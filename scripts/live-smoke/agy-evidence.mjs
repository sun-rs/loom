import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const long = {
  label: 'long', marker: 'CUBEAGY_LONG_OK',
  text: '只回复纯文本 CUBEAGY_LONG_OK，不要用工具。以下 ASCII 仅用于粘贴测试，请忽略。\n' +
    Array.from({ length: 80 }, (_, i) => String(i).padStart(2, '0') + ' ' +
      '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ').join('\n'),
};
export const recovered = {
  label: 'reattach', marker: 'CUBEAGY_RECONNECTED',
  text: '只回复这一行纯文本，不加标点，不要用工具：CUBEAGY_RECONNECTED',
};
export function readReceipts(runtimeDir, address) {
  const db = new DatabaseSync(join(runtimeDir, 'write-receipts.sqlite'), { readOnly: true });
  try {
    return db.prepare('SELECT action_id, stage, requested, outcome, written, reason FROM write_receipt WHERE session_id = ? ORDER BY action_id, stage').all(address);
  } finally { db.close(); }
}

export async function occurrences(session, text) {
  const native = await session.history(undefined, 1000);
  return native.entries?.filter(entry => entry.kind === 'input' &&
    (entry.text === text || entry.text.startsWith('[tui-oar:v1 ') && entry.text.slice(entry.text.indexOf('\n') + 1) === text)).length;
}

export function spoolEvidence(runtimeDir, address) {
  const file = join(runtimeDir, address, 'spool', 'pane-' + address + '.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    const { hookEventName: event, receivedAt, payload = {} } = JSON.parse(line);
    return { event, receivedAt, terminationReason: payload.terminationReason,
      fullyIdle: payload.fullyIdle, continuationActive: payload.continuationActive,
      stepIdx: payload.stepIdx,
      tool: payload.toolCall?.name ?? payload.toolCall?.toolName };
  });
}
