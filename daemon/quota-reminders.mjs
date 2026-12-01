import { accountDispatch } from '../lib/account-runtime/dispatch.mjs';
import { quotaBindingKey } from '../lib/agent-accounts/quota.mjs';

export function quotaReminders(project, { read, binding, settings, rows, reminders }) {
  const accountLookup = Symbol('account lookup');
  let snapshot, aliases;
  let accounts = [];
  const resets = new Map();
  const dispatch = accountDispatch(project, {
    rows, settings,
    binding: (row, job) => row === accountLookup ? job : binding(row, job),
    read(keys) {
      aliases = keys;
      snapshot = read(keys);
      return snapshot;
    },
    reminders: {
      ...reminders,
      add(input) {
        // Keep the original counterpart for the pause episode if role health changes.
        if (input.owner !== 'super') {
          const entry = accounts.map(account => dispatch.low(accountLookup, account))
            .find(entry => entry?.id === input.dedupeKey);
          const existing = Object.entries(entry?.notices ?? {}).find(([owner]) => owner !== 'super');
          if (existing) return { id: existing[1] };
        }
        return reminders.add(input);
      },
    },
  });

  return {
    ...dispatch,
    hasPausedAccounts: () => resets.size > 0,
    pause(row) {
      const account = binding(row);
      if (!account || !dispatch.low(accountLookup, account)) return null;
      return { resetsAt: resets.get(quotaBindingKey(account.cli, account.accountRef)) ?? null };
    },
    refresh(configured) {
      accounts = [...new Map([...configured, ...rows().map(row => binding(row)).filter(Boolean)]
        .map(account => [quotaBindingKey(account.cli, account.accountRef), account])).values()];
      dispatch.refresh(configured);
      resets.clear();
      for (const account of accounts) {
        const entry = dispatch.low(accountLookup, account);
        if (!entry) continue;
        const key = quotaBindingKey(account.cli, account.accountRef);
        const view = snapshot.accounts.find(row => row.cli === account.cli && row.alias === aliases[key]);
        const times = view?.windows.filter(window => entry.windows.includes(window.id) || window.status === 'quota-wait')
          .map(window => Date.parse(window.resetsAt)).filter(Number.isFinite);
        const noticeIds = new Set(Object.values(entry.notices));
        const known = times?.length ? times : [...noticeIds].map(id => reminders.show(id)?.resetsAt).filter(Number.isFinite);
        const resetsAt = known.length ? Math.max(...known) : null;
        resets.set(key, resetsAt);
        const subject = `${account.cli} 账号剩余额度 ${entry.remaining.toFixed(2)}% · 水位线 ${entry.percent}% · 已暂停派活`;
        for (const id of noticeIds) reminders.updateQuota(id, { subject, resetsAt });
      }
      reminders.refreshQuota();
    },
  };
}
