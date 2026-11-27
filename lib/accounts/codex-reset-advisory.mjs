// Ported from magpie internal/provider/codex_expiring.go@3b7a657:windowsUsed
export function hasWindowsUsed(windows = []) { return windows.some(window => !window?.aside && Number(window?.used ?? window?.usedPercent ?? 0) > 0); }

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

// Ported from magpie internal/provider/codex_autoreset.go@3b7a657:weekUsedUp
export function isWeekUsedUp(windows = []) { return windows.some(window => !window?.aside && Number(window?.usedPercent ?? window?.used ?? 0) >= 100 && /week/i.test(String(window?.label ?? window?.unit ?? 'week'))); }

// Ported from magpie internal/provider/codex_autoreset.go@3b7a657:ResetCredits.anyInDays
export function hasResetCardInDays(cards = [], now = new Date(), maxDays = 0) {
  return cards.some(card => {
    if (!card || card.until == null) return true;
    const days = (new Date(card.until).getTime() - new Date(now).getTime()) / 86_400_000;
    return Number.isFinite(days) && (maxDays <= 0 || days <= maxDays) && days >= 0;
  });
}

// Ported from magpie internal/provider/codex_expiring.go@3b7a657:resetRunsOut
export function evaluateExpiringResetAdvisory({ now = new Date(), expiresAt, windows = [], cardId = null, leadMinutes = 30 } = {}) {
  const at = computeResetAdvisoryTime(expiresAt, now, leadMinutes);
  const shouldAdvise = Boolean(at && hasWindowsUsed(windows) && new Date(now) >= new Date(at) && new Date(now) < new Date(expiresAt));
  return { shouldAdvise, reason: shouldAdvise ? 'expiring' : null, cardId, expiresAt: Number.isFinite(new Date(expiresAt).getTime()) ? new Date(expiresAt).toISOString() : null, suggestedCommand: shouldAdvise ? 'loom accounts codex reset-card consume --confirm' : null };
}

// Ported from magpie internal/gateway/codex_autoreset.go@3b7a657:resetBeforeCredits
export function shouldAdviseResetBeforeCredits({ windows = [], cards = [], now = new Date() } = {}) { return isWeekUsedUp(windows) && hasResetCardInDays(cards, now); }
