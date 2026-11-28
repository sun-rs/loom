// Ported from magpie internal/provider/codex_expiring.go@3b7a657:windowsUsed
export function hasWindowsUsed(windows = []) { return windows.some(window => !window?.aside && Number(window?.used ?? window?.usedPercent ?? 0) > 0); }
export const windowsUsed = hasWindowsUsed;

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetLead
export function resetLeadMinutes(value = 30) { return Number.isFinite(value) && value >= 0 ? value : 30; }

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:expiringResetSpent
export function computeResetAdvisoryTime(expiresAt, now = new Date(), leadMinutes = 30) {
  const expiry = new Date(expiresAt).getTime();
  const at = new Date(new Date(now).getTime() + 0);
  if (!Number.isFinite(expiry)) return null;
  const suggested = expiry - resetLeadMinutes(leadMinutes) * 60_000;
  return new Date(Math.max(at.getTime(), suggested)).toISOString();
}

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetExpiryNear
export function resetExpiryNear(leadMinutes = 30) { return Math.max(60, resetLeadMinutes(leadMinutes) + 30) * 60_000; }

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:expiringResetSpent
export function expiringResetSpent(expiresAt, now = new Date(), stopped = false, backAt = null, leadMinutes = 30) {
  const expiry = new Date(expiresAt).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(expiry) || !Number.isFinite(current) || expiry <= current) return null;
  let at = expiry - resetLeadMinutes(leadMinutes) * 60_000;
  const back = backAt == null ? NaN : new Date(backAt).getTime();
  if (at <= current || (stopped && (!Number.isFinite(back) || back >= at))) at = current;
  return new Date(at).toISOString();
}

// Ported from magpie internal/provider/codex_autoreset.go@3b7a657:weekUsedUp
export function isWeekUsedUp(windows = []) { return windows.some(window => !window?.aside && Number(window?.usedPercent ?? window?.used ?? 0) >= 100 && /week/i.test(String(window?.label ?? window?.unit ?? 'week'))); }

// Ported from magpie internal/provider/codex_autoreset.go@3b7a657:weekUsedUp
export function findWeekUsedUpResetAt(windows = [], now = new Date()) {
  const at = new Date(now).getTime();
  for (const window of windows) {
    const span = Number(window?.windowSeconds ?? window?.windowMinutes ?? 0);
    const weekly = /week/i.test(String(window?.label ?? window?.unit ?? '')) || span >= 86_400 * 7;
    const reset = new Date(window?.resetsAt ?? window?.resetAt ?? '').getTime();
    if (!window?.aside && weekly && Number(window?.usedPercent ?? window?.used ?? 0) >= 100 && Number.isFinite(reset) && reset > at) {
      return new Date(reset).toISOString();
    }
  }
  return null;
}
export const weekUsedUp = findWeekUsedUpResetAt;

// Ported from magpie internal/provider/codex_autoreset.go@3b7a657:ResetCredits.anyInDays
export function hasResetCardInDays(cards = [], now = new Date(), maxDays = 0) {
  return cards.some(card => {
    if (!card || card.until == null) return true;
    const days = (new Date(card.until).getTime() - new Date(now).getTime()) / 86_400_000;
    return Number.isFinite(days) && (maxDays <= 0 || days <= maxDays) && days >= 0;
  });
}

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetInDays
export function resetInDays(expiresAt, at = new Date(), maxDays = 0) {
  if (expiresAt == null) return maxDays <= 0;
  const days = (new Date(expiresAt).getTime() - new Date(at).getTime()) / 86_400_000;
  return Number.isFinite(days) && days >= 0 && (maxDays <= 0 || days <= maxDays);
}

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetRunsOut
export function resetRunsOut(windows = [], card, now = new Date(), leadMinutes = 30) {
  if (!card?.until || !hasWindowsUsed(windows)) return null;
  const at = expiringResetSpent(card.until, now, false, null, leadMinutes);
  return at ? new Date(card.until).toISOString() : null;
}

export function minTime(a, b) { return new Date(a).getTime() <= new Date(b).getTime() ? new Date(a).toISOString() : new Date(b).toISOString(); }

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:spendExpiringNow
export function spendExpiringNow(windows = [], cards = [], now = new Date(), leadMinutes = 30) {
  const card = [...cards].sort((a, b) => Date.parse(a?.until ?? '') - Date.parse(b?.until ?? ''))[0];
  if (!card || !hasWindowsUsed(windows) || !expiringResetSpent(card.until, now, false, null, leadMinutes)) return { cardId: null, ok: false };
  return { cardId: card.id ?? null, ok: true };
}

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetRunsOut
export function evaluateExpiringResetAdvisory({ now = new Date(), expiresAt, windows = [], cardId = null, leadMinutes = 30 } = {}) {
  const at = computeResetAdvisoryTime(expiresAt, now, leadMinutes);
  const shouldAdvise = Boolean(at && hasWindowsUsed(windows) && new Date(now) >= new Date(at) && new Date(now) < new Date(expiresAt));
  return { shouldAdvise, reason: shouldAdvise ? 'expiring' : null, cardId, expiresAt: Number.isFinite(new Date(expiresAt).getTime()) ? new Date(expiresAt).toISOString() : null, suggestedCommand: shouldAdvise ? 'loom accounts codex reset-card consume --confirm' : null };
}

// Ported from magpie internal/gateway/codex_autoreset.go@3b7a657:resetBeforeCredits
export function shouldAdviseResetBeforeCredits({ windows = [], cards = [], now = new Date() } = {}) { return isWeekUsedUp(windows) && hasResetCardInDays(cards, now); }
