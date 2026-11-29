import { join } from 'node:path';
import { resolveCliExecutable } from '../daemon/executables.mjs';
import {
  accountStaleMs, accountVersion, createAccountStore, readAccounts, readLatestObservedAt,
  redactAccountText, refreshAccountDiagnostic, refreshAccountSources,
} from '../daemon/accounts.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { createCodexVault } from '../lib/accounts/codex-vault/index.mjs';
import { auditCodexSwitch, requireManualCodexCaller } from '../lib/accounts/codex-manual.mjs';
import { resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { ageLabel, buildAccountsView, outcomeReasonText } from '../lib/accounts/view.mjs';
import { readAccountAliases, readAccountScheduling } from './policy.mjs';
import { runtimeDirectory } from './project.mjs';
import { CommandError } from './sessions.mjs';
import { consumeCodexResetCard, previewCodexResetConsume, readCodexResetInput } from '../lib/accounts/codex-reset-consume.mjs';
import { listResetsUsed, resetsUsedPath } from '../lib/accounts/codex-resets-used.mjs';
import { formatResetCreditsWords } from '../lib/accounts/codex-direct-usage.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';

const validAccountClis = Object.keys(refreshAccountSources);

// Ported from magpie internal/cli/quota_cli.go@3b7a657:resetsCell.
export function formatResetCardsCell(resetCards = {}) {
  const count = Number(resetCards.availableCount ?? resetCards.count ?? 0);
  if (!Number.isFinite(count) || count <= 0) return '重置卡 0 张';
  const until = resetCards.until ?? resetCards.expiresAt ?? null;
  const expiry = until ? new Date(until) : null;
  const suffix = expiry && Number.isFinite(expiry.getTime()) ? `，最早到期 ${expiry.toISOString()}` : '';
  return `重置卡 ${formatResetCreditsWords({ count })}${suffix}`;
}

function formatCardDetail(card) {
  return label(card.id, card.expiresAt ?? card.until ?? '到期时间未知');
}

// Ported from magpie internal/cli/quota_cli.go@3b7a657:printResetsUsed.
export function formatResetsUsedLines(rows = []) {
  return (Array.isArray(rows) ? rows : []).map(row => {
    const windows = Number(row?.windows) || 0;
    return label(row?.user ?? '[account]', row?.at, row?.why ?? 'hand', row?.callerRole, row?.code,
      row?.cardId && formatCardDetail({ id: row.cardId, expiresAt: row.expiresAt }), windows && `${windows} windows`);
  });
}

// Ported from magpie internal/cli/quota_cli.go@3b7a657:quotaResetCmd.
export async function runCodexResetCardConsume(input, {
  env = process.env, confirm = false, cardId, consume = consumeCodexResetCard, preview = previewCodexResetConsume,
} = {}) {
  requireManualCodexCaller(env, 'Codex reset-card consume');
  if (confirm !== true) return preview(cardId === undefined ? input : { ...input, cardId });
  return consume(input, { confirm: true, cardId });
}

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
      if (!summary) parts.push(...account.resetCards.cards.map(formatCardDetail));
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
    codexDirectUsage: true,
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

async function readVaultCodexEntries(deps = {}) {
  try {
    const vault = deps.codexVault ?? createCodexVault({ env: deps.env ?? process.env, lockDir: deps.lockDir });
    const list = await vault.listAccounts();
    return list.map(item => ({
      cli: 'codex',
      id: item.id,
      alias: item.alias ?? null,
      accountMasked: item.accountMasked ?? null,
      plan: item.plan ?? null,
      active: Boolean(item.active),
      windows: [],
    }));
  } catch {
    return [];
  }
}

function mergeVaultCodexIntoDoc(doc, vaultEntries) {
  if (!vaultEntries.length) return doc;
  const existing = Array.isArray(doc?.accounts) ? doc.accounts : [];
  return {
    ...doc,
    accounts: [...existing, ...vaultEntries],
  };
}

export function formatCodexVaultText(action, result) {
  if (action === 'reset-preview') return [label('codex', result.user, result.message),
    result.card && label('Selected', formatCardDetail(result.card)),
    ...(result.cards ?? []).map(formatCardDetail)].filter(Boolean).join('\n');
  if (action === 'reset-consume') return `codex · ${result.code ?? 'reset'}${result.windows ? ` · ${result.windows} windows started again` : ''}`;
  if (action === 'reset-history') return formatResetsUsedLines(result.history ?? []).join('\n') || 'codex · 暂无重置卡消费记录';
  if (action === 'list') {
    const accounts = result?.accounts ?? [];
    if (!accounts.length) {
      return 'codex · 暂无已存档账号（运行 loom accounts add codex 添加）';
    }
    return accounts.map(acc => label(
      'codex',
      acc.plan ?? '套餐未知',
      acc.alias ?? acc.accountMasked ?? acc.id,
      acc.alias && acc.accountMasked ? `(${acc.accountMasked})` : null,
      acc.active ? '使用中' : '已存档',
      `gen ${acc.generation ?? 1}`,
    )).join('\n');
  }
  if (action === 'add') {
    const acc = result.account;
    const statusText = result.activated
      ? '已存档并激活'
      : '已存档（可用 loom accounts switch codex ' + (acc.alias ?? acc.id) + ' 切换）';
    return label('codex', acc.plan, acc.alias ?? acc.accountMasked ?? acc.id, statusText);
  }
  if (action === 'switch') {
    const to = result.to;
    const from = result.from;
    const fromName = typeof from === 'string'
      ? from
      : from
        ? (from.alias ?? from.accountMasked ?? from.id ?? result.fromAccount ?? '无')
        : (result.fromAccount ?? '无');
    const toName = typeof to === 'string'
      ? to
      : to
        ? (to.alias ?? to.accountMasked ?? to.id ?? result.toAccount ?? '未知')
        : (result.toAccount ?? '未知');
    const resumedCount = Array.isArray(result.resumedSessions) ? result.resumedSessions.length : 0;
    const reconnectedTuiCount = Array.isArray(result.reconnectedTuiSessions) ? result.reconnectedTuiSessions.length : 0;
    const suffix = result.mode === 'daemon-restart' && result.daemonRestarted
      ? `（守护进程重启热切换${reconnectedTuiCount ? `，已重连 ${reconnectedTuiCount} 个 TUI` : ''}${resumedCount ? `，已恢复 ${resumedCount} 个会话` : ''}）`
      : result.mode === 'online-rpc'
        ? `（在线热切换${resumedCount ? `，已恢复 ${resumedCount} 个会话` : ''}）`
        : '';
    return result.changed === false
      ? `codex · 当前已在使用 ${toName}（已同步最新凭证）`
      : `codex · 已切换：${fromName} → ${toName}${suffix}`;
  }
  if (action === 'remove') {
    const removed = result.removed;
    return `codex · 已移除存档账号：${removed.alias ?? removed.accountMasked ?? removed.id}`;
  }
  return '';
}

export async function runCodexVaultCommand(positionals, values = {}, deps = {}) {
  const [subcommand, ...rest] = positionals;
  const env = deps.env ?? process.env;
  const makeVault = () => {
    if (deps.codexVault) return deps.codexVault;
    let codexBinary;
    if (subcommand === 'add') {
      try {
        codexBinary = resolveCliExecutable('codex', { env });
      } catch (error) {
        throw new CommandError(
          error?.code === 'protected-executable' ? 'invalid-arguments' : 'unavailable',
          error?.message ?? '未找到原生 codex 可执行文件',
        );
      }
    }
    return createCodexVault({
      env,
      codexHome: values['codex-home'],
      lockDir: deps.lockDir,
      codexBinary,
      ...(deps.checkActiveSessions && { checkActiveSessions: deps.checkActiveSessions }),
      ...(deps.runOfficialLogin && { runOfficialLogin: deps.runOfficialLogin }),
    });
  };

  if (subcommand === 'list') {
    const cli = rest[0];
    if (rest.length > 1 || (cli !== undefined && cli !== 'codex')) {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts list [codex] [--json]');
    }
    if (cli === 'codex') {
      const vault = makeVault();
      const accounts = await vault.listAccounts();
      return { action: 'list', result: { ok: true, cli: 'codex', codexHome: vault.codexHome, accounts } };
    }
    const overview = await runAccounts({ project: values.project, refresh: false }, deps);
    return { action: 'overview', result: overview };
  }

  if (subcommand === 'add') {
    if (rest.length !== 1 || rest[0] !== 'codex') {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts add codex [--alias <name>] [--codex-home <dir>] [--json]');
    }
    requireManualCodexCaller(env, 'Codex account add');
    const vault = makeVault();
    const result = await vault.addAccount({
      alias: values.alias,
      codexHome: values['codex-home'],
    });
    return { action: 'add', result };
  }

  if (subcommand === 'switch') {
    if (rest.length !== 2 || rest[0] !== 'codex') {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts switch codex <account|next> [--codex-home <dir>] [--offline] [--json]');
    }
    const callerRole = requireManualCodexCaller(env, 'Codex account switch');
    const targetAccount = rest[1];
    const targetCodexHome = resolveCodexHome({ codexHome: values['codex-home'], env });
    if (!values.offline && values.project) {
      try {
        const response = await (deps.request ?? request)(values.project, 'accounts.codexHotswap', {
          codexHome: targetCodexHome,
          targetAccount,
        });
        if (response && response.ok === false) {
          throw new CommandError(
            response.error?.code ?? 'hotswap-failed',
            response.error?.message ?? 'Codex 在线热切换失败',
          );
        }
        return {
          action: 'switch',
          result: {
            ...(response && typeof response === 'object' ? response : { ok: true }),
            mode: response?.mode ?? 'online-rpc',
          },
        };
      } catch (error) {
        if (!daemonAbsent(error)) throw error;
      }
    }
    const vault = makeVault();
    const mode = 'offline-vault';
    const path = values.project ? join(runtimeDirectory(values.project), 'codex-switch-audit.jsonl') :
      join(resetsUsedPath({ dir: deps.auditDir, env }), '..', 'codex-switch-audit.jsonl');
    const result = await auditCodexSwitch({ path, callerRole, mode, target: targetAccount, now: deps.now }, () =>
      vault.switchAccount(targetAccount, { codexHome: values['codex-home'], requireStoppedDaemon: true }));
    return { action: 'switch', result: { ...result, mode } };
  }

  if (subcommand === 'remove') {
    if (rest.length !== 2 || rest[0] !== 'codex') {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts remove codex <account> [--json]');
    }
    requireManualCodexCaller(env, 'Codex account remove');
    const vault = makeVault();
    const result = await vault.removeAccount(rest[1], {
      codexHome: values['codex-home'],
    });
    return { action: 'remove', result };
  }

  if (subcommand === 'codex') {
    if (rest[0] !== 'reset-card' || !['consume', 'history'].includes(rest[1])) {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts codex reset-card consume [account] | history');
    }
    requireManualCodexCaller(env, 'Codex reset-card ' + rest[1]);
    if (rest[1] === 'history') return { action: 'reset-history', result: { ok: true, history: await listResetsUsed({ dir: deps.auditDir, env }) } };
    if (rest.length > 3) throw new CommandError('invalid-arguments', 'Usage: loom accounts codex reset-card consume [account]');
    if (values.card !== undefined && !values.card?.trim()) throw new CommandError('invalid-arguments', 'Supply a reset card ID');
    const confirm = values.confirm === true;
    const run = async () => {
      const input = deps.resetInput ?? await readCodexResetInput({ vault: makeVault(), account: rest[2], env,
        fetchImpl: deps.fetchImpl, now: deps.now });
      const result = await runCodexResetCardConsume(input, {
        env, confirm, cardId: values.card, preview: deps.previewCodexResetConsume,
        consume: (target, options) => (deps.consumeCodexResetCard ?? consumeCodexResetCard)(target, {
          ...options, env, auditDir: deps.auditDir, fetchImpl: deps.fetchImpl, now: deps.now,
        }),
      });
      return confirm ? { action: 'reset-consume', result: { ok: true, ...result } } : { action: 'reset-preview', result };
    };
    return confirm && !deps.resetInput ? await withFileLock('refresh-codex', {
      env, lockDir: deps.lockDir, deadline: performance.now() + 15_000,
    }, run) : run();
  }

  throw new CommandError(
    'invalid-arguments',
    'Unknown accounts subcommand. Use: loom accounts [list [codex] | add codex | switch codex <account|next> | remove codex <account>]',
  );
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
  const vaultEntries = await readVaultCodexEntries(deps);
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
      const view = buildAccountsView(mergeVaultCodexIntoDoc(base, vaultEntries), viewOptions);
      return { ok: raw.ok ?? true, ...view };
    } catch (error) {
      if (!daemonAbsent(error)) throw error;
      if (deps.refresh === false) {
        refreshUnavailable = true;
      } else {
        const offlineResult = await refreshOffline({ project, providers: selectedClis, viewOptions, deps });
        if (!vaultEntries.length) return offlineResult;
        const view = buildAccountsView(mergeVaultCodexIntoDoc(offlineResult, vaultEntries), viewOptions);
        return { ok: offlineResult.ok, ...view };
      }
    }
  }
  const stored = (deps.readAccounts ?? readAccounts)(project, { now: viewOptions.now });
  const view = buildAccountsView(mergeVaultCodexIntoDoc({
    ...stored,
    ...(refreshUnavailable && { refreshUnavailable }),
  }, vaultEntries), viewOptions);
  return { ok: true, ...view };
}
