import { accountStaleMs, redactAccountText } from '../daemon/accounts.mjs';
import { ageLabel, buildAccountsView, outcomeReasonText } from '../lib/accounts/view.mjs';

function formatCardDetail(card) {
  return label(card.id, card.expiresAt ?? card.until ?? '到期时间未知');
}

const date = value => typeof value === 'string' ? Date.parse(value) : NaN;

function meter(used, elapsed) {
  const width = 12;
  const filled = Math.round(used * width / 100);
  const marker = Number.isFinite(elapsed) ? Math.round(Math.max(0, Math.min(1, elapsed)) * (width - 1)) : -1;
  return '[' + Array.from({ length: width }, (_, i) => i === marker ? '│' : i < filled ? '█' : '░').join('') + ']';
}

const label = (...fields) => fields.filter(value => value != null && value !== '' && value !== false)
  .map(redactAccountText).join(' · ');

export function formatAccountsText(data, { now = Date.now, timeZone, color = false, summary = false, aliases, staleMs = accountStaleMs, includeCodexEmail = false } = {}) {
  const at = typeof now === 'function' ? now() : now;
  const view = buildAccountsView(data, { now: at, timeZone, staleMs, aliases, includeCodexEmail });
  const calendar = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
  const stamp = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const localTime = value => stamp.format(value);
  const localDate = value => {
    const { year, month, day } = Object.fromEntries(calendar.formatToParts(value).map(({ type, value: part }) => [type, part]));
    return year + '-' + month + '-' + day;
  };
  const dim = text => color ? '\x1b[90m' + text + '\x1b[0m' : text;
  const expired = (observed, stale) => {
    if (!stale) return null;
    return Number.isFinite(observed) ? '过期 · 数据 ' + ageLabel(at - observed) + '前' : '过期';
  };
  const staleEvidence = observed => at - observed > staleMs;
  const evidence = sample => {
    if (!sample) return null;
    const observed = date(sample.observedAt);
    return label(sample.source, Number.isFinite(observed) && localDate(observed) + ' ' + localTime(observed));
  };
  const detail = (text, sample, stale) => {
    const observed = date(sample?.observedAt);
    const rendered = label(text, evidence(sample), expired(observed, stale));
    return stale ? dim(rendered) : rendered;
  };

  const rows = view.accounts.map(account => {
    const windows = account.windows ?? [];
    const hasBalance = account.kind === 'api-key' && account.available != null;
    let refresh = !windows.length && !hasBalance;
    const identityDisplay = account.displayName;
    const planText = account.kind === 'api-key' ? null : account.plan ? account.planDisplay : `套餐 ${account.planDisplay}`;
    const parts = [
      label(account.cli, planText),
      account.accountEmail ?? redactAccountText(identityDisplay),
      label(account.active === true && '使用中',
        account.tokenStatus === 'access-token-expired' && '令牌已过期（保留上次快照）',
        !windows.length && account.unknownReason && !identityDisplay.includes(account.unknownReason) && account.unknownReason,
        windows.length > 0 && outcomeReasonText(account)),
      account.nextResetCountdown && account.nextResetAbsolute && `重置 ${account.nextResetCountdown} (${account.nextResetAbsolute})`,
    ];
    if (hasBalance && !account.available) parts.push('余额不可用');
    if (hasBalance && !account.balances.length) parts.push(detail('无余额明细', account, account.stale));
    if (hasBalance) refresh ||= account.stale;
    for (const balance of account.balances ?? []) {
      const breakdown = !summary && label(
        balance.granted != null && `赠送 ${balance.granted}`,
        balance.toppedUp != null && `充值 ${balance.toppedUp}`,
        balance.cash != null && `现金 ${balance.cash}`,
        balance.voucher != null && `代金券 ${balance.voucher}`,
      );
      parts.push(detail(label(`余额 ${balance.currency} ${balance.total}`, breakdown), balance, balance.stale));
    }
    if (account.tokenStatus === 'access-token-expired') refresh = true;
    if (account.resetCards && Number.isSafeInteger(account.resetCards.availableCount) && account.resetCards.availableCount >= 0) {
      const sample = account.resetCreditsEvidence;
      const stale = staleEvidence(date(sample?.observedAt));
      refresh ||= stale;
      const { availableCount, canUse, reason } = account.resetCards;
      const cardText = availableCount > 0
        ? `重置卡 ${availableCount} 张（${canUse ? '可用' : reason === 'nothing-to-reset' ? '当前无需重置' : '不可用'}）`
        : '重置卡 0 张';
      parts.push(detail(cardText, sample, stale));
      if (!summary) parts.push(...account.resetCards.cards.map(formatCardDetail));
    } else if (Number.isSafeInteger(account.resetCredits) && account.resetCredits >= 0) {
      const sample = account.resetCreditsEvidence;
      const stale = staleEvidence(date(sample?.observedAt));
      refresh ||= stale;
      parts.push(detail('重置卡 ' + account.resetCredits, sample, stale));
    }
    if (!summary && account.cli === 'codex') {
      const labels = { '5h': '5h', weekly: '周', resetCards: '重置卡', cardExpiry: '重置卡到期',
        '5hResetAt': '5h 重置', weeklyResetAt: '周重置', account: '账号', plan: '套餐' };
      for (const [field, reason] of Object.entries(account.unknownFields ?? {})) {
        if (labels[field]) parts.push(`${labels[field]} 未知（${reason}）`);
      }
    }
    if (account.creditsBalance) {
      if (account.creditsBalance.unlimited) {
        parts.push('附加额度 无限');
      } else if (account.creditsBalance.hasCredits && account.creditsBalance.balance != null) {
        parts.push(`附加额度 ${account.creditsBalance.balance}${account.creditsBalance.overageLimitReached ? '（已达上限）' : ''}`);
      }
    }
    const expiry = date(account.expiresAt);
    if (Number.isFinite(expiry)) {
      const sample = account.expiresAtEvidence;
      const stale = staleEvidence(date(sample?.observedAt)) || expiry <= at;
      refresh ||= stale;
      parts.push(detail('有效期 ' + localDate(expiry), sample, stale));
    }
    for (const window of windows) {
      const reset = date(window.resetsAt);
      const used = window.usedPercent;
      const known = Number.isFinite(used) && used >= 0 && used <= 100;
      const remaining = window.remainingPercent;
      const elapsed = window.windowMinutes > 0 && Number.isFinite(reset) ? 1 - (reset - at) / (window.windowMinutes * 60_000) : NaN;
      const usage = known
        ? (summary
          ? `已用 ${used}% / 剩余 ${remaining}%`
          : label(`${meter(used, elapsed)} ${used}% / 剩余 ${remaining}%`, !Number.isFinite(elapsed) && '时间进度未知'))
        : `未知（${window.unknownReason ?? '用量不可用'}）`;
      const resetPart = window.resetAbsolute
        ? (window.resetCountdown && window.resetCountdown !== '已到期'
          ? `重置 ${window.resetAbsolute} (${window.resetCountdown})`
          : `重置 ${window.resetAbsolute}`)
        : (!summary && '重置 未知');
      const text = label(window.label, usage, window.status, outcomeReasonText(window), resetPart);
      refresh ||= window.stale || (!known && !window.status && !account.status);
      parts.push(detail(text, window, window.stale));
    }
    const diagTexts = [...new Set((account.diagnostics ?? []).map(outcomeReasonText).filter(Boolean))]
      .filter(text => !account.unknownReason || !account.unknownReason.includes(text));
    parts.push(...diagTexts);
    if (!windows.length && !hasBalance) {
      const reason = account.unknownReason ?? '无快照';
      parts.push(`额度 未知（${reason}）`);
      parts.push(account.source ? `来源 ${account.source}` : `来源 未知（${reason}）`);
      parts.push(account.observedAbsolute ? `观测 ${account.observedAbsolute}` : `观测 未知（${reason}）`);
      if (reason === '无快照') parts.push('暂无快照');
    }
    if (refresh) parts.push('用 --refresh 刷新');
    return parts.filter(Boolean).join(' · ');
  });

  if (view.snapshotUnavailable) rows.push('快照不可读 · 用 --refresh 刷新');
  return rows.join('\n');
}

export function accountSummaryLines(data, options) {
  return formatAccountsText(data ?? {}, { ...options, summary: true }).split('\n');
}
