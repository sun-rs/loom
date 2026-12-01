import { maskEmail } from './view.mjs';

const CODEX_WORKSPACE_PLANS = new Set([
  'free_workspace', 'team', 'self_serve_business_prolite', 'self_serve_business_usage_based',
  'business', 'ent26', 'enterprise_cbp_automation', 'enterprise_cbp_trial',
  'enterprise_cbp_usage_based', 'enterprise_cbp_view_only', 'enterprise',
  'hc', 'finserv', 'law', 'sci', 'education', 'edu', 'edu_plus', 'edu_pro', 'quorum', 'k12',
]);
// Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexReservePlans
const CODEX_RESERVE_PLANS = new Set(['team', 'self_serve_business_prolite']);
const CODEX_DIRECT_SOURCE = 'codex-wham-direct';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toIso(value) {
  if (value == null) return null;
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function titleCaseWords(raw) {
  return String(raw ?? '')
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

export function quotaDurationName(seconds) {
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    if (seconds % (24 * 60 * 60) === 0) return `${seconds / (24 * 60 * 60)} days`;
    if (seconds % (60 * 60) === 0) return `${seconds / (60 * 60)} hours`;
  }
  return 'Allowance';
}

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:compactNumber
export function compactNumber(n) {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n)) return String(Math.trunc(n));
  return n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

// Ported from magpie internal/provider/codex_limits.go@3b7a657:CodexGoesOnCredits
export function codexGoesOnCredits(has, unlimited, balance) {
  if (isObject(has)) {
    const c = isObject(has.credits) ? has.credits : has;
    return codexGoesOnCredits(
      Boolean(c.has_credits ?? c.hasCredits),
      Boolean(c.unlimited),
      c.balance,
    );
  }
  if (unlimited) return true;
  if (!has) return false;
  if (balance == null) return true;
  const raw = typeof balance === 'number' ? String(balance) : String(balance).trim();
  if (!raw) return true;
  const n = Number(raw);
  return !Number.isFinite(n) || n > 0;
}

/**
 * Normalize Codex plan_type to canonical slug and display label.
 * Ported from farion1231/cc-switch src-tauri/src/services/subscription.rs:896-930 (MIT).
 */
export function normalizeCodexPlan(planType) {
  if (typeof planType !== 'string') return { plan: null, planLabel: null };
  const plan = planType.trim().toLowerCase();
  if (!plan || plan === 'unknown') return { plan: null, planLabel: null };
  const known = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    prolite: 'Pro 100',
    pro: 'Pro',
    promax: 'Pro 500',
    team: 'Team',
    self_serve_business_usage_based: 'Business',
    self_serve_business_prolite: 'Business Premium',
    edu: 'Edu',
    edu_plus: 'Edu Plus',
    edu_pro: 'Edu Pro',
  };
  if (Object.hasOwn(known, plan)) return { plan, planLabel: known[plan] };
  if (plan === 'business' || plan === 'ent26' || plan.startsWith('enterprise')) {
    return { plan, planLabel: 'Enterprise' };
  }
  return { plan, planLabel: titleCaseWords(plan) };
}

/**
 * Parse paid add-on credits balance (distinct from rate-limit reset cards).
 * Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexWindowsLeft
 */
export function parseCodexCreditsBalance(credits) {
  if (!isObject(credits)) return null;
  const hasCredits = Boolean(credits.has_credits);
  const unlimited = Boolean(credits.unlimited);
  const overageLimitReached = Boolean(credits.overage_limit_reached);
  let balance = null;
  if (typeof credits.balance === 'number') {
    if (Number.isFinite(credits.balance)) balance = credits.balance;
  } else if (typeof credits.balance === 'string' && credits.balance.trim()) {
    const parsed = Number.parseFloat(credits.balance.trim());
    if (Number.isFinite(parsed)) balance = parsed;
  }
  return { hasCredits, unlimited, balance, overageLimitReached };
}

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexWindow.window
export function parseCodexWindow(raw, bucket, { observedAt, nowMs = Date.now() } = {}) {
  if (!isObject(raw)) return null;
  const used = typeof raw.used_percent === 'number' && Number.isFinite(raw.used_percent) &&
    raw.used_percent >= 0 && raw.used_percent <= 100
    ? raw.used_percent
    : null;
  const remaining = used == null ? null : Math.round((100 - used) * 100) / 100;
  const limitSecs = typeof raw.limit_window_seconds === 'number' &&
    Number.isFinite(raw.limit_window_seconds) && raw.limit_window_seconds > 0
    ? raw.limit_window_seconds
    : null;
  const windowMinutes = limitSecs == null ? null : Math.round(limitSecs / 60);
  let resetsAt = null;
  if (typeof raw.reset_at === 'number' && Number.isFinite(raw.reset_at) && raw.reset_at > 0) {
    resetsAt = toIso(raw.reset_at * 1000);
  } else if (typeof raw.reset_after_seconds === 'number' &&
    Number.isFinite(raw.reset_after_seconds) && raw.reset_after_seconds > 0) {
    resetsAt = toIso(nowMs + raw.reset_after_seconds * 1000);
  }
  const kind = windowMinutes === 300 ? '5h' : windowMinutes === 10080 ? 'weekly' : 'model';
  const label = kind === '5h' ? '5h' : kind === 'weekly' ? '周' : windowMinutes ? `${windowMinutes}m` : bucket;
  return {
    id: `codex/${bucket}`,
    bucket,
    name: quotaDurationName(limitSecs ?? 0),
    label,
    kind,
    model: null,
    usedPercent: used,
    remainingPercent: remaining,
    windowMinutes,
    resetsAt,
    source: CODEX_DIRECT_SOURCE,
    observedAt: observedAt ?? new Date(nowMs).toISOString(),
  };
}

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexAtLimit
export function codexAtLimit(data) {
  return data?.rate_limit?.allowed === false;
}

/**
 * Determine whether the Codex account is held at limit (read-only status).
 * Ported from magpie internal/provider/subscription_usage.go@3b7a657:codexHeld
 */
export function isCodexHeld(data, creditsBalance = parseCodexCreditsBalance(data?.credits)) {
  if (!codexAtLimit(data)) return false;
  if (creditsBalance && (creditsBalance.hasCredits || creditsBalance.unlimited)) return false;
  const spent = data?.spend_control?.reached === true;
  const reachedType = data?.rate_limit_reached_type?.type;
  const otherReason = typeof reachedType === 'string' && reachedType !== 'rate_limit_reached';
  const plan = typeof data?.plan_type === 'string' ? data.plan_type.trim().toLowerCase() : '';
  const workspace = CODEX_WORKSPACE_PLANS.has(plan) && !CODEX_RESERVE_PLANS.has(plan);
  const overageExplicitlyFalse = data?.credits?.overage_limit_reached === false;
  if (workspace && creditsBalance && overageExplicitlyFalse && !spent && !otherReason) {
    return false;
  }
  return true;
}
export const codexHeld = isCodexHeld;

// Ported from magpie internal/provider/codex_resets.go@3b7a657:sortResetCards
export function sortResetCards(cards) {
  if (!Array.isArray(cards)) return [];
  const timeOf = card => {
    const raw = card?.expiresAt ?? card?.until ?? null;
    if (raw == null) return Infinity;
    const ms = typeof raw === 'number' ? raw : Date.parse(raw);
    return Number.isFinite(ms) ? ms : Infinity;
  };
  return cards.sort((a, b) => timeOf(a) - timeOf(b));
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:ResetCredits.Words
export function formatResetCreditsWords(resets) {
  if (!isObject(resets)) return '0 resets';
  const plural = (c, unit) => (c === 1 ? `1 ${unit}` : `${c} ${unit}s`);
  if (!resets.byWindow) {
    return plural(Number(resets.count ?? resets.availableCount ?? 0), 'reset');
  }
  const out = [];
  if (resets.fiveHour > 0) out.push(plural(resets.fiveHour, 'five-hour reset'));
  if (resets.weekly > 0) out.push(plural(resets.weekly, 'weekly reset'));
  return out.join(' · ');
}
export const resetCreditsWords = formatResetCreditsWords;

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWireCredit.expires
export function parseResetCardExpiry(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// Ported from magpie internal/provider/codex_resets.go@3b7a657:codexResetCreditsWire.firstWhere
export function deriveResetCards({
  detailsPayload = null,
  detailsAvailable = false,
  fallbackAvailableCount = null,
  windows = [],
  nowMs = Date.now(),
} = {}) {
  let cards = [];
  let availableCount = 0;

  if (detailsAvailable && isObject(detailsPayload) && Array.isArray(detailsPayload.credits)) {
    const valid = [];
    for (const entry of detailsPayload.credits) {
      if (!isObject(entry) || entry.status !== 'available') continue;
      let expiresAt = null;
      if (entry.expires_at != null) {
        const parsed = Date.parse(entry.expires_at);
        if (Number.isFinite(parsed)) {
          if (parsed <= nowMs) continue; // expired
          expiresAt = new Date(parsed).toISOString();
        }
        // Unparseable expires_at is kept as non-expiring (cc-switch convention)
      }
      valid.push({
        id: typeof entry.id === 'string' ? entry.id : null,
        resetType: typeof entry.reset_type === 'string' ? entry.reset_type : null,
        status: 'available',
        grantedAt: toIso(entry.granted_at),
        expiresAt,
      });
    }
    cards = sortResetCards(valid);
    availableCount = cards.length;
  } else if (Number.isSafeInteger(fallbackAvailableCount) && fallbackAvailableCount >= 0) {
    availableCount = fallbackAvailableCount;
  }

  const hasUsedWindow = windows.some(w => typeof w?.usedPercent === 'number' && w.usedPercent > 0);
  let canUse = false;
  let reason = 'no-cards';
  if (availableCount > 0) {
    if (hasUsedWindow) {
      canUse = true;
      reason = 'available';
    } else if (windows.some(w => Number.isFinite(w?.usedPercent))) {
      canUse = false;
      reason = 'nothing-to-reset';
    } else {
      reason = 'usage-unavailable';
    }
  }

  return {
    availableCount,
    canUse,
    reason,
    nextExpiresAt: cards[0]?.expiresAt ?? null,
    detailsAvailable: Boolean(detailsAvailable),
    cards,
  };
}

export function codexElapsed(windows, nowMs = Date.now()) {
  if (!Array.isArray(windows)) return [];
  return windows.map(w => {
    if (!isObject(w) || !w.resetsAt) return w;
    const resetMs = Date.parse(w.resetsAt);
    if (!Number.isFinite(resetMs) || nowMs < resetMs) return w;
    return {
      ...w,
      ...(Object.hasOwn(w, 'usedPercent') && { usedPercent: 0 }),
      ...(Object.hasOwn(w, 'remainingPercent') && { remainingPercent: 100 }),
      ...(Object.hasOwn(w, 'used') && { used: 0 }),
      resetsAt: null,
    };
  });
}
export const elapsedWindows = codexElapsed;

// Ported from magpie internal/provider/subscription_usage.go@3b7a657:chatgptUntil
export function parseCodexDirectUsage(data, { details, nowMs, email, expiresAt }) {
  if (!isObject(data) || !isObject(data.rate_limit)) return null;
  const observedAt = new Date(nowMs).toISOString();
  const windows = [
    parseCodexWindow(data.rate_limit.primary_window, 'primary', { observedAt, nowMs }),
    parseCodexWindow(data.rate_limit.secondary_window, 'secondary', { observedAt, nowMs }),
  ].filter(Boolean);
  const { plan, planLabel } = normalizeCodexPlan(data.plan_type);
  const count = data.rate_limit_reset_credits?.available_count;
  const hasCount = Number.isSafeInteger(count) && count >= 0;
  const detailsAvailable = Array.isArray(details?.credits);
  const resetCards = hasCount || detailsAvailable
    ? deriveResetCards({ detailsPayload: details, detailsAvailable, fallbackAvailableCount: count, windows, nowMs })
    : null;
  return (windows.length ? windows : [{}]).map(window => ({
    cli: 'codex', source: 'codex-wham-direct', observed_at: observedAt, active: true,
    masked_account: maskEmail(email), plan: planLabel ?? plan, expires_at: expiresAt,
    reset_credits: resetCards?.availableCount ?? null, reset_cards: resetCards,
    credits_balance: parseCodexCreditsBalance(data.credits), token_status: 'valid',
    limit_id: window.bucket ? 'codex' : null, bucket: window.bucket, scope: 'account',
    used_percent: window.usedPercent, window_minutes: window.windowMinutes, resets_at: window.resetsAt,
  }));
}
