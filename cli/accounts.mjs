import { redactAccountText, refreshAccountSources } from '../lib/agent-accounts/daemon/accounts.mjs';
import { formatView } from '../lib/agent-accounts/index.mjs';
import { displayEmail, isMagpieAccountRef } from '../lib/agent-accounts/lib/accounts/view.mjs';
import { formatAccountResult, readProjectAccounts, refreshProjectAccounts } from '../lib/account-runtime/index.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { requireClientProjectScope } from '../daemon/socket-auth.mjs';
import { createCodexVault } from '../lib/accounts/codex-vault/index.mjs';
import { readAccountAliases } from './policy.mjs';
import { CommandError } from './sessions.mjs';

const validAccountClis = Object.keys(refreshAccountSources);

export async function runClaudeCcbagaImport([identityId], values, projectAccounts) {
  const { importClaudeCcbaga } = await import('../lib/accounts/claude-ccbaga.mjs');
  return importClaudeCcbaga({
    identityId, sourceDir: values['from-vault'], accountRef: values['account-ref'], operationId: values['operation-id'],
    sourcePausedConfirmed: values['confirm-source-paused'], expectedIdentity: values['expected-identity'],
    expectedEmail: values['expected-email'], cellEgress: values['cell-egress'],
  }, { projectAccounts });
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

const label = (...fields) => fields.filter(value => value != null && value !== '' && value !== false)
  .map(redactAccountText).join(' · ');

export function formatAccountsText(data, options) {
  const view = formatView(data, { ...options, format: 'text' });
  const notes = { rejected: '路径已拒绝', 'not-found': '未找到', 'invalid-cli-executable': '可执行文件路径无效', 'not-selected': '本次未选中' };
  const paths = Object.entries(data?.resolvedExecutables ?? {}).map(([cli, path]) => label('可执行文件', cli, notes[path] ?? path));
  return [...paths, view].join('\n');
}
export { accountSummaryLines } from '../lib/agent-accounts/cli/accounts.mjs';

export async function readVaultCodexEntries(deps = {}, includeEmail = false) {
  try {
    const vault = deps.codexVault ?? createCodexVault({ env: deps.env ?? process.env, lockDir: deps.lockDir });
    const list = await vault.listAccounts({ includeEmail });
    return list.map(item => ({
      cli: 'codex',
      id: item.id,
      alias: item.alias ?? null,
      accountMasked: item.accountMasked ?? null,
      ...(includeEmail && item.accountEmail && { accountEmail: item.accountEmail }),
      plan: item.plan ?? null,
      active: Boolean(item.active),
      vaultActive: Boolean(item.active),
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
  if (action.startsWith('magpie-')) {
    const rows = result.operations ?? [result];
    return rows.map(row => label('codex', row.accountRef, row.phase,
      `generation ${row.authGeneration}`, row.operationId)).join('\n') || 'codex · No pending Magpie handoffs';
  }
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
    return accounts.map(acc => {
      const alias = isMagpieAccountRef(acc.alias) ? null : acc.alias;
      const id = isMagpieAccountRef(acc.id) ? null : acc.id;
      const identity = displayEmail(acc.accountEmail) ?? label(alias ?? acc.accountMasked ?? id ?? '账号未知',
        alias && acc.accountMasked && `(${acc.accountMasked})`);
      return [label('codex', acc.plan ?? '套餐未知'), identity,
        label(acc.active ? '使用中' : '已存档', `gen ${acc.generation ?? 1}`)].join(' · ');
    }).join('\n');
  }
  if (action === 'add') {
    const acc = result.account;
    const statusText = result.activated
      ? '已存档并激活'
      : '已存档（可用 loom accounts switch codex ' + (acc.alias ?? acc.id) + ' 切换）';
    return label('codex', acc.plan, acc.alias ?? acc.accountMasked ?? acc.id, statusText);
  }
  if (action === 'switch-agy') return `agy · ${result.accountRef} · 待切换角色 ${result.pending.length}`;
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
  const codexHome = values['codex-home'];
  const call = async (action, command, args = {}) => {
    if (!values.project) throw new CommandError('daemon-required', 'Codex account operations require a loomd project');
    try {
      const result = await (deps.request ?? request)(values.project, command, { codexHome, offline: values.offline, ...args });
      if (result?.ok === false) {
        throw new CommandError(result.error?.code ?? 'codex-operation-failed', result.error?.message ?? 'Codex account operation failed');
      }
      return { action, result };
    } catch (error) {
      if (!daemonAbsent(error)) throw error;
      throw new CommandError('daemon-required', 'Codex account operations require a running authenticated loomd');
    }
  };

  if (subcommand === 'list') {
    const cli = rest[0];
    if (rest.length > 1 || (cli !== undefined && cli !== 'codex')) {
      throw new CommandError('invalid-arguments', 'Usage: loom accounts list [codex] [--json]');
    }
    if (cli === 'codex') {
      const vault = deps.codexVault ?? createCodexVault({ env, codexHome });
      const accounts = await vault.listAccounts({ includeEmail: values.includeCodexEmail });
      return { action: 'list', result: { ok: true, cli: 'codex', codexHome: vault.codexHome, accounts } };
    }
    const overview = await runAccounts({ project: values.project, refresh: false, includeCodexEmail: values.includeCodexEmail }, deps);
    return { action: 'overview', result: overview };
  }

  if (subcommand === 'add' && rest.length === 1 && rest[0] === 'codex') {
    return call('add', 'accounts.codexAdd', { alias: values.alias, sourceHome: values['from-home'] });
  }
  if (subcommand === 'switch' && rest[0] === 'claude') {
    throw new CommandError('unsupported', 'Claude 账号由 CCP 管理，请使用 CCP 切换账号');
  }
  if (subcommand === 'switch' && rest[0] === 'agy' && rest.length === 2) {
    return call('switch-agy', 'accounts-switch-agy', { accountRef: rest[1] });
  }
  if (subcommand === 'switch' && rest[0] === 'codex' && rest.length === 2) {
    return call('switch', 'accounts.codexHotswap', { targetAccount: rest[1] });
  }
  if (subcommand === 'remove' && rest[0] === 'codex' && rest.length === 2) {
    return call('remove', 'accounts.codexRemove', { targetAccount: rest[1] });
  }
  if (subcommand === 'codex' && rest[0] === 'magpie') {
    const [, verb, selector] = rest;
    const operationId = values['operation-id'];
    const expectedLength = { import: 3, reconcile: 2, export: 3, ack: 2 }[verb];
    if (rest.length !== expectedLength) throw new CommandError('invalid-arguments',
      'Use loom admin accounts codex magpie import, reconcile, export, or ack');
    const action = 'magpie-' + verb;
    if (verb === 'import') return call(action, 'accounts.codexMagpieImport', {
      selector, operationId, sourcePath: values['from-logins'], sourcePausedConfirmed: values['confirm-source-paused'],
    });
    if (verb === 'reconcile') return call(action, 'accounts.codexMagpieReconcile');
    if (verb === 'export') return call(action, 'accounts.codexMagpieExport', { accountRef: selector, operationId, outputPath: values.output });
    return call(action, 'accounts.codexMagpieAck', { operationId, receivedConfirmed: values['confirm-received'] });
  }

  if (subcommand === 'codex' && rest[0] === 'reset-card') {
    if (rest[1] === 'history' && rest.length === 2) {
      return call('reset-history', 'accounts.codexReset', { history: true });
    }
    if (rest[1] === 'consume' && rest.length <= 3) {
      const confirm = values.confirm === true;
      return call(confirm ? 'reset-consume' : 'reset-preview', 'accounts.codexReset', {
        account: rest[2], cardId: values.card, confirm,
      });
    }
  }

  throw new CommandError(
    'invalid-arguments',
    'Unknown accounts subcommand. Use: loom accounts [list [codex] | add codex | switch codex <account> | remove codex <account>]',
  );
}

export async function runAccounts({ project, refresh, cli, providers, includeCodexEmail = false }, deps = {}) {
  if (refresh) requireClientProjectScope(project, deps.env ?? process.env);
  const selectedClis = parseAccountClis(cli ?? providers);
  const aliases = {
    ...(typeof project === 'string' ? readAccountAliases(project, { includeProfiles: false }) : {}),
    ...(deps.aliases && typeof deps.aliases === 'object' ? deps.aliases : {}),
  };
  const viewOptions = {
    now: deps.now ?? Date.now,
    timeZone: deps.timeZone,
    aliases,
    includeCodexEmail,
  };
  const vaultEntries = await readVaultCodexEntries(deps, includeCodexEmail);
  const includeCodexId = includeCodexEmail && vaultEntries.length > 0;
  const read = () => (deps.readAccounts ?? readProjectAccounts)(project, { now: viewOptions.now, aliases, includeCodexId });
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
      const base = hasAccounts ? { ...raw } : { ...read(), ...raw };
      if (hasAccounts && includeCodexId) {
        // RPC views omit private account IDs. The daemon has committed the refreshed Codex observations to the local store.
        const codex = read().accounts?.filter(account => account.cli === 'codex');
        if (codex?.some(account => account.id)) {
          base.accounts = [...raw.accounts.filter(account => account.cli !== 'codex'), ...codex];
        }
      }
      const view = formatAccountResult(mergeVaultCodexIntoDoc(base, vaultEntries), viewOptions);
      return { ok: raw.ok ?? true, ...view };
    } catch (error) {
      if (!daemonAbsent(error)) throw error;
      if (deps.refresh === false) {
        refreshUnavailable = true;
      } else {
        const offlineResult = await (deps.refresh ?? refreshProjectAccounts)(project, { ...deps, providers: selectedClis, now: viewOptions.now, includeCodexId });
        const snapshot = { ...read(), ...offlineResult };
        if (!vaultEntries.length) return { ok: true, ...formatAccountResult(snapshot, viewOptions) };
        const view = formatAccountResult(mergeVaultCodexIntoDoc(snapshot, vaultEntries), viewOptions);
        return { ok: true, ...view };
      }
    }
  }
  const stored = read();
  const view = formatAccountResult(mergeVaultCodexIntoDoc({
    ...stored,
    ...(refreshUnavailable && { refreshUnavailable }),
  }, vaultEntries), viewOptions);
  return { ok: true, ...view };
}
