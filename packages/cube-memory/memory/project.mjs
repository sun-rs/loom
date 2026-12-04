import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { readText, writeState } from '../lib/state-file.mjs';
import { checkFacts } from '../lib/project-facts.mjs';
import { isCredentialPath } from '../lib/evidence-path.mjs';
import { sanitizeEntry } from './sanitize.mjs';
import { clipTokens, estimateTokens } from '../lib/token-budget.mjs';

const itemId = /^[a-z0-9][a-z0-9_-]*$/;
const sha = /^(?:[0-9a-f]{7,40}|[0-9a-f]{64})$/i;
const sourcePath = /^(?:[\w.@+ -]+\/)*[\w.@+ -]+$/;
const oneLine = /^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$/u;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const itemPath = id => `.project/memory/items/${id}.md`;
export const indexLine = ({ title, path }) => `- ${path} — ${title}`;

function directories(storageDir, create = false) {
  if (create) mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(storageDir, { throwIfNoEntry: false })?.isDirectory()) return;
  const dir = join(storageDir, 'items');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return dir;
}

function validMeta(meta, id) {
  if (!meta || meta.id !== id || typeof id !== 'string' || !itemId.test(id) || meta.scope !== 'project' ||
      typeof meta.owner !== 'string' || !itemId.test(meta.owner) ||
      typeof meta.source !== 'string' || !oneLine.test(meta.source) ||
      !date(meta.verified) || meta.expires !== undefined && !date(meta.expires) ||
      meta.supersededBy !== undefined && (typeof meta.supersededBy !== 'string' || !itemId.test(meta.supersededBy)) ||
      meta.invalidatedBy !== undefined && (typeof meta.invalidatedBy !== 'string' || !itemId.test(meta.invalidatedBy)) ||
      meta.keywords !== undefined && (typeof meta.keywords !== 'string' || !oneLine.test(meta.keywords))) return false;
  return !isAbsolute(meta.source) && sourcePath.test(meta.source) && meta.source === meta.source.trim() &&
    !meta.source.split('/').includes('..') && !isCredentialPath(meta.source);
}

function parseItem(text, id) {
  if (estimateTokens(text) > 200) return;
  const match = /^---\r?\n([^\r\n]+)\r?\n---\r?\n# ([^\r\n]+)\r?\n\r?\n([\s\S]+)$/.exec(text);
  if (!match) return;
  const [, json, title, body] = match;
  let meta;
  try { meta = JSON.parse(json); } catch { return; }
  if (validMeta(meta, id) && oneLine.test(title) && title.trim() && body.trim()) {
    return { meta, title, body, path: itemPath(id) };
  }
}

function verifiedSource(root, source, evidence) {
  if (sha.test(source)) return evidence.hasObject?.(source) === true;
  if (evidence.hasSource?.(source) === true) return true;
  try {
    const path = relative(root, realpathSync(join(root, source)));
    return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`) && !isCredentialPath(path);
  } catch { return false; }
}

export function createProjectLibrary({ storageDir, evidence = {}, now = Date.now, classifySensitive, replacement }) {
  function verified({ meta, title, body }) {
    if (!evidence.root) {
      return evidence.hasSource?.(meta.source) === true && !checkFacts(`${title}\n${body}`, storageDir, evidence).misses.length;
    }
    const root = realpathSync(evidence.root);
    return verifiedSource(root, meta.source, evidence) && !checkFacts(`${title}\n${body}`, root, evidence).misses.length;
  }

  function activeItems() {
    const dir = directories(storageDir);
    if (!dir) return [];
    const today = new Date(now()).toISOString().slice(0, 10);
    const items = [];
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const item = parseItem(readText(join(dir, entry.name)), entry.name.slice(0, -3));
      if (item && !item.meta.supersededBy && !item.meta.invalidatedBy &&
          !(item.meta.expires < today) && verified(item)) items.push(item);
    }
    return items;
  }

  function syncMemoryIndex() {
    const lines = activeItems().map(indexLine);
    if (directories(storageDir)) writeState(join(storageDir, 'INDEX.md'), lines.length ? lines.join('\n') + '\n' : '');
    return lines;
  }

  function prepareProjectMemory({ title, body, ...meta }) {
    if (classifySensitive) {
      const safe = sanitizeEntry({ title, body, ...meta }, { classifySensitive, replacement });
      if (!safe.ok) throw new Error('Project memory could not be reliably redacted');
      const { title: safeTitle, body: safeBody, ...safeMeta } = safe.entry;
      if (['id', 'scope', 'owner', 'source', 'supersededBy', 'invalidatedBy'].some(key => meta[key] !== safeMeta[key])) {
        throw new Error('Project memory metadata could not be reliably redacted');
      }
      ({ title, body, ...meta } = { title: safeTitle, body: safeBody, ...safeMeta });
    }
    const text = `---\n${JSON.stringify(meta)}\n---\n# ${title}\n\n${body}\n`;
    const item = typeof title === 'string' && oneLine.test(title) && typeof body === 'string' && parseItem(text, meta.id);
    if (!item) throw new Error('Invalid project memory item or item exceeds 200 tokens');
    if (!verified(item)) throw new Error('Project memory facts could not be verified');
    return { path: item.path, text };
  }

  function commitProjectMemory(items) {
    if (!directories(storageDir, true)) throw new Error('Expected real project memory directories');
    for (const { path, text } of items) {
      const match = /^\.project\/memory\/items\/([a-z0-9][a-z0-9_-]*\.md)$/u.exec(path);
      if (!match) throw new Error('Invalid project memory path');
      writeState(join(storageDir, 'items', match[1]), text);
    }
    syncMemoryIndex();
  }

  function writeMemory(item) {
    commitProjectMemory([prepareProjectMemory(item)]);
  }

  function searchMemory(query) {
    const term = query.trim().toLowerCase();
    const results = [];
    if (!term) return results;
    for (const { meta, title, path } of activeItems()) {
      if (![title, meta.keywords ?? ''].some(text => text.toLowerCase().includes(term))) continue;
      const result = { id: meta.id, title, path };
      if (estimateTokens(JSON.stringify([...results, result]) + '\n') <= 500) results.push(result);
      if (results.length === 5) break;
    }
    return results;
  }

  function workerMemoryPrompt(card) {
    const context = card.toLowerCase();
    const matches = activeItems().map(item => ({ item, score: [item.title, ...(item.meta.keywords ?? '').split(/[,\s]+/)]
      .filter(term => term.length >= 3 && context.includes(term.toLowerCase())).length }))
      .filter(match => match.score > 0).sort((a, b) => b.score - a.score).slice(0, 2);
    return matches.length ? ['## Relevant project memory', ...matches.map(({ item }) =>
      `${indexLine(item)}\n${clipTokens(item.body.trim(), 100)}`)].join('\n\n') : '';
  }

  function projectMemoryPrompt({ charterPath, redlines, rulingsPath } = {}) {
    const indexLines = syncMemoryIndex();
    if (!indexLines.length) return '';
    const lines = ['## 项目记忆'];
    if (charterPath) {
      lines.push(`项目章程及完整红线见 ${charterPath}`);
      lines.push(clipTokens(`红线 · ${redlines ?? '未记录'}`, 150));
    }
    if (rulingsPath) lines.push(`项目裁决见 ${rulingsPath}`);
    for (const line of indexLines) {
      if (estimateTokens([...lines, line].join('\n') + '\n\n') <= 400) lines.push(line);
    }
    return lines.join('\n') + '\n\n';
  }

  return { activeItems, syncMemoryIndex, prepareProjectMemory, commitProjectMemory, writeMemory, searchMemory,
    workerMemoryPrompt, projectMemoryPrompt,
    hasItem: id => Boolean(directories(storageDir) && lstatSync(join(storageDir, 'items', id + '.md'), { throwIfNoEntry: false })) };
}
