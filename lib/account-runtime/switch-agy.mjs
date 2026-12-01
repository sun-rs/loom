import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readPolicy, readProjectAccountsConfig } from '../../cli/policy.mjs';
import { runtimeDirectory } from '../../cli/project.mjs';
import { CommandError } from '../../cli/sessions.mjs';
import { readText, writeState } from '../../daemon/io.mjs';

export function agyAccountSwitch(project, { rows, jobs, ready, replace }) {
  const planPath = join(runtimeDirectory(project), 'agy-account-switch.json');
  const policyPath = join(project, '.project', 'policy.json');
  const load = () => JSON.parse(readText(planPath, 'null'));
  const save = value => writeState(planPath, JSON.stringify(value) + '\n');

  function apply(plan) {
    const policy = readPolicy(project);
    const accounts = policy.accounts ??= {};
    if (!readProjectAccountsConfig(project).profiles.some(row => row.cli === 'agy' && row.accountRef === plan.accountRef &&
      row.configDir === plan.configDir)) {
      throw new CommandError('invalid-policy', 'agy 切换目标已从项目策略移除');
    }
    if (accounts.activeProfiles?.agy === plan.accountRef) return;
    accounts.activeProfiles = { ...accounts.activeProfiles, agy: plan.accountRef };
    writeState(policyPath, JSON.stringify(policy, null, 2) + '\n');
  }

  async function advance(plan = load()) {
    if (!plan?.pending.length) return plan;
    apply(plan);
    while (plan.pending.length) {
      const [addr] = plan.pending;
      const row = rows().find(item => item.addr === addr);
      const job = jobs.get(addr);
      const successor = [...jobs.values()].find(item => item.agySwitchFrom === addr && item.accountRef === plan.accountRef &&
        !item.handoverFailure && !item.stopping && rows().find(current => current.addr === item.row.addr)?.endedAt == null);
      if (successor) {
        if (successor.handoverFrom && !successor.handoverBound) return plan;
      } else if (row && job) {
        if (row.endedAt === null && !await ready(row, job)) return plan;
        const started = await replace(row, job, plan.accountRef);
        if (started?.handoverFrom && !started.handoverBound) return plan;
      }
      plan.pending.shift();
      save(plan);
    }
    return plan;
  }

  return {
    advance,
    pending: addr => !!load()?.pending.includes(addr),
    async start(accountRef) {
      const prior = load();
      if (prior?.pending.length && prior.accountRef !== accountRef) {
        throw new CommandError('not-ready', '上一轮 agy 切换仍在等待角色空闲或交接确认');
      }
      if (prior?.pending.length) return { accountRef, pending: (await advance(prior)).pending };
      const { profiles } = readProjectAccountsConfig(project);
      const target = profiles.find(row => row.cli === 'agy' && row.accountRef === accountRef);
      if (!target) throw new CommandError('not-found', '项目策略没有该 agy 账号');
      try {
        if (!statSync(realpathSync(target.configDir)).isDirectory()) throw new Error();
      } catch {
        throw new CommandError('invalid-account-directory', 'agy 目标账号目录不可用');
      }
      const pending = rows().filter(row => row.cli === 'agy' && row.endedAt === null && jobs.has(row.addr) &&
        jobs.get(row.addr).accountDir !== target.configDir && jobs.get(row.addr).accountRef !== target.accountRef)
        .sort((a, b) => Number(a.role === 'worker') - Number(b.role === 'worker') || a.startedAt - b.startedAt)
        .map(row => row.addr);
      const plan = { accountRef, configDir: target.configDir, pending };
      save(plan);
      apply(plan);
      const result = await advance(plan);
      return { accountRef, pending: result.pending };
    },
  };
}
