import { inside, meter, pad, row, safe, widthOf, wrap } from './status-layout.mjs';
import { redactText } from '../lib/agent-accounts/lib/accounts/view.mjs';
import { formatView } from '../lib/agent-accounts/index.mjs';

const minute = 60_000;
const when = value => typeof value === 'string' ? Date.parse(value) : NaN;
const privateText = value => redactText(safe(value));

export function duration(ms, round = Math.floor) {
  if (!Number.isFinite(ms)) return '—';
  const minutes = round(Math.max(0, ms) / minute);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  if (days) return `${days}d` + (hours ? ` ${hours}h` : '');
  if (hours) return `${hours}h` + (minutes % 60 ? `${String(minutes % 60).padStart(2, '0')}m` : '');
  return minutes ? `${minutes}m` : `${Math.floor(Math.max(0, ms) / 1000)}s`;
}

function resetText(window, resetMs, now) {
  if (!Number.isFinite(resetMs)) return 'reset unknown';
  const abs = window.resetAbsolute ? ` (${window.resetAbsolute})` : '';
  return resetMs > now ? `resets in ${duration(resetMs - now, Math.ceil)}${abs}` : `reset due${abs}`;
}

function quotaWindow(window, now) {
  const { usedPercent, remainingPercent, windowMinutes } = window;
  const used = Number.isFinite(usedPercent) ? Math.round(Math.min(100, Math.max(0, usedPercent))) : null;
  const remaining = Number.isFinite(remainingPercent) ? Math.round(Math.min(100, Math.max(0, remainingPercent))) : (used == null ? null : 100 - used);
  const reset = when(window.resetsAt);
  const observed = when(window.observedAt);
  const pendingReset = reset > now;
  const elapsed = 100 * (1 - (reset - now) / (windowMinutes * minute));
  const pace = pendingReset && windowMinutes > 0 ? Math.min(100, Math.max(0, elapsed)) : null;
  const lead = used != null && pace != null ? used - pace : 0;
  const stale = window.stale === true;
  const tone = used == null || stale ? 'muted' : used >= 95 || lead >= 25 ? 'bad' :
    used >= 80 || lead >= 10 ? 'warn' : 'good';
  return { used, remaining, reset, pace, lead, tone, stale, observed };
}

function accountHeader(fields, width) {
  const lines = [];
  let line = '';
  for (const field of fields.filter(Boolean)) {
    const next = line ? line + ' · ' + field : field;
    if (line && widthOf(next) > width) {
      lines.push(...wrap(line, width));
      line = field;
    } else line = next;
  }
  return [...lines, ...wrap(line, width)];
}

function diagnosticRows(diagnostics, width, paint) {
  return (diagnostics ?? []).flatMap(item => {
    const text = item.reason === 'unverified-version' ? 'unverified version' : item.reason === 'unsupported-version-shape' ?
      'account payload did not match the supported structure' : 'usage unavailable';
    return wrap([privateText(item.cli), text, privateText(item.cliVersion)].filter(Boolean).join(' · '), width)
      .map(line => row(paint('warn', line)));
  });
}

export function accountRows(document, width, now, paint, options = {}) {
  const space = inside(width);
  if (!Array.isArray(document?.accounts)) return [row(paint('muted', 'Waiting for loom accounts snapshots.'))];

  const legacyKimi = document.accounts.some(account => account?.cli === 'kimi') &&
    !document.accounts.some(account => account?.cli === 'kimi-code');
  const snapshot = legacyKimi ? { ...document, accounts: document.accounts.map(account =>
    account?.cli === 'kimi' ? { ...account, cli: 'kimi-code' } : account) } : document;
  const view = formatView(snapshot, { now, timeZone: options.timeZone ?? 'UTC', aliases: options.aliases });
  const lines = [row(paint('muted', 'Usage shown as used % / left % · │ elapsed window time'))];

  for (const account of view.accounts) {
    const planLabel = account.plan ? privateText(account.planDisplay) : null;
    const name = [privateText(legacyKimi && account.cli === 'kimi-code' ? 'kimi' : account.cli), planLabel].filter(Boolean).join('·');
    const identity = privateText(account.displayName);
    const windows = account.windows ?? [];
    const nextReset = when(account.nextResetAt);
    const expires = when(account.expiresAt);
    const resetCardsLabel = account.resetCards && Number.isSafeInteger(account.resetCards.availableCount)
      ? (account.resetCards.availableCount > 0
        ? `重置卡 ${account.resetCards.availableCount} 张（${account.resetCards.canUse ? '可用' : account.resetCards.reason === 'nothing-to-reset' ? '当前无需重置' : '不可用'}）`
        : '重置卡 0 张')
      : Number.isSafeInteger(account.resetCredits) && account.resetCredits >= 0
        ? `⟲${account.resetCredits} reset credits`
        : '';
    const creditsLabel = account.creditsBalance?.unlimited
      ? 'credits unlimited'
      : account.creditsBalance?.hasCredits && account.creditsBalance.balance != null
        ? `credits ${account.creditsBalance.balance}`
        : '';
    if (lines.length > 1) lines.push(row());
    lines.push(...accountHeader([
      name || 'Account',
      identity,
      !planLabel && account.planDisplay && account.planDisplay !== account.displayName && `plan ${privateText(account.planDisplay)}`,
      account.active && '[in use]',
      account.tokenStatus === 'access-token-expired' && '[token expired]',
      Number.isFinite(nextReset) && `next reset ${duration(nextReset - now, Math.ceil)}${account.nextResetAbsolute ? ` (${account.nextResetAbsolute})` : ''}`,
      resetCardsLabel,
      creditsLabel,
      Number.isFinite(expires) && `expires ${new Date(expires).toISOString().slice(0, 10)}`,
    ], space).map(line => row(paint('accent', line))));
    const notes = diagnosticRows(account.diagnostics, space, paint);
    if (notes.length) lines.push(...notes);
    if (!windows.length) {
      const reason = account.unknownReason ?? '无快照';
      const meta = [
        `未知（${reason}）`,
        account.source ? `source ${privateText(account.source)}` : null,
        account.observedAbsolute ? account.observedAbsolute : null,
        'R refresh',
      ].filter(Boolean).join(' · ');
      for (const part of wrap('  ' + meta, space)) lines.push(row(paint('muted', part)));
      continue;
    }
    for (const window of windows) {
      const { used, remaining, reset, pace, lead, tone, stale, observed } = quotaWindow(window, now);
      const label = privateText(window.label || window.model || window.kind || window.id || 'Quota');
      const primaryParts = [
        used == null ? 'used % unknown' : `${used}% used (${remaining}% left)`,
        window.versionStatus === 'unverified' && 'unverified version',
        !stale && used != null && pace != null && (lead >= 10 ? '↑ ahead' : lead <= -10 ? '↓ behind' : '~ on pace'),
        resetText(window, reset, now),
        window.windowMinutes > 0 && duration(window.windowMinutes * minute),
        used == null && 'R refresh',
      ].filter(Boolean);
      const metaParts = [
        window.source && privateText(window.source),
        window.observedAbsolute && window.observedAbsolute,
        stale && (Number.isFinite(observed) ? `stale · data ${duration(now - observed)} old` : 'stale'),
        !stale && used != null && !Number.isFinite(observed) && 'data age unknown',
      ].filter(Boolean);
      const fullCaption = [...primaryParts, ...metaParts].join(' · ');
      const primaryCaption = primaryParts.join(' · ');
      const metaCaption = metaParts.join(' · ');
      const graph = meter(used ?? 0, Math.max(1, Math.min(16, Math.floor(space / 6))), paint, { pace, tone });
      const prefix = '  ' + pad(label, Math.min(14, Math.max(5, Math.floor(space / 4)))) + ' ' + graph;
      const indent = ' '.repeat(Math.min(4, Math.max(0, space - 1)));
      if (widthOf(prefix) + 2 + widthOf(fullCaption) <= space) {
        lines.push(row(prefix + '  ' + paint(tone, fullCaption)));
      } else if (widthOf(prefix) + 2 + widthOf(primaryCaption) <= space) {
        lines.push(row(prefix + '  ' + paint(tone, primaryCaption)));
        if (metaCaption) {
          for (const part of wrap(metaCaption, space - indent.length)) lines.push(row(indent + paint('muted', part)));
        }
      } else {
        const inlineBudget = space - widthOf(prefix) - 2;
        const shortPrimary = primaryParts.slice(0, 2).join(' · ');
        const restParts = [...primaryParts.slice(2), ...metaParts].join(' · ');
        if (inlineBudget >= widthOf(shortPrimary) && shortPrimary) {
          lines.push(row(prefix + '  ' + paint(tone, shortPrimary)));
          if (restParts) {
            for (const part of wrap(restParts, space - indent.length)) lines.push(row(indent + paint(tone, part)));
          }
        } else {
          lines.push(row(space >= widthOf(prefix) ? prefix : label));
          for (const part of wrap(fullCaption, space - indent.length)) lines.push(row(indent + paint(tone, part)));
        }
      }
    }
  }
  return lines;
}
