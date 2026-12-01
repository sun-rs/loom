import { randomUUID } from 'node:crypto';
import { parseCodexAuth } from './codex-vault/auth-parser.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from './codex-vault/codex-home.mjs';
import { noteResetUsed, providerResetOutcomes } from './codex-resets-used.mjs';
import { opaqueTarget, requireManualCodexCaller } from './codex-manual.mjs';
import { CodexVaultError } from './codex-vault/errors.mjs';
import { CODEX_DEFAULT_BASE_URL, CODEX_RESET_CREDITS_PATH, buildCodexDirectHeaders, extractCodexAuthReadOnly,
  fetchCodexDirectUsage, isResetCardHeld, resetCardExpiresOf } from './codex-direct-usage.mjs';
import { parseResetCardExpiry } from '../agent-accounts/lib/accounts/codex-direct-usage.mjs';
import { redactText } from '../agent-accounts/lib/accounts/view.mjs';

// Ported from magpie internal/provider/codex_resets.go@3b7a657:ResetOutcome.Text
export function formatResetOutcomeText(outcome = {}) { switch (outcome.code) { case 'reset': return `${outcome.windows === 1 ? 1 : outcome.windows} window${outcome.windows === 1 ? '' : 's'} started again`; case 'nothing_to_reset': return 'nothing to reset — no window has been used, and the reset is kept'; case 'no_credit': return 'no reset left on the account'; case 'already_redeemed': case 'already_used': return 'that reset was already used'; case 'none_in_days': return 'no reset has the days left set for one used by itself, so none was used'; default: return outcome.code ?? ''; } }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:newRedeemID
export function newRedeemId() { return randomUUID(); }

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.first
const expiryOf = card => parseResetCardExpiry(card?.expiresAt ?? card?.until);
const availableCards = cards => cards.filter(card => typeof card?.id === 'string' && card.id &&
  (card.status === undefined || card.status === 'available'));

export function selectResetCard(cards = [], cardId = '') {
  const available = availableCards(cards);
  if (cardId) return available.find(card => card.id === cardId) ?? null;
  const expiryMs = card => Date.parse(expiryOf(card)) || Infinity;
  return available.sort((a, b) => expiryMs(a) - expiryMs(b))[0] ?? null;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:UseCodexResetCard
export async function previewCodexResetConsume({ cards = [], cardId, windows = [], user = null } = {}) {
  const describe = card => ({ id: redactText(card.id), expiresAt: expiryOf(card) });
  const card = cardId ? selectResetCard(cards, cardId) : null;
  return { dryRun: true, user: user?.includes?.('@') ? `${user[0]}***` : null,
    card: card ? { ...describe(card), until: card.until ?? expiryOf(card) } : null,
    cards: availableCards(cards).map(describe),
    windows: windows.map(window => ({ label: window.label ?? null, usedPercent: window.usedPercent ?? window.used ?? null })),
    message: cardId && !card ? 'Requested reset card is unavailable' : 'dry-run only; supply --card ID and --confirm to consume' };
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:consumeCodexReset
export async function postConsumeCodexReset({ baseUrl = CODEX_DEFAULT_BASE_URL, accessToken, accountId, creditId,
  env = process.env, actor, confirm = false, fetchImpl = globalThis.fetch, redeemId = newRedeemId() } = {}) {
  if (!actor) requireManualCodexCaller(env, 'Codex reset-card consume');
  if (confirm !== true) throw new Error('RESET_CONFIRM_REQUIRED');
  if (!accessToken || !creditId) throw new Error('RESET_AUTH_REQUIRED');
  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}${CODEX_RESET_CREDITS_PATH}/consume`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { ...buildCodexDirectHeaders(accessToken, accountId, { includeBeta: true }), 'Content-Type': 'application/json' },
    body: JSON.stringify({ credit_id: creditId, redeem_request_id: redeemId }),
  });
  if (!response.ok) throw new Error(`Codex reset: HTTP ${response.status}`);
  const wire = await response.json();
  if (!providerResetOutcomes.has(wire?.code)) throw new Error('Codex reset: unrecognized provider outcome');
  return { code: wire.code, windows: Number(wire.windows_reset) || 0 };
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexUserToken
async function resolveCodexResetAccountAuth({ codexHome, env = process.env, readAuth } = {}) { const home = resolveCodexHome({ codexHome, env }); assertNotSharedCodexHome(home, { env }); if (typeof readAuth !== 'function') throw new Error('RESET_AUTH_READER_REQUIRED'); const raw = await readAuth({ codexHome: home, env }); const parsed = parseCodexAuth(raw); const doc = JSON.parse(raw); return { ...parsed, accessToken: doc.tokens?.access_token ?? null }; }

export async function readCodexResetInput({ vault, account, env = process.env, fetchImpl, now, actor } = {}) {
  if (!actor) requireManualCodexCaller(env, 'Codex reset-card consume');
  const home = assertNotSharedCodexHome(vault.codexHome, { env });
  const raw = await vault.storage.readLiveAuth(home);
  if (!raw) throw new CodexVaultError('reset-auth-required', 'No active Codex login in the selected CODEX_HOME');
  const parsed = parseCodexAuth(raw);
  if (account !== undefined) {
    const saved = (await vault.listAccounts()).find(entry => entry.id === parsed.accountId);
    const candidates = [parsed.accountId, parsed.emailMasked, saved?.alias];
    if (!candidates.some(value => value?.toLowerCase() === account.trim().toLowerCase())) {
      throw new CodexVaultError('account-not-active', 'The requested account is not active in this CODEX_HOME');
    }
  }
  const auth = JSON.parse(raw);
  const usage = await fetchCodexDirectUsage({ auth, fetchImpl, now });
  if (!usage.ok) throw new CodexVaultError('reset-inventory-unavailable', `Codex reset card inventory unavailable (${usage.reason})`);
  const { accessToken, accountId, accountMasked } = extractCodexAuthReadOnly(auth);
  const { resetCards, windows } = usage.snapshot;
  if (!resetCards || (resetCards.availableCount > 0 && !resetCards.detailsAvailable)) {
    throw new CodexVaultError('reset-inventory-unavailable', 'Codex reset card details are unavailable');
  }
  return { accessToken, accountId, accountMasked, user: accountMasked ?? parsed.emailMasked, cards: resetCards.cards, windows };
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:spendCodexReset
export async function consumeCodexResetCard(input = {}, options = {}) {
  const env = options.env ?? process.env;
  const callerRole = options.actor?.callerRole ?? requireManualCodexCaller(env, 'Codex reset-card consume');
  if (options.confirm !== true) throw new Error('RESET_CONFIRM_REQUIRED');
  if (options.why && options.why !== 'hand') throw new Error('RESET_MANUAL_ONLY');
  const cardId = options.cardId ?? input.cardId;
  if (typeof cardId !== 'string' || !cardId.trim()) throw new CodexVaultError('invalid-arguments', 'Supply an explicit reset card ID');
  const card = selectResetCard(input.cards ?? [], cardId);
  const now = options.now ?? Date.now;
  const audit = { env, dir: options.auditDir ?? options.dir, now };
  const redeemId = newRedeemId();
  const row = { user: input.user ?? input.accountMasked, why: 'hand', requestId: redeemId,
    cardId: card?.id ?? opaqueTarget(cardId), expiresAt: expiryOf(card), callerRole,
    initiator: options.actor?.initiator, at: now() };
  if (!card) {
    await noteResetUsed({ ...row, code: 'failure' }, audit);
    return { code: 'no_credit', windows: 0 };
  }
  const auth = input.accessToken ? input : await resolveCodexResetAccountAuth(options);
  if (!auth.accessToken) throw new Error('RESET_AUTH_REQUIRED');
  const fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? CODEX_DEFAULT_BASE_URL;
  const accountId = auth.accountId ?? auth.accountID;
  row.user ??= auth.emailMasked;
  row.creditKey = opaqueTarget(JSON.stringify([accountId ?? row.user ?? null, card.id]));
  // Re-read the credit immediately before the irreversible POST. A stale card
  // must never cause another available credit to be consumed in its place.
  try {
    if (options.recheck !== false) {
      const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}${CODEX_RESET_CREDITS_PATH}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8_000),
        headers: buildCodexDirectHeaders(auth.accessToken, accountId, { includeBeta: true }),
      });
      if (!response.ok) throw new Error('RESET_CREDIT_UNAVAILABLE');
      const wire = await response.json();
      if (!isResetCardHeld(wire, card.id)) throw new Error('RESET_CREDIT_UNAVAILABLE');
      if (resetCardExpiresOf(wire, card.id) !== row.expiresAt) {
        throw new CodexVaultError('reset-credit-changed', 'The selected reset card changed before submission');
      }
    }
    if (row.expiresAt && Date.parse(row.expiresAt) <= now()) throw new Error('RESET_CREDIT_UNAVAILABLE');
    await noteResetUsed({ ...row, code: 'pending' }, audit);
  } catch (error) {
    await noteResetUsed({ ...row, code: 'failure' }, audit);
    if (error instanceof CodexVaultError) throw error;
    throw new CodexVaultError('reset-credit-unavailable', 'RESET_CREDIT_UNAVAILABLE');
  }
  let out;
  try {
    out = await postConsumeCodexReset({ fetchImpl, baseUrl, accessToken: auth.accessToken, accountId,
      creditId: card.id, env, actor: options.actor, confirm: true, redeemId });
  } catch {
    await noteResetUsed({ ...row, code: 'unknown' }, audit);
    throw new CodexVaultError('reset-outcome-unknown', 'Codex reset outcome is unknown. See reset card history.');
  }
  await noteResetUsed({ ...row, ...out }, audit);
  return out;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:UseCodexReset
