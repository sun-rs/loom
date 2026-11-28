import { randomUUID } from 'node:crypto';
import { parseCodexAuth } from './codex-vault/auth-parser.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from './codex-vault/codex-home.mjs';
import { noteResetUsed } from './codex-resets-used.mjs';
import { CODEX_DEFAULT_BASE_URL, buildCodexDirectHeaders } from './codex-direct-usage.mjs';

// Ported from magpie internal/provider/codex_resets.go@3b7a657:ResetOutcome.Text
export function formatResetOutcomeText(outcome = {}) { switch (outcome.code) { case 'reset': return `${outcome.windows === 1 ? 1 : outcome.windows} window${outcome.windows === 1 ? '' : 's'} started again`; case 'nothing_to_reset': return 'nothing to reset — no window has been used, and the reset is kept'; case 'no_credit': return 'no reset left on the account'; case 'already_redeemed': case 'already_used': return 'that reset was already used'; case 'none_in_days': return 'no reset has the days left set for one used by itself, so none was used'; default: return outcome.code ?? ''; } }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:newRedeemID
export function newRedeemId() { return randomUUID(); }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.first
export function selectResetCard(cards = [], cardId = '') { const available = cards.filter(card => card?.status === undefined || card.status === 'available'); if (cardId) return available.find(card => card.id === cardId) ?? null; return [...available].sort((a, b) => (a.until ? Date.parse(a.until) : Infinity) - (b.until ? Date.parse(b.until) : Infinity))[0] ?? null; }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:UseCodexResetCard
export async function previewCodexResetConsume({ cards = [], windows = [], user = null } = {}) { const card = selectResetCard(cards); return { dryRun: true, user: user?.includes?.('@') ? `${user[0]}***` : null, card: card ? { id: card.id, until: card.until ?? null } : null, windows: windows.map(window => ({ label: window.label ?? null, usedPercent: window.usedPercent ?? window.used ?? null })), message: 'dry-run only; add --confirm to consume a reset card' }; }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:consumeCodexReset
export async function postConsumeCodexReset({ baseUrl = CODEX_DEFAULT_BASE_URL, accessToken, accountId, creditId, confirm = false, fetchImpl = globalThis.fetch } = {}) {
  if (confirm !== true) throw new Error('RESET_CONFIRM_REQUIRED');
  if (!accessToken || !creditId) throw new Error('RESET_AUTH_REQUIRED');
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/wham/rate-limit-reset-credits/consume`, {
    method: 'POST',
    headers: { ...buildCodexDirectHeaders(accessToken, accountId, { includeBeta: true }), 'Content-Type': 'application/json' },
    body: JSON.stringify({ credit_id: creditId, redeem_request_id: newRedeemId() }),
  });
  if (!response.ok) throw new Error(`Codex reset: HTTP ${response.status}`);
  const wire = await response.json();
  if (!wire?.code) throw new Error('Codex reset: an answer that says nothing');
  return { code: wire.code, windows: Number(wire.windows_reset) || 0 };
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexUserToken
export async function resolveCodexResetAccountAuth({ codexHome, env = process.env, readAuth } = {}) { const home = resolveCodexHome({ codexHome, env }); assertNotSharedCodexHome(home, { env }); if (typeof readAuth !== 'function') throw new Error('RESET_AUTH_READER_REQUIRED'); const raw = await readAuth({ codexHome: home, env }); const parsed = parseCodexAuth(raw); const doc = JSON.parse(raw); return { ...parsed, accessToken: doc.tokens?.access_token ?? null }; }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:spendCodexReset
export async function consumeCodexResetCard(input = {}, options = {}) {
  if (options.confirm !== true) throw new Error('RESET_CONFIRM_REQUIRED');
  if (options.why && options.why !== 'hand') throw new Error('RESET_MANUAL_ONLY');
  const card = selectResetCard(input.cards ?? [], options.cardId ?? input.cardId ?? '');
  if (!card) return { code: 'no_credit', windows: 0 };
  const auth = input.accessToken ? input : await resolveCodexResetAccountAuth(options);
  const fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? CODEX_DEFAULT_BASE_URL;
  // Re-read the credit immediately before the irreversible POST. A stale card
  // must never cause another available credit to be consumed in its place.
  if (options.recheck !== false) {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/wham/rate-limit-reset-credits`, {
      method: 'GET',
      headers: buildCodexDirectHeaders(auth.accessToken, auth.accountId ?? auth.accountID, { includeBeta: true }),
    });
    if (!response.ok) throw new Error(`Codex reset: unable to verify credit (HTTP ${response.status})`);
    const wire = await response.json();
    if (!isHeldCredit(wire, card.id)) throw new Error('RESET_CREDIT_UNAVAILABLE');
  }
  const out = await postConsumeCodexReset({ ...options, fetchImpl, baseUrl, ...auth, accountId: auth.accountId ?? auth.accountID, creditId: card.id, confirm: true });
  await noteResetUsed(
    { user: auth.user ?? auth.accountMasked ?? auth.accountId ?? 'account', why: 'hand', ...out },
    { ...options, dir: options.auditDir ?? options.dir },
  );
  return out;
}

function isHeldCredit(wire, creditId) {
  return Array.isArray(wire?.credits) && wire.credits.some(credit =>
    credit?.id === creditId && credit.status === 'available');
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:UseCodexReset
export const useCodexResetCard = consumeCodexResetCard;
