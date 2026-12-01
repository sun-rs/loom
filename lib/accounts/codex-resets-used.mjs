import { dirname, join } from 'node:path';
import { maskEmail, redactText } from '../agent-accounts/lib/accounts/view.mjs';
import { withFileLock } from './file-lock.mjs';
import { CodexVaultError } from './codex-vault/errors.mjs';
import { readSecureFile, writeAtomicSecure } from './codex-vault/storage.mjs';

const FILE = 'codex-resets-used.json';
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const MAX = 200;

export const providerResetOutcomes = new Set(['reset', 'nothing_to_reset', 'no_credit', 'already_used', 'already_redeemed', 'none_in_days']);
const OUTCOMES = new Set(['pending', 'unknown', 'failure', 'denied', ...providerResetOutcomes]);
const unresolved = row => row.creditKey && ['pending', 'unknown'].includes(row.code);

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:resetsUsedPath
export function resetsUsedPath({ dir, env = process.env } = {}) {
  return join(dir ?? env.LOOM_STATE_DIR ?? join(env.HOME ?? process.env.HOME ?? '/tmp', '.loom'), FILE);
}

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:ResetUse
export function maskResetUser(user) { return typeof user === 'string' && user.includes('@') ? maskEmail(user) : '[account]'; }

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:readResetsUsed
export async function readResetsUsed(options = {}) {
  const raw = await readSecureFile(resetsUsedPath(options));
  return raw ? JSON.parse(raw.toString('utf8')) : [];
}

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:noteResetUsed
export async function noteResetUsed(record, options = {}) {
  if (!record || record.why !== 'hand' || (!record.requestId && record.code && record.code !== 'reset')) return;
  const path = resetsUsedPath(options);
  const now = (options.now ?? Date.now)();
  const row = { user: maskResetUser(record.user) ?? '[account]', at: new Date(record.at ?? now).toISOString(),
    why: 'hand', windows: Number(record.windows) || 0 };
  if (record.requestId) {
    Object.assign(row, { requestId: record.requestId, cardId: record.cardId ? redactText(record.cardId) : null,
      expiresAt: record.expiresAt ?? null, initiator: record.initiator, callerRole: record.callerRole ?? 'operator',
      ...(record.creditKey && { creditKey: record.creditKey }), code: OUTCOMES.has(record.code) ? record.code : 'unknown' });
  }
  await withFileLock('codex-resets-used', { lockDir: dirname(path), deadline: performance.now() + 5000 }, async () => {
    const rows = (await readResetsUsed(options)).filter(item => unresolved(item) || now - Date.parse(item.at) <= KEEP_MS);
    if (row.code === 'pending' && rows.some(item => unresolved(item) && item.creditKey === row.creditKey)) {
      throw new CodexVaultError('reset-already-submitted', 'This reset card has an unresolved submission');
    }
    const index = row.requestId ? rows.findIndex(item => item.requestId === row.requestId) : -1;
    if (index < 0) rows.push(row);
    else rows[index] = row;
    await writeAtomicSecure(path, JSON.stringify(rows.filter((item, i) => unresolved(item) || i >= rows.length - MAX), null, 2) + '\n');
  });
}

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:ResetsUsed
export async function listResetsUsed({ user, ...options } = {}) {
  const rows = await readResetsUsed(options);
  return (user ? rows.filter(row => row.user === maskResetUser(user)) : rows).slice(-5).reverse();
}
