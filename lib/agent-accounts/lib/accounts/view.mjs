import { apiKeyFailureStatus, apiKeyRegion, apiKeySources, maskedApiKey, normalizeApiKeyBalances } from './api-key.mjs';

export const REQUIRED_CLIS = Object.freeze(['codex', 'claude', 'agy', 'opencode']);
export const ACCOUNT_STALE_MS = 7_200_000;
const BALANCE_STALE_MS = 1_800_000;

const MINUTE_MS = 60_000;
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/g;
const EMAIL_INLINE = /[^\s@<>()[\],:;"]+@([a-z0-9.-]+\.[a-z]{2,})/gi;
const EMAIL_EXACT = /^([^\s@<>()[\],:;"]+)@([a-z\d.-]+\.[a-z]{2,})$/i;
const DISPLAY_EMAIL = /^[a-z\d.!#$%&'+/=?^_`{|}~-]+@[a-z\d.-]+\.[a-z]{2,}$/i;

export const displayEmail = value => typeof value === 'string' && value === value.trim() && DISPLAY_EMAIL.test(value) ? value : null;
export const isMagpieAccountRef = value => typeof value === 'string' && /^magpie-[a-f\d]+$/i.test(value);

const parseTime = value => typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
const toIso = value => {
  const ms = parseTime(value);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
};

export function redactText(value) {
  return String(value ?? '')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[redacted]')
    .replace(/\bsk-[\w-]{8,}\b/g, '[redacted]')
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, '[redacted]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(CONTROL_CHARS, ' ')
    .replace(EMAIL_INLINE, (email, domain) => email[0] + '***@' + domain);
}

export function maskEmail(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(CONTROL_CHARS, ' ').trim();
  const match = EMAIL_EXACT.exec(cleaned);
  if (!match) return null;
  return match[1][0] + '***@' + match[2];
}

const maskAccount = (cli, value) => Object.hasOwn(apiKeySources, cli) ? maskedApiKey(value) : maskEmail(value);

export function normalizeResetCards(value) {
  if (!Number.isSafeInteger(value?.availableCount) || value.availableCount < 0) return null;
  return {
    availableCount: value.availableCount,
    canUse: Boolean(value.canUse),
    reason: typeof value.reason === 'string' ? redactText(value.reason) : 'unknown',
    nextExpiresAt: toIso(value.nextExpiresAt),
    ...(typeof value.detailsAvailable === 'boolean' && { detailsAvailable: value.detailsAvailable }),
    cards: Array.isArray(value.cards) ? value.cards.map(card => ({
      id: typeof card?.id === 'string' ? redactText(card.id) : null,
      resetType: typeof card?.resetType === 'string' ? redactText(card.resetType) : null,
      status: typeof card?.status === 'string' ? redactText(card.status) : 'available',
      grantedAt: toIso(card?.grantedAt),
      expiresAt: toIso(card?.expiresAt),
    })) : [],
  };
}

export function formatAgyPlanTier(value) {
  if (typeof value !== 'string') return null;
  const raw = redactText(value).trim();
  if (!raw || raw.toLowerCase() === 'unknown') return null;
  const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
  const known = {
    google_ai_ultra: 'Google AI Ultra',
    google_ai_pro: 'Google AI Pro',
    google_ai_plus: 'Google AI Plus',
    google_ai_standard: 'Google AI Standard',
    google_ai_free: 'Free',
    free: 'Free',
  };
  if (Object.hasOwn(known, key)) return known[key];
  if (/[_-]/.test(raw)) {
    return raw
      .split(/[_\-\s]+/)
      .filter(Boolean)
      .map(word => word.toLowerCase() === 'ai' ? 'AI' : word[0].toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }
  return raw;
}

export function ageLabel(ms) {
  if (!Number.isFinite(ms)) return null;
  const clamped = Math.max(0, ms);
  if (clamped >= 60 * MINUTE_MS) return Math.floor(clamped / (60 * MINUTE_MS)) + ' 小时';
  if (clamped >= MINUTE_MS) return Math.floor(clamped / MINUTE_MS) + ' 分钟';
  return Math.floor(clamped / 1000) + ' 秒';
}

export function formatCountdown(ms) {
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return '已到期';
  const total = Math.ceil(ms / MINUTE_MS);
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const minutes = total % 60;
  return [days && days + 'd', hours && hours + 'h', minutes && minutes + 'm'].filter(Boolean).join(' ') || '1m';
}

export function outcomeReasonText(item) {
  if (!item || typeof item !== 'object') return null;
  const { status, reason, version, cliVersion, versionStatus } = item;
  if (reason === 'unverified-version' || versionStatus === 'unverified') {
    if (item.cli === 'kimi-code' || item.source === apiKeySources['kimi-code']) return 'Kimi Code 用量接口未经验证';
    return ['unverified version', cliVersion ?? version].filter(Boolean).join(' ');
  }
  if (reason === 'unsupported-version-shape') {
    return ['该版本暂不支持解析', cliVersion ?? version].filter(Boolean).join(' ');
  }
  if (reason === 'billed-usage-detected') return '检测到计费，已停止刷新';
  if (reason === 'account-mismatch') return '账号错配';
  if (reason === 'invalid-account-directory') return 'Claude 槽位目录不可访问';
  if (reason === 'usage-unavailable') return '用量不可用';
  if (reason === 'no-credentials') return '未配置 API 密钥';
  if (reason === 'invalid-region') return '地区配置无效';
  if (reason === 'api-auth-failed') return 'API 鉴权失败';
  if (reason === 'invalid-response') return 'API 响应格式无效';
  if (reason === 'dedicated-auth-unavailable') return '专用 Codex 登录不可读';
  if (reason === 'access-token-expired') return 'Codex 访问令牌已过期';
  return {
    'not-signed-in': '未登录',
    unsupported: '暂不支持',
    timeout: '刷新超时',
    error: '刷新失败',
    cooldown: '刷新冷却中',
    'quota-wait': 'quota-wait',
    'auth-expired': 'auth-expired',
  }[status] ?? null;
}

function makeTimeFormatters(at, timeZone) {
  const stamp = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const calendar = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
  const localTime = value => stamp.format(value);
  const localDate = value => {
    const { year, month, day } = Object.fromEntries(calendar.formatToParts(value).map(({ type, value: part }) => [type, part]));
    return year + '-' + month + '-' + day;
  };
  const today = localDate(at);
  const resetAbsolute = value => {
    const day = localDate(value);
    const time = localTime(value);
    return day === today ? time : day.slice(-5) + ' ' + time;
  };
  const observedAbsolute = value => localDate(value) + ' ' + localTime(value);
  return { localTime, localDate, resetAbsolute, observedAbsolute };
}

function cleanAlias(value) {
  if (typeof value !== 'string') return null;
  const trimmed = redactText(value).trim();
  return trimmed || null;
}

function resolveAlias(cli, accountMasked, account, aliases, singleAccountForCli) {
  const direct = cleanAlias(account?.alias);
  if (direct) return direct;
  if (!aliases || typeof aliases !== 'object') return null;
  const candidates = [];
  if (accountMasked) {
    candidates.push(`${cli}:${accountMasked}`, `${cli}:${accountMasked.toLowerCase()}`, accountMasked, accountMasked.toLowerCase());
  }
  if (account?.id) candidates.push(`${cli}:${account.id}`, account.id);
  if (singleAccountForCli) candidates.push(cli);
  for (const candidate of candidates) {
    if (Object.hasOwn(aliases, candidate)) {
      const found = cleanAlias(aliases[candidate]);
      if (found) return found;
    }
  }
  return null;
}

function normalizeInputDocument(input) {
  if (Array.isArray(input)) {
    return {
      accounts: input.map(row => row?.windows ? row : ({
        cli: row?.cli,
        plan: row?.plan ?? null,
        alias: row?.alias ?? null,
        accountMasked: row?.accountMasked ?? row?.masked_account ?? null,
        active: row?.active ?? null,
        windows: [{
          id: row?.id ?? row?.bucket ?? row?.limit_id ?? 'quota',
          label: row?.label ?? row?.bucket ?? '额度',
          kind: row?.kind ?? 'model',
          model: row?.model ?? null,
          usedPercent: row?.usedPercent ?? row?.used_percent ?? null,
          windowMinutes: row?.windowMinutes ?? row?.window_minutes ?? null,
          resetsAt: row?.resetsAt ?? row?.resets_at ?? null,
          stale: row?.stale,
          observedAt: row?.observedAt ?? row?.observed_at ?? null,
          source: row?.source ?? null,
        }],
      })),
    };
  }
  return input && typeof input === 'object' ? input : {};
}

function latestObservedMs(account) {
  const times = [
    parseTime(account?.observedAt),
    parseTime(account?.resetCreditsEvidence?.observedAt),
    parseTime(account?.expiresAtEvidence?.observedAt),
    ...(Array.isArray(account?.windows) ? account.windows.map(w => parseTime(w?.observedAt)) : []),
  ].filter(Number.isFinite);
  return times.length ? Math.max(...times) : -Infinity;
}

function windowCanonicalKey(window) {
  const model = typeof window.model === 'string' && window.model.trim() ? window.model.trim().toLowerCase() : null;
  const kind = typeof window.kind === 'string' && window.kind.trim() ? window.kind.trim().toLowerCase() : null;
  const mins = Number.isSafeInteger(window.windowMinutes) && window.windowMinutes > 0 ? window.windowMinutes : null;
  const label = typeof window.label === 'string' && window.label.trim() ? window.label.trim().toLowerCase() : null;
  const id = typeof window.id === 'string' && window.id.trim() ? window.id.trim().toLowerCase() : null;
  if (model) {
    const durationKey = mins === 300 || kind === '5h' ? '5h' : mins === 10080 || kind === 'weekly' ? 'weekly' : mins ? `${mins}m` : label || id || 'quota';
    return `model:${model}:${durationKey}`;
  }
  if (kind === '5h' || mins === 300) return 'kind:5h';
  if (kind === 'weekly' || mins === 10080) return 'kind:weekly';
  return `id:${id || label || 'quota'}`;
}

function pickBetterWindow(incoming, existing) {
  if (!existing) return incoming;
  const isIncident = w => w?.status === 'quota-wait' || w?.status === 'auth-expired';
  if (isIncident(existing) && !isIncident(incoming)) return existing;
  if (isIncident(incoming) && !isIncident(existing)) return incoming;
  const inReset = parseTime(incoming.resetsAt);
  const exReset = parseTime(existing.resetsAt);
  const inUsed = Number.isFinite(incoming.usedPercent) && incoming.usedPercent >= 0 && incoming.usedPercent <= 100;
  const exUsed = Number.isFinite(existing.usedPercent) && existing.usedPercent >= 0 && existing.usedPercent <= 100;
  if (!inUsed && exUsed && !incoming.status) return existing;
  if (inUsed && !exUsed && !existing.status) return incoming;
  if (Number.isFinite(inReset) && Number.isFinite(exReset) && inReset !== exReset) {
    return inReset > exReset ? incoming : existing;
  }
  const inObs = parseTime(incoming.observedAt);
  const exObs = parseTime(existing.observedAt);
  if (Number.isFinite(inObs) && Number.isFinite(exObs)) {
    return inObs >= exObs ? incoming : existing;
  }
  if (Number.isFinite(inObs)) return incoming;
  return existing;
}

const diagnosticFields = ['cli', 'status', 'reason', 'cliVersion', 'version', 'source', 'observedAt'];
const outcomeFields = ['accountRef', 'cli', 'status', 'reason', 'version', 'versionStatus', 'source', 'retryAt', 'haltedAt'];
const safeProperties = (input, keys) => Object.fromEntries(keys.flatMap(name => {
  const value = input?.[name];
  if (value === null || Number.isFinite(value)) return [[name, value]];
  return typeof value === 'string' ? [[name, redactText(value)]] : [];
}));
const safeEvidence = value => value && { source: redactText(value.source), observedAt: toIso(value.observedAt) };

function mergeDiagnostics(lists) {
  const map = new Map();
  for (const item of lists.flat().filter(Boolean).map(value => safeProperties(value, diagnosticFields))) {
    const key = JSON.stringify([item.cli, item.status, item.reason, item.cliVersion ?? item.version, item.source]);
    const prev = map.get(key);
    if (!prev || parseTime(item.observedAt) >= parseTime(prev.observedAt)) map.set(key, item);
  }
  return [...map.values()];
}

function enrichWindow(raw, at, staleMs, fmt) {
  const usedRaw = raw.usedPercent ?? raw.used_percent;
  const usedPercent = Number.isFinite(usedRaw) && usedRaw >= 0 && usedRaw <= 100 ? usedRaw : null;
  const remainingPercent = usedPercent == null ? null : Math.round((100 - usedPercent) * 100) / 100;
  const resetsAt = toIso(raw.resetsAt ?? raw.resets_at);
  const observedAt = toIso(raw.observedAt ?? raw.observed_at);
  const resetMs = parseTime(resetsAt);
  const observedMs = parseTime(observedAt);
  const stale = raw.stale === true || (!raw.status && ((Number.isFinite(observedMs) && at - observedMs > staleMs) || (Number.isFinite(resetMs) && resetMs <= at)));
  const windowMinutes = Number.isSafeInteger(raw.windowMinutes ?? raw.window_minutes) && (raw.windowMinutes ?? raw.window_minutes) > 0
    ? (raw.windowMinutes ?? raw.window_minutes)
    : null;
  const label = redactText(raw.label || raw.model || raw.kind || raw.id || '额度').trim() || '额度';
  const source = typeof raw.source === 'string' && raw.source.trim() ? redactText(raw.source).trim() : null;
  const unknownReason = usedPercent == null ?
    (raw.source === apiKeySources['kimi-code'] ? '用量不可用' : outcomeReasonText(raw) ?? '用量不可用') : null;
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? redactText(raw.id).trim() : redactText(windowCanonicalKey(raw)),
    label,
    kind: (['5h', 'weekly', 'model'].includes(raw.kind) && raw.kind) || (windowMinutes === 300 ? '5h' : windowMinutes === 10080 ? 'weekly' : 'model'),
    model: typeof raw.model === 'string' && raw.model.trim() ? redactText(raw.model).trim() : null,
    usedPercent,
    remainingPercent,
    windowMinutes,
    resetsAt,
    resetAbsolute: Number.isFinite(resetMs) ? fmt.resetAbsolute(resetMs) : null,
    resetCountdown: Number.isFinite(resetMs) ? formatCountdown(resetMs - at) : null,
    source,
    observedAt,
    observedAbsolute: Number.isFinite(observedMs) ? fmt.observedAbsolute(observedMs) : null,
    stale,
    staleAgeLabel: stale && Number.isFinite(observedMs) ? ageLabel(at - observedMs) + '前' : null,
    ...(unknownReason && { unknownReason }),
    ...(raw.status && { status: redactText(raw.status) }),
    ...(raw.versionStatus === 'unverified' && { versionStatus: 'unverified', ...(raw.cliVersion && { cliVersion: redactText(raw.cliVersion) }) }),
  };
}

function mergeGroup(cli, entries, { at, staleMs, fmt, cliOutcome, cliDiagnostics, snapshotUnavailable, aliases, singleAccountForCli, includeCodexEmail }) {
  const sorted = [...entries].sort((a, b) => latestObservedMs(b) - latestObservedMs(a));
  const codexText = includeCodexEmail && cli === 'codex';
  const accountEmail = codexText && sorted.map(row => displayEmail(row.accountEmail)).find(Boolean);
  const accountRef = cli === 'claude' ? sorted.map(row => row.accountRef).find(validAccountRef) : undefined;
  const accountMasked = sorted.map(e => maskAccount(cli, e.accountMasked ?? e.masked_account)).find(Boolean) ?? null;
  const alias = sorted.map(e => resolveAlias(cli, accountMasked, e, aliases, singleAccountForCli)).find(Boolean)
    ?? resolveAlias(cli, accountMasked, null, aliases, singleAccountForCli)
    ?? null;
  const displayAlias = codexText && isMagpieAccountRef(alias) ? null : alias;
  const plan = sorted.map(e => {
    const rawPlan = e.plan ?? e.plan_tier ?? e.planTier;
    return typeof rawPlan === 'string' && rawPlan.trim() && rawPlan.trim().toLowerCase() !== 'unknown'
      ? redactText(rawPlan).trim()
      : null;
  }).find(Boolean) ?? null;

  let active = null;
  for (const e of sorted) {
    if (typeof e.active === 'boolean') {
      active = e.active;
      if (active) break;
    }
  }
  active = sorted.find(e => typeof e.vaultActive === 'boolean')?.vaultActive ?? active;

  const resetCards = sorted.map(e => normalizeResetCards(e.resetCards)).find(Boolean) ?? null;

  let creditsBalance = null;
  for (const e of sorted) {
    if (e.creditsBalance && typeof e.creditsBalance === 'object') {
      creditsBalance = {
        hasCredits: Boolean(e.creditsBalance.hasCredits),
        unlimited: Boolean(e.creditsBalance.unlimited),
        balance: typeof e.creditsBalance.balance === 'number' && Number.isFinite(e.creditsBalance.balance)
          ? e.creditsBalance.balance
          : null,
        overageLimitReached: Boolean(e.creditsBalance.overageLimitReached),
      };
      break;
    }
  }

  const tokenStatuses = sorted.map(e => typeof e.tokenStatus === 'string' && e.tokenStatus.trim() ? e.tokenStatus.trim() : null).filter(Boolean);
  const tokenStatus = tokenStatuses.includes('access-token-expired') || cliOutcome?.reason === 'access-token-expired' ||
    sorted.some(entry => entry.diagnostics?.some(diag => diag.reason === 'access-token-expired'))
    ? 'access-token-expired'
    : tokenStatuses[0] ?? null;

  let resetCredits = null;
  let resetCreditsEvidence;
  let bestCreditsObs = -Infinity;
  for (const e of sorted) {
    if (Number.isSafeInteger(e.resetCredits) && e.resetCredits >= 0) {
      const obs = parseTime(e.resetCreditsEvidence?.observedAt) || latestObservedMs(e);
      if (resetCredits === null || obs > bestCreditsObs) {
        resetCredits = e.resetCredits;
        resetCreditsEvidence = safeEvidence(e.resetCreditsEvidence);
        bestCreditsObs = obs;
      }
    }
  }
  if (resetCredits === null && resetCards) {
    resetCredits = resetCards.availableCount;
  }

  let expiresAt = null;
  let expiresAtEvidence;
  let bestExpiryObs = -Infinity;
  for (const e of sorted) {
    const iso = toIso(e.expiresAt);
    if (iso) {
      const obs = parseTime(e.expiresAtEvidence?.observedAt) || latestObservedMs(e);
      if (expiresAt === null || obs > bestExpiryObs) {
        expiresAt = iso;
        expiresAtEvidence = safeEvidence(e.expiresAtEvidence);
        bestExpiryObs = obs;
      }
    }
  }

  const statuses = sorted.map(e => e.status).filter(status => typeof status === 'string').map(redactText);
  const status = statuses.includes('auth-expired') ? 'auth-expired'
    : statuses.includes('quota-wait') ? 'quota-wait'
    : statuses[0] ?? (cliOutcome?.status && cliOutcome.status !== 'ok' ? cliOutcome.status : null);

  const windowMap = new Map();
  for (const entry of entries) {
    for (const rawWin of entry.windows ?? []) {
      if (!rawWin || typeof rawWin !== 'object') continue;
      const wKey = windowCanonicalKey(rawWin);
      windowMap.set(wKey, pickBetterWindow(rawWin, windowMap.get(wKey)));
    }
  }
  const windows = [...windowMap.values()].map(win => enrichWindow(win, at, staleMs, fmt));

  const diagnostics = mergeDiagnostics([
    ...entries.map(e => e.diagnostics ?? []),
    cliDiagnostics ?? [],
  ]);

  const apiKeyProvider = Object.hasOwn(apiKeySources, cli);
  const balanceSample = apiKeyProvider && sorted.find(e => typeof e.available === 'boolean');
  const balances = (normalizeApiKeyBalances(cli, balanceSample?.balances) ?? []).map((balance, index) => {
    const observedAt = toIso(balanceSample.balances[index].observedAt ?? balanceSample.observedAt);
    return { ...balance, source: apiKeySources[cli], observedAt, stale: at - parseTime(observedAt) > BALANCE_STALE_MS };
  });
  const newestFailure = apiKeyProvider && diagnostics.filter(item => apiKeyFailureStatus(item.reason))
    .sort((a, b) => parseTime(b.observedAt) - parseTime(a.observedAt))[0];
  const outcomeReason = outcomeReasonText(newestFailure || cliOutcome) ?? diagnostics.map(outcomeReasonText).find(Boolean) ?? outcomeReasonText({ status });
  const hasUsage = apiKeyProvider ? windows.some(window => window.usedPercent != null) || Boolean(balanceSample) : windows.length > 0;
  const unknownReason = hasUsage
    ? null
    : (outcomeReason ?? (snapshotUnavailable ? '快照不可读' : '无快照'));

  const displayName = displayAlias ?? accountRef ?? accountMasked ?? (unknownReason ? `未知（${unknownReason}）` : 'CLI 未提供账号（可设别名）');
  const formattedPlan = plan ? (cli === 'agy' ? (formatAgyPlanTier(plan) ?? plan) : plan) : null;
  const planDisplay = formattedPlan ?? (unknownReason ? `未知（${unknownReason}）` : 'CLI 未提供套餐');

  const newestWin = windows.reduce((best, win) => {
    if (!best) return win;
    return parseTime(win.observedAt) > parseTime(best.observedAt) ? win : best;
  }, null);
  const newestDiag = diagnostics.reduce((best, item) => {
    if (!best) return item;
    return parseTime(item.observedAt) > parseTime(best.observedAt) ? item : best;
  }, null);

  const source = newestWin?.source ?? (balanceSample ? apiKeySources[cli] : null) ?? resetCreditsEvidence?.source ?? newestDiag?.source ?? null;
  const observedAt = newestWin?.observedAt ?? toIso(balanceSample?.observedAt ?? resetCreditsEvidence?.observedAt ?? newestDiag?.observedAt);
  const unknownFields = {};
  if (cli === 'codex') {
    const missing = outcomeReason ?? '快照未提供此项';
    for (const kind of ['5h', 'weekly']) {
      const window = windows.find(row => row.kind === kind);
      if (window?.usedPercent == null) unknownFields[kind] = window?.unknownReason ?? missing;
      if (window && !window.resetsAt) unknownFields[`${kind}ResetAt`] = missing;
    }
    if (resetCredits === null) unknownFields.resetCards = missing;
    else if (resetCredits > 0 && (!resetCards?.cards.length || resetCards.cards.some(card => !card.expiresAt))) {
      unknownFields.cardExpiry = '快照未提供每张卡的到期时间';
    }
    if (!accountMasked) unknownFields.account = missing;
    if (!plan) unknownFields.plan = missing;
  }
  const observedMs = parseTime(observedAt);

  const upcomingResets = windows.map(w => parseTime(w.resetsAt)).filter(ms => Number.isFinite(ms) && ms > at);
  const nextResetMs = upcomingResets.length ? Math.min(...upcomingResets) : NaN;
  const stale = balanceSample ? at - observedMs > BALANCE_STALE_MS : windows.length > 0 && windows.every(w => w.stale);

  return {
    cli,
    ...(accountRef && { accountRef }),
    alias: displayAlias,
    accountMasked,
    ...(accountEmail && { accountEmail }),
    displayName,
    plan,
    planDisplay,
    active,
    resetCredits,
    ...(resetCreditsEvidence && { resetCreditsEvidence }),
    ...(resetCards && { resetCards }),
    ...(creditsBalance && { creditsBalance }),
    ...(tokenStatus && { tokenStatus }),
    expiresAt,
    ...(expiresAt && { expired: parseTime(expiresAt) <= at }),
    ...((cliOutcome?.reason === 'account-mismatch' || diagnostics.some(diag => diag.reason === 'account-mismatch')) && { accountMismatch: true }),
    ...((cliOutcome?.versionStatus === 'unverified' || diagnostics.some(diag => diag.reason === 'unverified-version') ||
      windows.some(window => window.versionStatus === 'unverified')) && { versionStatus: 'unverified' }),
    ...(expiresAtEvidence && { expiresAtEvidence }),
    ...((newestFailure || status) && { status: newestFailure?.status ?? status }),
    ...(apiKeyProvider && {
      kind: cli === 'kimi-code' ? 'subscription' : 'api-key',
      available: balanceSample?.available ?? null,
      region: apiKeyRegion(balanceSample?.region),
      balances,
      ...(cli === 'kimi-code' && { versionVerified: false }),
    }),
    unknownReason,
    ...(Object.keys(unknownFields).length && { unknownFields }),
    source,
    observedAt,
    observedAbsolute: Number.isFinite(observedMs) ? fmt.observedAbsolute(observedMs) : null,
    nextResetAt: Number.isFinite(nextResetMs) ? new Date(nextResetMs).toISOString() : null,
    nextResetAbsolute: Number.isFinite(nextResetMs) ? fmt.resetAbsolute(nextResetMs) : null,
    nextResetCountdown: Number.isFinite(nextResetMs) ? formatCountdown(nextResetMs - at) : null,
    stale,
    windows,
    ...(diagnostics.length && { diagnostics }),
  };
}

const validAccountRef = value => typeof value === 'string' && /^[a-z\d][a-z\d_.:-]{0,127}$/i.test(value);

export function buildAccountsView(input, { now = Date.now, timeZone, staleMs = ACCOUNT_STALE_MS, aliases, includeCodexEmail = false } = {}) {
  const doc = normalizeInputDocument(input);
  const at = typeof now === 'function' ? now() : now;
  const fmt = makeTimeFormatters(at, timeZone);
  const mergedAliases = { ...(doc.aliases && typeof doc.aliases === 'object' ? doc.aliases : {}), ...(aliases && typeof aliases === 'object' ? aliases : {}) };

  const safeOutcomes = {};
  const outcomesByCli = new Map();
  const claudeOutcomes = new Map();
  for (const [name, result] of Object.entries(doc.outcomes ?? {})) {
    const cli = String(result?.cli ?? name.split(':', 1)[0]).trim().toLowerCase();
    if (!REQUIRED_CLIS.includes(cli) && !Object.hasOwn(apiKeySources, cli)) continue;
    const safe = { ...safeProperties(result, outcomeFields), cli };
    if (cli === 'claude' && validAccountRef(safe.accountRef) && name === cli + ':' + safe.accountRef) {
      safeOutcomes[name] = safe;
      claudeOutcomes.set(safe.accountRef, safe);
      continue;
    }
    delete safe.accountRef;
    const index = Object.keys(safeOutcomes).filter(key => key === cli || key.startsWith(cli + ':')).length;
    safeOutcomes[index ? cli + ':' + (index + 1) : cli] = safe;
    if (!outcomesByCli.has(cli)) outcomesByCli.set(cli, safe);
  }

  const diagnosticsByCli = new Map();
  for (const diag of doc.diagnostics ?? []) {
    const cli = String(diag?.cli ?? '').trim().toLowerCase();
    if (!REQUIRED_CLIS.includes(cli) && !Object.hasOwn(apiKeySources, cli)) continue;
    if (!diagnosticsByCli.has(cli)) diagnosticsByCli.set(cli, []);
    diagnosticsByCli.get(cli).push(diag);
  }

  const entriesByCli = new Map();
  const extraClis = [];
  for (const raw of doc.accounts ?? []) {
    const cli = String(raw?.cli ?? '').trim().toLowerCase();
    if (!REQUIRED_CLIS.includes(cli) && !Object.hasOwn(apiKeySources, cli)) continue;
    if (!entriesByCli.has(cli)) {
      entriesByCli.set(cli, []);
    }
    entriesByCli.get(cli).push(raw);
  }
  for (const accountRef of claudeOutcomes.keys()) {
    const entries = entriesByCli.get('claude') ?? [];
    if (!entries.some(row => row.accountRef === accountRef)) entries.push({ cli: 'claude', accountRef });
    entriesByCli.set('claude', entries);
  }
  for (const cli of Object.keys(apiKeySources)) {
    if (entriesByCli.has(cli) || outcomesByCli.has(cli) || diagnosticsByCli.has(cli)) extraClis.push(cli);
  }

  const orderedClis = [...REQUIRED_CLIS, ...extraClis];
  const accounts = [];

  for (const cli of orderedClis) {
    const rawEntries = entriesByCli.get(cli) ?? [];
    const cliOutcome = outcomesByCli.get(cli);
    const cliDiagnostics = diagnosticsByCli.get(cli) ?? [];

    if (!rawEntries.length) {
      accounts.push(mergeGroup(cli, [], {
        at, staleMs, fmt, cliOutcome, cliDiagnostics,
        snapshotUnavailable: Boolean(doc.snapshotUnavailable),
        aliases: mergedAliases,
        singleAccountForCli: true,
        includeCodexEmail,
      }));
      continue;
    }

    const identifiedGroups = new Map();
    const anonymous = [];
    for (const [index, entry] of rawEntries.entries()) {
      const masked = maskAccount(cli, entry.accountMasked ?? entry.masked_account);
      const alias = resolveAlias(cli, masked, entry, mergedAliases, false);
      const codexId = includeCodexEmail && cli === 'codex' && typeof entry.id === 'string' && entry.id;
      const canonicalKey = cli === 'claude' && validAccountRef(entry.accountRef) ? 'ref:' + entry.accountRef :
        codexId ? 'id:' + codexId :
        Array.isArray(doc.snapshots) || (includeCodexEmail && cli === 'codex' && entry.accountEmail) ? String(index) :
        masked && Object.hasOwn(apiKeySources, cli) ? `key:${masked}` :
        alias ? `alias:${alias.toLowerCase()}` : masked ? `email:${masked.toLowerCase()}` : null;
      if (canonicalKey) {
        if (!identifiedGroups.has(canonicalKey)) identifiedGroups.set(canonicalKey, []);
        identifiedGroups.get(canonicalKey).push(entry);
      } else {
        anonymous.push(entry);
      }
    }

    if (anonymous.length) {
      if (identifiedGroups.size === 1) {
        const onlyKey = identifiedGroups.keys().next().value;
        identifiedGroups.get(onlyKey).push(...anonymous);
      } else if (identifiedGroups.size === 0) {
        identifiedGroups.set('default', anonymous);
      } else {
        const activeKeys = [...identifiedGroups.entries()]
          .filter(([, group]) => group.some(e => e.active === true))
          .map(([k]) => k);
        if (activeKeys.length === 1) {
          identifiedGroups.get(activeKeys[0]).push(...anonymous);
        } else {
          identifiedGroups.set('anonymous', anonymous);
        }
      }
    }

    const singleAccountForCli = identifiedGroups.size === 1;
    let attachedCliDiag = false;
    for (const group of identifiedGroups.values()) {
      const slotOutcome = cli === 'claude' && claudeOutcomes.get(group[0].accountRef);
      accounts.push(mergeGroup(cli, group, {
        at, staleMs, fmt,
        cliOutcome: slotOutcome || (attachedCliDiag ? null : cliOutcome),
        cliDiagnostics: attachedCliDiag ? [] : cliDiagnostics,
        snapshotUnavailable: Boolean(doc.snapshotUnavailable),
        aliases: mergedAliases,
        singleAccountForCli,
        includeCodexEmail,
      }));
      attachedCliDiag = true;
    }
  }

  return {
    version: doc.version ?? 1,
    accounts,
    ...(toIso(doc.refreshed_at) && { refreshed_at: toIso(doc.refreshed_at) }),
    ...(doc.outcomes && { outcomes: safeOutcomes }),
    ...(doc.diagnostics?.length && { diagnostics: mergeDiagnostics([doc.diagnostics]) }),
    ...(doc.refreshUnavailable && { refreshUnavailable: true }),
    ...(doc.snapshotUnavailable && { snapshotUnavailable: true }),
  };
}
