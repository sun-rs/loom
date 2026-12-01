import { clipTokens } from '../lib/token-budget.mjs';
import { sanitizeEntry, stripPrivate } from '../memory/sanitize.mjs';

const senior = new Set(['auditor', 'leader', 'super']);
const directive = /^[ \t]*REMEMBER:[ \t]*(.*)$/u;
const firstLine = text => text.trim().split(/\r?\n/, 1)[0];
function rememberLines(text) {
  const facts = [];
  let fence;
  for (const [line, textLine] of stripPrivate(text).split(/\r?\n/).entries()) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(textLine)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
    } else if (!fence) {
      const fact = directive.exec(textLine)?.[1].trim();
      if (fact) facts.push({ line, fact });
    }
  }
  return facts;
}

export function collectMemoryEvents(project, { rows, readTurns, report, now, classifySensitive, replacement }) {
  const confirmed = new Set();
  const clean = text => {
    const safe = sanitizeEntry({ text }, { classifySensitive, replacement });
    return safe.ok ? safe.entry.text.trim() : '';
  };

  async function collect(bindingFor, recordEvent) {
    if (typeof classifySensitive !== 'function') return;

    async function save(row, turn, { line, fact, kind, layer }) {
      const identity = JSON.stringify([project, row.project, 'remember', row.addr, [turn.id, line]]);
      if (confirmed.has(identity)) return true;
      const cleaned = clean(fact);
      const safeTitle = Array.from(firstLine(cleaned)).slice(0, 150).join('');
      const safeBody = clipTokens(cleaned, 200);
      if (!safeTitle || !safeBody) return true;
      const hist = { addr: row.addr, turnId: String(turn.id) };
      const result = await recordEvent(bindingFor(row), identity, { project: layer === 'user' ? null : row.project,
        kind, layer, title: safeTitle, body: safeBody,
        checkedAt: turn.endedAt ? new Date(turn.endedAt).toISOString() : new Date(now()).toISOString(),
        source: { hist },
      });
      if (result.ok) confirmed.add(identity);
    }

    try {
      for (const row of rows) {
        if (row.project !== project || !senior.has(row.role)) continue;
        for (const { turn, observation, completion } of readTurns(row) ?? []) {
          if (turn.status !== 'completed' || turn.id == null || !turn.reply ||
              completion?.unconfirmed || observation?.end?.unconfirmed && !completion?.body) continue;
          const kind = row.role === 'leader' ? 'lesson' : 'ruling';
          const layer = row.role === 'super' ? 'user' : 'shared';
          for (const { line, fact } of rememberLines(turn.reply)) {
            await save(row, turn, { line, fact, kind, layer });
          }
        }
      }
    } catch {
      report('Could not record memory from verified session history');
    }
  }

  return { collect };
}
