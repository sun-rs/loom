import { listGlobalProjects } from '../daemon/global-registry.mjs';
import { readProjectAccounts } from '../lib/account-runtime/index.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { activeAccount, profileKey } from '../lib/accounts/profiles.mjs';
import { formatView } from '../lib/agent-accounts/index.mjs';
import { quotaViewOptions } from '../lib/agent-accounts/quota.mjs';

const observed = value => Date.parse(value ?? '') || 0;

export function globalAccountView(projects = listGlobalProjects(), { now = Date.now, timeZone, vaultEntries = [], includeCodexEmail = false } = {}) {
  const settings = resolveAccounts();
  const { profiles } = settings;
  const { aliases } = quotaViewOptions(profiles);
  const byAlias = new Map(profiles.map(profile => [aliases[profileKey(profile)], profile]));
  const configured = new Set(profiles.map(({ cli }) => cli));
  const groups = new Map(profiles.map(profile => [profileKey(profile), { profile, windows: new Map() }]));
  const vaultIds = new Set(vaultEntries.map(entry => entry.id));
  for (const { dir } of projects) {
    for (const account of readProjectAccounts(dir, { now, aliases, includeCodexId: includeCodexEmail }).accounts) {
      const accountKey = account.id ? profileKey({ cli: account.cli, accountRef: account.id }) : undefined;
      const profile = groups.get(accountKey)?.profile ?? byAlias.get(account.alias);
      // A project-local login is not evidence for a different configured user account.
      if (!profile && configured.has(account.cli) && !(account.id && vaultIds.has(account.id))) continue;
      const key = profile ? profileKey(profile) : accountKey ?? account.cli + '/' + (account.accountMasked ?? 'default');
      const group = groups.get(key) ?? { windows: new Map() };
      const at = Math.max(observed(account.observedAt), ...account.windows.map(window => observed(window.observedAt)));
      if (!group.account || at > group.at) Object.assign(group, { account, at });
      for (const window of account.windows) {
        const previous = group.windows.get(window.id);
        if (!previous || observed(window.observedAt) > observed(previous.observedAt)) group.windows.set(window.id, window);
      }
      groups.set(key, group);
    }
  }
  const accounts = [...groups.values()].map(({ profile, account, windows }) => ({
    ...account, cli: profile?.cli ?? account.cli,
    ...(profile && { alias: profile.alias ?? profile.accountRef, active: activeAccount(settings, profile.cli) === profile }),
    ...(includeCodexEmail && profile?.cli === 'codex' && { id: profile.accountRef }),
    windows: [...windows.values()],
  }));
  return formatView({ accounts: [...accounts, ...vaultEntries], snapshots: [] }, { now, timeZone, includeCodexEmail });
}

const namedWindow = (window, minutes, kind) => window.windowMinutes === minutes || window.kind === kind;

function windowLine(windows) {
  const measured = windows.filter(window => Number.isFinite(window.remainingPercent));
  const current = measured.filter(window => !window.stale);
  const sample = (current.length ? current : measured).reduce((lowest, window) =>
    !lowest || window.remainingPercent < lowest.remainingPercent ? window : lowest, undefined) ?? windows[0];
  if (!sample) return '暂无读数';
  const remaining = sample.remainingPercent == null ? sample.unknownReason ?? '暂无读数' : `剩余 ${sample.remainingPercent}%`;
  const reset = [sample.resetAbsolute, sample.resetCountdown && `(${sample.resetCountdown})`].filter(Boolean).join(' ');
  return [remaining, reset && `重置 ${reset}`, sample.stale && '已过期'].filter(Boolean).join(' · ');
}

export function formatAccountOverview({ accounts = [], snapshotUnavailable }) {
  const blocks = accounts.map(account => {
    const { cli, displayName, accountMasked, alias, active, windows = [], balances = [], observedAbsolute } = account;
    const observations = windows.filter(window => window.observedAt);
    const newest = observations.reduce((latest, window) =>
      !latest || observed(window.observedAt) > observed(latest.observedAt) ? window : latest, undefined);
    const freshness = newest ? `${newest.stale ? '已过期' : '新鲜'} · ${newest.observedAbsolute ?? newest.observedAt}` : observedAbsolute ?? '暂无快照';
    const name = account.accountEmail ?? alias ?? accountMasked ?? displayName ?? '未知';
    const fiveHour = windows.filter(window => namedWindow(window, 300, '5h'));
    const weekly = windows.filter(window => namedWindow(window, 10080, 'weekly'));
    const other = windows.filter(window => !fiveHour.includes(window) && !weekly.includes(window));
    return [cli, `  账号  ${name}${active === true ? ' · 使用中' : ''}`, `  5h    ${windowLine(fiveHour)}`,
      `  周    ${windowLine(weekly)}`, ...(other.length ? [`  其他  ${windowLine(other)}`] : []),
      ...balances.map(balance => `  余额  ${balance.currency} ${balance.total}`),
      `  数据  ${freshness}`].join('\n');
  });
  if (snapshotUnavailable) blocks.push('账号快照不可读。');
  return blocks.join('\n\n');
}
