import {
  accountStaleMs, accountVersion, createAccountStore, readAccounts, readLatestObservedAt,
  redactAccountText, refreshAccountDiagnostic, refreshAccountSources,
} from '../daemon/accounts.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { ageLabel, buildAccountsView, outcomeReasonText } from '../lib/accounts/view.mjs';
import { readAccountAliases, readAccountScheduling } from './policy.mjs';
import { CommandError } from './sessions.mjs';

const validAccountClis = Object.keys(refreshAccountSources);

export function parseAccountClis(value) {
  if (value === undefined || value === null) return undefined;
  const items = Array.isArray(value) ? value : [value];
  const parsed = [];
  for (const item of items) {
    if (typeof item !== 'string') {
      throw new CommandError('invalid-arguments', `Invalid --cli value: expected one or more of ${validAccountClis.join(', ')}`);
    }
    const tokens = item.split(',');
    for (const token of tokens) {
      const cli = token.trim();
      if (!cli || !Object.hasOwn(refreshAccountSources, cli)) {
        throw new CommandError(
          'invalid-arguments',
          `Invalid --cli value "${item}": expected one or more of ${validAccountClis.join(', ')}`,
        );
      }
      parsed.push(cli);
    }
  }
  return [...new Set(parsed)];
}

const executableStatusText = new Map([
  ['rejected', '路径已拒绝'],
  ['not-found', '未找到'],
  ['invalid-cli-executable', '可执行文件路径无效'],
  ['not-selected', '本次未选中'],
]);
const date = value => typeof value === 'string' ? Date.parse(value) : NaN;

function meter(used, elapsed) {
  const width = 12;
  const filled = Math.round(used * width / 100);
  const marker = Number.isFinite(elapsed) ? Math.round(Math.max(0, Math.min(1, elapsed)) * (width - 1)) : -1;
  return '[' + Array.from({ length: width }, (_, i) => i === marker ? '│' : i < filled ? '█' : '░').join('') + ']';
}

const label = (...fields) => fields.filter(value => value != null && value !== '' && value !== false)
  .map(redactAccountText).join(' · ');

export function formatAccountsText(data, { now = Date.now, timeZone, color = false, summary = false, aliases } = {}) {
  const at = typeof now === 'function' ? now() : now;
  const view = buildAccountsView(data, { now: at, timeZone, staleMs: accountStaleMs, aliases });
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
  const staleEvidence = observed => at - observed > accountStaleMs;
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
    let refresh = !windows.length;
    const identityDisplay = account.displayName;
    const planText = account.plan ? account.planDisplay : `套餐 ${account.planDisplay}`;
    const parts = [
      label(account.cli, planText, identityDisplay, account.active === true && '使用中',
        account.tokenStatus === 'access-token-expired' && '令牌已过期（保留上次快照）',
        !windows.length && account.unknownReason && !identityDisplay.includes(account.unknownReason) && account.unknownReason,
        windows.length > 0 && outcomeReasonText(account)),
      account.nextResetCountdown && account.nextResetAbsolute && `重置 ${account.nextResetCountdown} (${account.nextResetAbsolute})`,
    ];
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
    } else if (Number.isSafeInteger(account.resetCredits) && account.resetCredits >= 0) {
      const sample = account.resetCreditsEvidence;
      const stale = staleEvidence(date(sample?.observedAt));
      refresh ||= stale;
      parts.push(detail('重置卡 ' + account.resetCredits, sample, stale));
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
    if (!windows.length) {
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
  if (view.refreshUnavailable) rows.push('刷新不可用 · loomd 离线');
  for (const [cli, value] of Object.entries(view.resolvedExecutables ?? {})) {
    rows.push('可执行文件 · ' + cli + ' · ' + (executableStatusText.get(value) ?? value));
  }
  return rows.join('\n');
}

export function accountSummaryLines(data, options) {
  return formatAccountsText(data ?? {}, { ...options, summary: true }).split('\n');
}

async function refreshOffline({ project, providers, viewOptions, deps }) {
  const refresh = deps.refresh ?? (await import('../daemon/account-refresh.mjs')).refreshAccounts;
  const store = (deps.createAccountStore ?? createAccountStore)(project, {
    now: viewOptions.now,
    aliases: viewOptions.aliases,
  });
  let profiles;
  try {
    const configured = (deps.readAccountScheduling ?? readAccountScheduling)(project)?.profiles;
    if (Array.isArray(configured) && configured.length) profiles = configured;
  } catch { /* Absent or invalid policy profiles should not block default offline refresh. */ }
  let secret;
  try {
    secret = store.identitySecret();
  } catch { /* Fall back to ephemeral secret when project runtime dir is not writable. */ }
  const result = await refresh({
    project,
    ...(deps.executables && { executables: deps.executables }),
    ...(providers && { providers }),
    ...(profiles && { accounts: profiles }),
    env: deps.env ?? process.env,
    now: viewOptions.now,
    secret,
    force: true,
    ...(deps.lockDir && { lockDir: deps.lockDir }),
    readLatestObservedAt: deps.readLatestObservedAt ??
      ((targetCli, profile) => readLatestObservedAt(project, targetCli, profile)),
  });
  const { observations, outcomes, resolvedExecutables } = result ?? {};
  const nowEpoch = typeof viewOptions.now === 'function' ? viewOptions.now() : viewOptions.now;
  const observedAt = result?.refreshed_at ?? new Date(nowEpoch).toISOString();
  const diagnostics = [];
  const publicOutcomes = {};
  for (const [name, outcome] of Object.entries(outcomes ?? {})) {
    const cli = outcome.cli ?? name.split(':', 1)[0];
    if (!Object.hasOwn(refreshAccountSources, cli) ||
        !['ok', 'not-signed-in', 'unsupported', 'timeout', 'error', 'cooldown'].includes(outcome.status)) continue;
    const version = accountVersion(outcome.version);
    const diagnostic = refreshAccountDiagnostic(cli, outcome, observedAt);
    if (diagnostic) diagnostics.push(diagnostic);
    let publicKey = cli;
    for (let n = 2; Object.hasOwn(publicOutcomes, publicKey); n++) publicKey = cli + ':' + n;
    publicOutcomes[publicKey] = {
      cli,
      status: outcome.status,
      ...(diagnostic && { reason: diagnostic.reason }),
      ...(outcome.versionStatus === 'unverified' && { versionStatus: 'unverified' }),
      ...(version !== null && { version }),
    };
  }
  if (observations?.length) store.observe(observations);
  if (diagnostics.length) store.observeDiagnostics(diagnostics);
  const stored = (deps.readAccounts ?? readAccounts)(project, { now: viewOptions.now });
  const view = buildAccountsView({
    ...stored,
    refreshed_at: observedAt,
    outcomes: publicOutcomes,
    ...(resolvedExecutables && { resolvedExecutables }),
  }, viewOptions);
  return { ok: result?.ok ?? true, ...view };
}

export async function runAccounts({ project, refresh, cli, providers }, deps = {}) {
  const selectedClis = parseAccountClis(cli ?? providers);
  const aliases = {
    ...(typeof project === 'string' ? readAccountAliases(project, { includeProfiles: false }) : {}),
    ...(deps.aliases && typeof deps.aliases === 'object' ? deps.aliases : {}),
  };
  const viewOptions = {
    now: deps.now ?? Date.now,
    timeZone: deps.timeZone,
    aliases,
  };
  let refreshUnavailable;
  if (refresh) {
    try {
      const response = await (deps.request ?? request)(
        project,
        'accounts-refresh',
        ...(selectedClis ? [{ providers: selectedClis }] : []),
      );
      const raw = response && typeof response === 'object' ? response : {};
      const hasAccounts = Array.isArray(raw.accounts);
      const base = hasAccounts ? raw : { ...(deps.readAccounts ?? readAccounts)(project, { now: viewOptions.now }), ...raw };
      const view = buildAccountsView(base, viewOptions);
      return { ok: raw.ok ?? true, ...view };
    } catch (error) {
      if (!daemonAbsent(error)) throw error;
      if (deps.refresh === false) {
        refreshUnavailable = true;
      } else {
        return refreshOffline({ project, providers: selectedClis, viewOptions, deps });
      }
    }
  }
  const stored = (deps.readAccounts ?? readAccounts)(project, { now: viewOptions.now });
  const view = buildAccountsView({
    ...stored,
    ...(refreshUnavailable && { refreshUnavailable }),
  }, viewOptions);
  return { ok: true, ...view };
}
