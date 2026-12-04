import { stripVTControlCharacters } from 'node:util';

const humanBytes = 1024;
const jsonBytes = 4096;
const bytes = Buffer.byteLength;

// Copied from Loom lib/agent-memory/lib/check-evidence.mjs.
function clip(text, limit) {
  if (limit < Buffer.byteLength('…')) return '';
  if (Buffer.byteLength(text) <= limit) return text;
  let result = '';
  let remaining = limit - Buffer.byteLength('…');
  for (const character of text) {
    remaining -= Buffer.byteLength(character);
    if (remaining < 0) break;
    result += character;
  }
  return result.trimEnd() + '…';
}

export function humanDocument(output) {
  if (bytes(output) <= humanBytes) return output;
  const text = stripVTControlCharacters(String(output));
  if (bytes(text) <= humanBytes) return text;
  const prefix = clip(text, humanBytes - 2).slice(0, -1).trimEnd();
  return `${prefix}\n…\n`;
}

export function outputBudget(output, mode) {
  return mode === 'json' ? output : { ...output, stdout: humanDocument(output.stdout), stderr: humanDocument(output.stderr) };
}

const serialize = value => JSON.stringify(value) + '\n';

export function jsonDocument(value) {
  const document = serialize(value);
  if (bytes(document) <= jsonBytes) return document;
  const { error, id, state, status } = value;
  if (error) return serialize({ error: { code: clip(error.code, 100), message: clip(error.message, 500) }, truncated: true });
  const summary = serialize({ id, state, status, truncated: true });
  return bytes(summary) <= jsonBytes ? summary : serialize({ truncated: true });
}

export function compactGroups(keys, snapshot) {
  const result = {};
  for (const key of keys) {
    const group = snapshot[key];
    if (group) result[key] = { count: group.count, ids: [], ...(group.count > 0 && { omitted: group.count }) };
  }
  for (let i = 0; i < 20; i++) for (const key of keys) {
    const id = snapshot[key]?.ids[i], entry = result[key];
    if (id === undefined || !entry || entry.omitted === undefined) continue;
    entry.ids.push(id);
    entry.omitted--;
    if (bytes(serialize(result)) > jsonBytes) {
      entry.ids.pop();
      entry.omitted++;
    }
  }
  for (const entry of Object.values(result)) {
    if (entry.omitted === 0) delete entry.omitted;
  }
  return result;
}

export function jsonPage(items, nextOffset, offset = 0) {
  if (bytes(serialize({ items, nextOffset })) <= jsonBytes) return { items, nextOffset };
  const visible = [];
  for (const item of items) {
    const next = String(offset + visible.length + 1);
    if (bytes(serialize({ items: [...visible, item], nextOffset: next, truncated: true })) <= jsonBytes) visible.push(item);
    else if (visible.length) break;
    else visible.push({ id: bytes(serialize(item.id)) < jsonBytes - 200 ? item.id : undefined, truncated: true });
  }
  return { items: visible, nextOffset: visible.length < items.length ? String(offset + visible.length) : nextOffset, truncated: true };
}
