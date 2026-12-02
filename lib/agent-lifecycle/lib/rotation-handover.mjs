import { createHash } from 'node:crypto';
import { failure, timestamp } from './roster.mjs';

export const briefByteLimit = 4096;
const identifier = /^[a-z0-9][a-z0-9_.:-]{0,59}$/i;
const secretShape = /^(?:eyJ|s[k]-|gh[pousr]_|xox[baprs]-|AIza|AKIA|ASIA)/i;
const safeId = value => typeof value === 'string' && identifier.test(value) && !secretShape.test(value);
const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);

const restrictions = new Map([
  ['no-egress', 'No external transfer'],
  ['no-credentials', 'Keep credentials out of work records and handovers'],
  ['no-deploy', 'No deployment'],
  ['no-publish', 'No publication'],
  ['no-production', 'No production changes'],
  ['read-only', 'Read-only access'],
  ['scoped-write', 'Write only within the scope authorized by the cited ruling'],
]);

function optional(value, validate) {
  if (value == null) return null;
  if (!validate(value)) throw failure('invalid-handover-summary');
  return value;
}

function list(value, describe) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw failure('invalid-handover-summary');
  return value.map(describe);
}

export function buildHandoverBrief(row, input) {
  if (!safeId(input?.phase) || !Array.isArray(input.redLines)) throw failure('invalid-handover-summary');
  const { phase } = input;
  const cards = list(input.inFlightCards, card => {
    const id = optional(card?.id, safeId);
    const details = [optional(card?.state, safeId), optional(card?.owner, safeId), optional(card?.revision, sha)];
    if (!id) throw failure('invalid-handover-summary');
    return [id, ...details].filter(Boolean).join(' · ');
  });
  const pending = list(input.pendingItems, item => {
    const id = optional(item?.id, safeId);
    const owner = optional(item?.owner, safeId);
    const due = optional(item?.dueAt, timestamp);
    if (!id) throw failure('invalid-handover-summary');
    return [id, owner, due !== null && `due UTC epoch ms ${due}`].filter(Boolean).join(' · ');
  });
  const fixed = ['base', 'head', 'candidate', 'release', 'rulings'].flatMap(key => {
    const value = optional(input.shas?.[key], sha);
    return value ? [`${key} ${value}`] : [];
  });
  if (!fixed.length) throw failure('invalid-handover-summary');
  const redLines = list(input.redLines, line => {
    const { code, ruling } = typeof line === 'string' ? { code: line } : line ?? {};
    if (!restrictions.has(code)) throw failure('invalid-handover-summary');
    const ref = optional(ruling, safeId);
    return `- ${code} · ${restrictions.get(code)}${ref ? ` · ${ref}` : ''}`;
  });
  const header = ['# Handover Brief', `Role: ${row.role}`, `Phase: ${phase}`,
    ...(safeId(row.cardId) ? [`Registered card: ${row.cardId}`] : []),
    '## Fixed versions', ...fixed, '## Red lines', ...new Set(redLines.length ? redLines : ['- None recorded'])].join('\n') + '\n';
  const render = (heading, items, budget) => {
    let text = `## ${heading}\n`;
    if (!items.length) return text + '- None recorded\n';
    let included = 0;
    for (const item of items) {
      const line = `- ${item}\n`;
      if (Buffer.byteLength(text + line) > budget - 64) break;
      text += line;
      included++;
    }
    return text + (included < items.length ? `- ${items.length - included} details omitted; consult the fixed project records.\n` : '');
  };
  const remaining = briefByteLimit - Buffer.byteLength(header);
  if (remaining < 256) throw failure('handover-brief-too-large');
  const pendingText = render('Pending items', pending, Math.floor(remaining / 2));
  return header + render('In-flight cards', cards, remaining - Buffer.byteLength(pendingText)) + pendingText;
}

export const digestBrief = brief => createHash('sha256').update(brief).digest('hex');

export function acknowledges(receipt, { successor, deliveryId, acknowledgement, briefDigest }) {
  if (receipt?.completed !== true || receipt.sessionId !== successor.sessionId || receipt.deliveryId !== deliveryId ||
      !safeId(receipt.turnId) || receipt.recovered === true || receipt.blocked === true ||
      (receipt.briefDigest != null && receipt.briefDigest !== briefDigest)) return false;
  if (receipt.kind === 'business-turn' && receipt.verified === true && receipt.briefDigest === briefDigest) return true;
  const text = typeof receipt.text === 'string' ? receipt.text : '';
  const normalize = line => line.trim().replace(/^[-*#>\s`]+/, '').replace(/[`*_.。!！\s]+$/, '')
    .replace(/\s+/g, ' ').toLowerCase();
  const expected = acknowledgement.toLowerCase();
  return (typeof receipt.acknowledgement === 'string' && normalize(receipt.acknowledgement) === expected) ||
    text.split(/\r?\n/).some(line => normalize(line) === expected);
}

export function timedReceipt(read, input, timeoutMs, timers = globalThis) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise(resolve => { timer = timers.setTimeout(resolve, timeoutMs); });
  return Promise.race([expired, Promise.resolve().then(() => read({ ...input, signal: controller.signal, timeoutMs }))])
    .finally(() => { timers.clearTimeout(timer); controller.abort(); });
}
