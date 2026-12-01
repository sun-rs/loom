import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { runtimeDirectory } from '../../cli/project.mjs';
import { CommandError } from '../../cli/sessions.mjs';
import { readText, writeState } from '../../daemon/io.mjs';
import { quotaBindingKey, quotaState, quotaViewOptions } from '../agent-accounts/quota.mjs';

export function accountDispatch(project, { read, binding, settings, rows, reminders }) {
  const path = join(runtimeDirectory(project), 'account-pauses.json');
  let paused = new Map(Object.entries(JSON.parse(readText(path, '{}'))));
  const save = () => writeState(path, JSON.stringify(Object.fromEntries(paused)) + '\n');
  function reconcile(bindings) {
    if (!bindings.length) return;
    const snapshot = read(quotaViewOptions(bindings).aliases);
    const policy = settings();
    for (const account of bindings) {
      const key = quotaBindingKey(account.cli, account.accountRef);
      const previous = paused.get(key);
      const { windows, remaining, percent } = quotaState(snapshot, policy, account, previous?.windows);
      if (windows.length) {
        const entry = { ...previous, windows, remaining: remaining ?? previous?.remaining, percent };
        entry.id ??= randomUUID();
        entry.notices ??= {};
        if (JSON.stringify(entry) !== JSON.stringify(previous)) {
          paused.set(key, entry);
          save();
        }
      } else if (previous) {
        for (const id of Object.values(previous.notices)) {
          const notice = reminders.show(id);
          if (notice && notice.resolvedAt == null) reminders.done(id, '额度已恢复');
        }
        paused.delete(key);
        save();
      }
    }
  }

  function low(row, job) {
    const selected = binding(row, job);
    return selected && paused.get(quotaBindingKey(selected.cli, selected.accountRef));
  }

  return {
    low,
    assert(row, job) {
      const selected = binding(row, job);
      if (selected) reconcile([selected]);
      const action = low(row, job);
      if (action) throw new CommandError('account-low-water', `${row.cli} 账号剩余额度已达水位线，请等待额度恢复`);
    },
    refresh(configured = []) {
      const byKey = new Map(configured.map(account => [quotaBindingKey(account.cli, account.accountRef), account]));
      for (const row of rows()) {
        const account = binding(row);
        if (account) byKey.set(quotaBindingKey(account.cli, account.accountRef), account);
      }
      reconcile([...byKey.values()]);
      for (const [key, entry] of paused) {
        const account = byKey.get(key);
        if (!account) continue;
        const live = rows().filter(row => row.endedAt === null);
        const other = live.find(row => ['leader', 'auditor'].includes(row.role) && !low(row));
        const owners = [other?.role ?? (live.some(row => row.role === 'leader' && low(row)) ? 'auditor' : 'leader'), 'super'];
        const subject = `${account.cli} 账号剩余额度 ${entry.remaining.toFixed(2)}% · 水位线 ${entry.percent}% · 已暂停派活`;
        for (const owner of owners) {
          if (entry.notices[owner]) continue;
          entry.notices[owner] = reminders.add({ subject, owner, kind: 'account-low-water', dueMs: 0, dedupeKey: entry.id }).id;
          save();
        }
      }
    },
  };
}
