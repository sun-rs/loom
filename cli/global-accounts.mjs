import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseExpressionAt } from 'acorn';
import { readText, writeState } from '../daemon/io.mjs';
import { CLIS } from '../lib/agent-session/lib/providers.mjs';
import { globalAccountsPath, mergeAccountSettings, updateGlobalAccounts } from '../lib/accounts/global.mjs';
import { activeAccount, profileKey, validateAccountProfiles } from '../lib/accounts/profiles.mjs';
import { readPolicy } from './policy.mjs';
import { projectDirectory } from './project.mjs';
import { CommandError } from './sessions.mjs';

const globalAccountsHelp = [
  'loom accounts switch <cli> <accountRef> [--project DIR] [--json]',
  'loom accounts migrate [PROJECT_DIR …] [--apply] [--json]',
  'Migration previews agy imports and policy backups by default. Use --apply to write.',
  'Account table: LOOM_ACCOUNTS_FILE, or accounts.json under LOOM_HOME (default ~/.loom in the real user home).',
];

function switchAccount(cli, ref, values) {
  if (!CLIS.includes(cli) || !ref) throw new CommandError('invalid-arguments', globalAccountsHelp[0]);
  const project = projectDirectory(values.project);
  const local = readPolicy(project, { optional: true }).accounts;
  return updateGlobalAccounts((global, commit) => {
    const target = global.profiles.find(row => row.cli === cli && row.accountRef === ref);
    if (!target) throw new CommandError('not-found', `Global account not found: ${cli}:${ref}`);
    const next = { ...global, activeProfiles: { ...global.activeProfiles, [cli]: ref } };
    const effective = activeAccount(mergeAccountSettings(next, local), cli);
    const changed = global.activeProfiles[cli] !== ref;
    if (changed) commit(next);
    const override = local?.activeProfiles?.[cli] !== undefined || effective !== target;
    return { ok: true, cli, accountRef: ref, changed, ...(override && { projectOverride: effective.accountRef }) };
  });
}

function replaceAccountSection(source, accounts) {
  // Edit only the accounts member so policy notes and all other fields retain their original bytes.
  const { properties } = parseExpressionAt(source, 0, { ecmaVersion: 'latest' });
  const index = properties.findIndex(node => node.key.value === 'accounts');
  if (properties.findLastIndex(node => node.key.value === 'accounts') !== index) {
    throw new CommandError('invalid-policy', 'Policy contains duplicate accounts sections');
  }
  const { start, end, value } = properties[index];
  if (Object.keys(accounts).length === 0) {
    const next = properties[index + 1];
    const previous = properties[index - 1];
    if (next) return source.slice(0, start) + source.slice(next.start);
    return source.slice(0, previous?.end ?? start) + source.slice(end);
  }
  const indent = /^[\t ]*/.exec(source.slice(source.lastIndexOf('\n', start) + 1, start))[0];
  const unit = /^\r?\n([\t ]+)"/.exec(source.slice(value.start + 1))?.[1].slice(indent.length) ?? '';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const replacement = JSON.stringify(accounts, null, unit).replaceAll('\n', eol + indent);
  return source.slice(0, value.start) + replacement + source.slice(value.end);
}

function migrationPlan(global, projects) {
  const profiles = new Map(global.profiles.map(row => [profileKey(row), row]));
  const activeProfiles = { ...global.activeProfiles };
  const plans = [];
  for (const project of projects) {
    const path = join(project, '.project', 'policy.json');
    if (path === globalAccountsPath()) {
      throw new CommandError('invalid-arguments', 'The global account table and project policy need distinct paths');
    }
    const source = readText(path, null);
    const { accounts = {} } = readPolicy(project, { source });
    const rows = accounts.profiles ?? [];
    const agy = rows.filter(row => row.cli === 'agy');
    const imported = [];
    for (const row of agy) {
      const key = profileKey(row);
      const existing = profiles.get(key);
      if (!existing) {
        profiles.set(key, row);
        imported.push(row.accountRef);
      } else if (row.configDir !== existing.configDir || row.authAccount !== existing.authAccount) {
        throw new CommandError('account-conflict', `${path}: conflicting configDir or authAccount for ${key}`);
      }
    }
    const desired = accounts.activeProfiles?.agy ?? (agy.length === 1 ? agy[0].accountRef : undefined);
    activeProfiles.agy ??= desired;
    if (activeProfiles.agy === undefined) delete activeProfiles.agy;

    const retained = rows.filter(row => row.cli !== 'agy' || !isDeepStrictEqual(row, profiles.get(profileKey(row))));
    const next = { ...accounts };
    if (retained.length !== rows.length) {
      if (retained.length) next.profiles = retained;
      else delete next.profiles;
    }
    const activationConflict = desired && desired !== activeProfiles.agy;
    if (activationConflict && accounts.activeProfiles?.agy === undefined) {
      next.activeProfiles = { ...accounts.activeProfiles, agy: desired };
    } else if (accounts.activeProfiles?.agy !== undefined && !activationConflict) {
      next.activeProfiles = { ...accounts.activeProfiles };
      delete next.activeProfiles.agy;
      if (!Object.keys(next.activeProfiles).length) delete next.activeProfiles;
    }
    const changed = !isDeepStrictEqual(next, accounts);
    const result = { project, imported, removed: agy.filter(row => !retained.includes(row)).map(row => row.accountRef),
      ...(activationConflict && { activationConflict: { global: activeProfiles.agy, project: desired } }),
      remainingAccountKeys: Object.keys(next) };
    plans.push({ path, source, next, content: changed ? replaceAccountSection(source, next) : source, result });
  }
  const nextGlobal = { profiles: [...profiles.values()], activeProfiles };
  validateAccountProfiles(nextGlobal.profiles);
  for (const { next } of plans) mergeAccountSettings(nextGlobal, next);
  return { nextGlobal, plans, globalChanged: !isDeepStrictEqual(nextGlobal, global) };
}

async function migrateAccounts(dirs, values) {
  if (dirs.some(dir => !isAbsolute(dir)) || dirs.length && values.project !== undefined) {
    throw new CommandError('invalid-arguments', globalAccountsHelp[1]);
  }
  const projects = [...new Set(dirs.length ? dirs.map(dir => projectDirectory(dir)) : [projectDirectory(values.project)])];
  function migrate(global, commit) {
    const { nextGlobal, plans, globalChanged } = migrationPlan(global, projects);
    if (commit && globalChanged) commit(nextGlobal);
    for (const { path, source, content, result } of plans) {
      if (source === content) continue;
      if (!commit) {
        result.backup = path + '.bak-<timestamp>';
        continue;
      }
      const mode = lstatSync(path).mode & 0o777;
      if (readText(path, null) !== source) throw new CommandError('policy-changed', `${path} changed during migration; retry`);
      const stamp = new Date().toISOString().replaceAll(':', '-');
      result.backup = `${path}.bak-${stamp}-${randomUUID()}`;
      writeState(result.backup, source, { mode });
      writeState(path, content, { mode });
    }
    return { ok: true, dryRun: !commit, globalChanged, activeAgy: nextGlobal.activeProfiles.agy, projects: plans.map(plan => plan.result) };
  }
  const preview = await updateGlobalAccounts(migrate, { dryRun: true });
  if (!values.apply) return preview;
  return updateGlobalAccounts(migrate);
}

export async function runGlobalAccounts([verb, ...args], values) {
  if (verb === 'switch' && args.length === 2 && !values.apply) return switchAccount(...args, values);
  if (verb === 'migrate') return migrateAccounts(args, values);
  throw new CommandError('invalid-arguments', globalAccountsHelp.join('\n'));
}

export function formatGlobalAccounts(result) {
  if (!result.projects) {
    const status = result.changed ? 'Global activation updated' : 'Global activation already set';
    return `${status} for ${result.cli}:${result.accountRef}` +
      (result.projectOverride ? `; project override remains active: ${result.projectOverride}` : '');
  }
  return [result.dryRun ? 'Dry run' : 'Migration complete',
    ...result.projects.map(row => [row.project, `import ${row.imported.join(', ') || 'none'}`,
      `remove duplicates ${row.removed.join(', ') || 'none'}`, row.backup && `backup ${row.backup}`,
      row.activationConflict && `activation conflict: global ${row.activationConflict.global}, project retains ${row.activationConflict.project}`,
    ].filter(Boolean).join(' · ')),
    `Global agy activation: ${result.activeAgy ?? 'unset'}`].join('\n');
}
