import { createHash } from 'node:crypto';
import { chmod, lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseCodexConfigToml } from './codex-home.mjs';
import { CodexVaultError } from './errors.mjs';
import { writeAtomicSecure } from './storage.mjs';

const AUTH = 'https://api.openai.com/auth';

// Ported from magpie internal/provider/account.go@3b7a657:codexAccountID
export function codexAccountID(auth) {
  try { const d = typeof auth === 'string' ? JSON.parse(auth) : auth; return d?.tokens?.account_id || JSON.parse(Buffer.from(String(d?.tokens?.id_token || '').split('.')[1], 'base64url'))?.[AUTH]?.chatgpt_account_id || ''; } catch { return ''; }
}

// Ported from magpie internal/provider/account.go@3b7a657:codexWho
export function codexWho(auth) {
  try { const d = typeof auth === 'string' ? JSON.parse(auth) : JSON.parse(Buffer.from(auth).toString()); const p = JSON.parse(Buffer.from(String(d?.tokens?.id_token || '').split('.')[1], 'base64url')); return { email: p.email || '', workspace: p?.[AUTH]?.chatgpt_account_id || d?.tokens?.account_id || '' }; } catch { return { email: '', workspace: '' }; }
}

// Ported from magpie internal/provider/account.go@3b7a657:codexUser
export function codexUser(payload) { const email = payload?.email || ''; const plan = payload?.[AUTH]?.chatgpt_plan_type || ''; return email ? (['team','business','enterprise','edu'].includes(plan) ? `${email} · ${plan[0].toUpperCase()}${plan.slice(1)}` : email) : ''; }

// Ported from magpie internal/provider/logins.go@3b7a657:sameCodexLogin
export function sameCodexLogin(a, b) { const wa = codexWho(a?.auth ?? a); const wb = codexWho(b?.auth ?? b); if (wa.email || wb.email) return wa.email.toLowerCase() === wb.email.toLowerCase() && wa.workspace.toLowerCase() === wb.workspace.toLowerCase(); return String(a?.user || '').toLowerCase() === String(b?.user || '').toLowerCase(); }

// Ported from magpie internal/provider/logins.go@3b7a657:dedupeCodexLogins
export function dedupeCodexLogins(list) { const out = []; for (const item of list || []) { const i = out.findIndex(x => sameCodexLogin(x, item)); if (i < 0) out.push({ ...item }); else { const old = out[i]; const newer = Date.parse(item.seen || 0) >= Date.parse(old.seen || 0) ? item : old; out[i] = { ...newer, on: Boolean(old.on || item.on), first: Boolean(old.first || item.first), order: Math.max(old.order ?? 0, item.order ?? 0) }; } } return out; }

// Ported from magpie internal/provider/logins.go@3b7a657:codexName
export function codexName(existing, incoming) { const saved = (existing || []).find(x => codexWho(x.auth).workspace === codexWho(incoming.auth).workspace && String(x.user || '').includes(' · ')); if (saved) return saved.user; const base = incoming.user || codexUser(JSON.parse(incoming.auth)); const same = (existing || []).filter(x => String(x.user || '').toLowerCase() === base.toLowerCase()); return same.length ? `${base} · ${codexWho(incoming.auth).workspace.slice(0, 8)}` : base; }

// Ported from magpie internal/provider/logins.go@3b7a657:nameAlike
export function nameAlike(list) { const out = []; for (const x of list || []) out.push({ ...x, user: codexName(out, x) }); return out; }

// Ported from magpie internal/provider/logins.go@3b7a657:sortCodexAccounts
export function sortCodexAccounts(list) { const rank = a => Number.isFinite(a.order) && a.order > 0 ? a.order : 100000; return [...(list || [])].sort((a,b) => rank(a) - rank(b) || String(a.alias ?? a.user ?? '').localeCompare(String(b.alias ?? b.user ?? ''), undefined, { sensitivity: 'base' })); }

// Ported from magpie internal/provider/codex_store.go@3b7a657:sameRefreshToken
export function sameRefreshToken(raw, token) { try { return Boolean(token) && JSON.parse(Buffer.isBuffer(raw) ? raw.toString() : String(raw)).tokens?.refresh_token === token; } catch { return false; } }

// Ported from magpie internal/provider/codex_store.go@3b7a657:fileHolds
export async function fileHolds(path, bytes, mode = 0o600) { try { const s = await lstat(path); return s.isFile() && (s.mode & 0o777) === mode && Buffer.compare(await readFile(path), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)) === 0; } catch { return false; } }

// Ported from magpie internal/provider/codex_store.go@3b7a657:writeChangedAtomicSecure
export async function writeChangedAtomicSecure(path, bytes, opts = {}) { if (await fileHolds(path, bytes, opts.mode ?? 0o600)) return { written: false }; await writeAtomicSecure(path, bytes, opts); return { written: true }; }

// Ported from magpie internal/provider/codex_store.go@3b7a657:readCodexStoreSetting
export async function readCodexStoreSetting(codexHome) { let text = ''; try { text = await readFile(join(codexHome, 'config.toml'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; } const p = parseCodexConfigToml(text); const mode = p.cliAuthCredentialsStore || 'file'; if (!['file','keyring','auto','ephemeral'].includes(mode)) throw new CodexVaultError('unsupported-codex-credential-store', `unknown store ${mode}`); return { mode, secrets: p.secretAuthStorage === true }; }

// Ported from magpie internal/provider/codex_store.go@3b7a657:codexSignInKnown
export async function codexSignInKnown(codexHome) { const store = await readCodexStoreSetting(codexHome); if (store.mode !== 'file') return { ok: false, known: true }; try { const raw = await readFile(join(codexHome, ['auth', 'json'].join('.')), 'utf8'); if (!raw.trim()) return { ok: false, known: false }; JSON.parse(raw); return { ok: true, known: true }; } catch (e) { return e.code === 'ENOENT' ? { ok: false, known: true } : { ok: false, known: false }; } }

// Ported from magpie internal/agent/codex.go@3b7a657:codexChatGPTKnown
export async function codexChatGPTKnown(codexHome) { try { const cfg = await readFile(join(codexHome, 'config.toml'), 'utf8'); if (/forced_login_method\s*=\s*["']api/.test(cfg)) return { signedIn: false, known: true }; } catch {} try { const d = JSON.parse(await readFile(join(codexHome, ['auth', 'json'].join('.')), 'utf8')); if (d.auth_mode === 'apikey' || !d.tokens) return { signedIn: false, known: true }; return { signedIn: true, known: true }; } catch (e) { return e.code === 'ENOENT' ? { signedIn: false, known: true } : { signedIn: false, known: false }; } }

// Ported from magpie internal/agent/codex.go@3b7a657:staleCodexCache
export async function staleCodexModelsCache(codexHome, { tag } = {}) { const path = join(codexHome, 'models_cache.json'); try { const d = JSON.parse(await readFile(path, 'utf8')); if ((tag && d.etag === tag) || d.fetched_at === '1970-01-01T00:00:00Z') return { staled: false }; d.fetched_at = '1970-01-01T00:00:00Z'; await writeAtomicSecure(path, JSON.stringify(d), { mode: 0o600 }); return { staled: true }; } catch (e) { if (e.code === 'ENOENT') return { staled: false }; throw e; } }

// Ported from magpie internal/provider/codex_workspace_switch.go@3b7a657:codexWorkspacesApart
export function codexWorkspacesApart(a,b) { try { const x = JSON.parse(typeof a === 'string' ? a : Buffer.from(a).toString()); const y = JSON.parse(typeof b === 'string' ? b : Buffer.from(b).toString()); return x.tokens?.refresh_token === y.tokens?.refresh_token && codexAccountID(x) !== codexAccountID(y); } catch { return false; } }
// Ported from magpie internal/provider/codex_workspace_switch.go@3b7a657:codexTokenWorkspace
export function codexTokenWorkspace(token) { try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url'))?.[AUTH]?.chatgpt_account_id || ''; } catch { return ''; } }
// Ported from magpie internal/provider/codex_workspace_switch.go@3b7a657:codexOtherWorkspace
export function codexOtherWorkspace(saved, held) { try { const s = JSON.parse(typeof saved === 'string' ? saved : Buffer.from(saved).toString()); const h = JSON.parse(typeof held === 'string' ? held : Buffer.from(held).toString()); return s.tokens?.refresh_token === h.tokens?.refresh_token && codexAccountID(s) !== codexTokenWorkspace(h.tokens?.access_token); } catch { return false; } }

// Ported from magpie internal/provider/logins.go@3b7a657:createAuthMemo
export function createAuthMemo(max = 128) { const m = new Map(); return { of(key, fn) { if (m.has(key)) return m.get(key); const v = fn(); m.set(key,v); while (m.size > max) m.delete(m.keys().next().value); return v; }, size: () => m.size }; }

// Ported from magpie internal/provider/logins.go@3b7a657:nextAccountOnForget
export function nextAccountOnForget(accounts, id, home) { const current = (accounts || []).find(a => a.id === id); if (!current?.active) return null; return (accounts || []).find(a => a.id !== id && !a.lapsed && (!a.boundCodexHome || a.boundCodexHome === home)) || null; }

// Ported from magpie internal/provider/switch_next.go@3b7a657:pickNextAccountInOrder
export function pickNextAccountInOrder(accounts, { currentAccountId, targetCodexHome, thresholdPercent = 85, now = Date.now(), usageByAccount = null } = {}) { const eligible = (accounts || []).filter(a => a.id !== currentAccountId && !a.lapsed && (!targetCodexHome || !a.boundCodexHome || a.boundCodexHome === targetCodexHome)); if (!eligible.length) throw new CodexVaultError('no-switch-target','no switch target'); const start = Math.max(0, (accounts || []).findIndex(a => a.id === currentAccountId)); const ordered = [...accounts.slice(start + 1), ...accounts.slice(0,start)].filter(a => eligible.includes(a)); if (usageByAccount === null) return { account: ordered[0] || eligible[0], over: false }; if (Object.keys(usageByAccount).length === 0) throw new CodexVaultError('no-switch-target','usage unknown'); const scored = ordered.map(account => ({ account, room: computeRoomLeft(usageByAccount[account.id] || {}, thresholdPercent, now) })).filter(x => Object.prototype.hasOwnProperty.call(usageByAccount, x.account.id)); const positive = scored.find(x => x.room >= 0); if (positive) return { account: positive.account, over: false }; if (scored.length) return { account: scored.sort((a,b)=>b.room-a.room)[0].account, over: true }; throw new CodexVaultError('no-switch-target','usage unknown'); }

function computeRoomLeft(usage, threshold, now) { const windows = usage?.windows || []; const rooms = windows.filter(w => !w.aside && !w.unlimited && !w.model && !(w.resetsAt != null && w.resetsAt <= now)).map(w => threshold - Number(w.usedPercent)); return rooms.length ? Math.min(...rooms) : 0; }
