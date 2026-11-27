import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { maskEmail } from './view.mjs';

const FILE = 'codex-resets-used.json';
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const MAX = 200;

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:resetsUsedPath
export function resetsUsedPath({ dir } = {}) { return join(dir ?? process.env.LOOM_STATE_DIR ?? join(process.env.HOME ?? '/tmp', '.loom'), FILE); }

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:ResetUse
export function maskResetUser(user) { return typeof user === 'string' && user.includes('@') ? maskEmail(user) : '[account]'; }

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:readResetsUsed
export async function readResetsUsed(options = {}) {
  try { return JSON.parse(await readFile(resetsUsedPath(options), 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
}

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:noteResetUsed
export async function noteResetUsed(record, options = {}) {
  if (!record || record.why !== 'hand' || record.code && record.code !== 'reset') return;
  const path = resetsUsedPath(options);
  const now = Date.now();
  const rows = (await readResetsUsed(options)).filter(row => now - Date.parse(row.at) <= KEEP_MS);
  rows.push({ user: maskResetUser(record.user), at: new Date(record.at ?? now).toISOString(), why: 'hand', windows: Number(record.windows) || 0 });
  const kept = rows.slice(-MAX);
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(kept, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600);
}

// Ported from magpie internal/provider/codex_resets_used.go@3b7a657:ResetsUsed
export async function listResetsUsed({ user, ...options } = {}) {
  if (!user) return [];
  const masked = maskResetUser(user);
  return (await readResetsUsed(options)).filter(row => row.user === masked).slice(-5).reverse();
}
