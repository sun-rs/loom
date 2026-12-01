import { roles } from '../index/index.mjs';
import { CommandError } from './sessions.mjs';
import { manualClis } from './launch.mjs';

// The user account table and the daemon's managed account operations have separate entry points.
export const globalAccountsHelp = [
  'loom accounts switch <cli> <accountRef> [--project DIR] [--json]',
  'loom accounts migrate [PROJECT_DIR …] [--apply] [--json]',
  'Migration previews agy imports and policy backups by default. Use --apply to write.',
  'Account table: LOOM_ACCOUNTS_FILE, or accounts.json under LOOM_HOME (default ~/.loom in the real user home).',
];

const everyone = ['super', 'leader', 'auditor', 'worker'];
const senior = ['super', 'leader', 'auditor'];
const leader = ['super', 'leader'];
const superOnly = ['super'];
const auditor = ['auditor'];
const entries = [
  ['up', '', superOnly], ['down', '', superOnly], ['status', '[--json] [--all] [--section deliveries|todos|roles|accounts|roster] | --view roster | --live | --cost', everyone],
  ['status --live', '[--project DIR | --all] [--once]', everyone],
  ['send', 'TARGET TEXT', everyone], ['todo', '[--owner ROLE] [--overdue]', everyone],
  ['todo show', 'ID', everyone], ['todo add', 'TEXT --owner ROLE --due 2h [--kind KIND]', senior], ['todo done', 'ID --reason TEXT', senior],
  ['card check', '', ['worker']], ['card handoff', '--wip TEXT --passed TEXT --pending TEXT', ['worker']],
  ['card start', 'TASK --wave W [--tier sandbox|integration|host]', leader],
  ['card show', 'TASK [--evidence | --log | --diff]', everyone],
  ['card resume', 'TASK | ADDR --tier host', leader], ['card keep', 'TASK', leader], ['card release', 'TASK', leader],
  ['card reassign', 'TASK --reason REASON [--evidence FILE[:LINE]]', ['leader']],
  ['gate show', 'ID', everyone], ['gate pack', 'ID', ['leader']], ['gate escalate', 'ID --reason TEXT --evidence FILE[:LINE]', ['leader']],
  ['gate pass', 'ID [--candidate SHA]', ['auditor', 'super']], ['gate reject', 'ID --reason TEXT', auditor],
  ['gate finding', 'PHASE', auditor],
  ['role show', 'ROLE', everyone], ['role spawn', 'ROLE', superOnly], ['role stop', 'ROLE', leader],
  ['role resume', 'ROLE', superOnly], ['role switch', 'ROLE --to PROFILE', superOnly],
  ['role rotate', 'self|ROLE [--prepare]', senior], ['role mark', 'ROLE --kind KIND --evidence FILE[:LINE]', senior],
  ['rule', '', everyone], ['rule show', 'NUMBER', everyone], ['rule status', '[--role ROLE]', everyone],
  ['rule scope', '--phase PHASE | --goal GOAL', senior], ['rule add', '--kind KIND', superOnly],
  ['grant host', 'TASK --reason TEXT [--write PATH]...', ['leader', 'auditor']], ['grant tool', '--file FILE --lines START-END', auditor],
  ['log', '[TARGET] [--wave W] [--grep WORD] [--since TIME]', everyone],
  ['mem search', 'QUERY', senior], ['mem show', 'ID', everyone], ['mem proposals', 'list|approve|reject', superOnly],
  ['project up', '[DIR]', superOnly], ['project recover', '', superOnly], ['project resume', '[DIR]', superOnly],
  ['worker resume', '[TASK|ADDR]', senior],
  ['project pause', '--reason TEXT', superOnly], ['project unpause', '', superOnly],
  ['admin accounts', '[--json]', everyone],
  ['admin accounts add codex', '--from-home DIR [--alias NAME] [--codex-home DIR] [--json]', superOnly],
  ['admin accounts remove codex', '<account> [--json]', superOnly],
  ['admin accounts switch agy', '<accountRef> [--json]', superOnly],
  ['admin accounts switch codex', '<account> [--codex-home DIR] [--json]', superOnly],
  ['admin accounts codex reset-card consume', '[account] [--card ID] [--confirm] [--codex-home DIR] [--json]', superOnly],
  ['admin accounts codex magpie import', '<magpie-id> --from-logins FILE --operation-id UUID --confirm-source-paused [--json]', superOnly],
  ['admin accounts codex magpie reconcile', '[--json]', superOnly],
  ['admin accounts codex magpie export', '<account-ref> --output FILE --operation-id UUID [--json]', superOnly],
  ['admin accounts codex magpie ack', '--operation-id UUID --confirm-received [--json]', superOnly],
  ['admin accounts codex reset-card history', '[--json]', superOnly],
  ['admin daemon', 'start|stop|restart|status', superOnly],
  ['admin delivery', 'mark-delivered|cancel ID --reason TEXT | release ID [--reason TEXT] | check [--json]', superOnly],
  ['admin doctor', '', senior], ['admin doctor fixtures', '[--execute ID...]', superOnly], ['admin lint', '', senior], ['admin upgrade', '--release DIR [--check] | --status | --post-check', superOnly],
];

const groups = new Set(entries.map(([name]) => name.split(' ')[0]));
const obsolete = {
  notifications: 'todo', tui: 'status --live', ls: 'status', cost: 'status --cost', accounts: 'admin accounts',
  spawn: 'card start', assign: 'card resume', keep: 'card keep', release: 'card release',
  'worker-check': 'card check', 'worker-handoff': 'card handoff', state: 'card show', escalate: 'gate escalate',
  'audit-findings': 'gate finding', stop: 'role stop', resume: 'role resume', switch: 'role switch',
  rotate: 'role rotate', handover: 'internal handover', 'rotation-policy': 'rule add',
  'senior-tool': 'grant tool', hist: 'log', memory: 'mem search', recover: 'project recover',
  pause: 'project pause', super: 'down', daemon: 'admin daemon', upgrade: 'admin upgrade', doctor: 'admin doctor',
  lint: 'admin lint', layout: 'internal layout',
};
export const supportedAliases = Object.freeze([...Object.keys(obsolete), 'up --project', 'grant task host',
  'mem write', 'mem update', 'mem invalidate']);

function option(args, name) {
  const index = args.findIndex(arg => arg === name || arg.startsWith(name + '='));
  if (index !== -1) return args[index] === name ? args[index + 1] : args[index].slice(name.length + 1);
}
const has = (args, name) => args.some(arg => arg === name || arg.startsWith(name + '='));
const replace = (args, oldName, newName) => args.map(arg =>
  arg === oldName || arg.startsWith(oldName + '=') ? newName + arg.slice(oldName.length) : arg);
const invalid = message => { throw new CommandError('invalid-arguments', message); };

function legacyPath(command, args) {
  if (command === 'spawn' && args[0] !== 'worker') return 'role spawn';
  if (command === 'state' && roles.includes(args[0])) return 'role show';
  if (command === 'resume' && has(args, '--tier')) return 'card resume';
  if (command === 'worker-handoff' && args[0] && !args[0].startsWith('-')) return 'card reassign';
  if (command === 'pause' && has(args, '--clear')) return 'project unpause';
  if (command === 'super' && has(args, '--terminal')) return 'up --adopt';
  if (command === 'daemon' && has(args, '--foreground')) return 'internal daemon';
  if (command === 'upgrade' && has(args, '--holder')) return 'internal upgrade';
  if (command === 'notifications') {
    if (has(args, '--take')) return 'internal notifications --take';
    if (has(args, '--gate-complete')) return 'gate pass';
    if (has(args, '--resolve-decision')) return 'todo done';
    if (has(args, '--complete') || has(args, '--needs-decision')) return 'todo add';
  }
  if (command === 'rotation-policy') {
    if (['verify', 'verify-note', 'verify-decision', 'abort', 'profile'].includes(args[0])) return 'internal rotation-policy';
    if (args[0] === 'scope') return 'rule scope';
    if (['error', 'incident', 'spot-check', 'audit'].includes(args[0])) return 'role mark';
  }
  return obsolete[command];
}

export function legacySpelling(args) {
  const [command, ...rest] = args;
  const path = Object.hasOwn(obsolete, command) && legacyPath(command, rest);
  if (path) return { alias: command, path };
  if (command === 'up' && has(rest, '--project') && !has(rest, '--adopt')) return { alias: 'up --project', path: 'project up' };
  if (command === 'grant' && rest[1] === 'host') return { alias: 'grant task host', path: 'grant host' };
  if (command === 'mem' && ['write', 'update', 'invalidate'].includes(rest[0])) {
    return { alias: 'mem ' + rest[0], path: 'internal mem ' + rest[0] };
  }
}

export function publicHelp(role, advanced = false, group) {
  const visible = entries.filter(([name, , allowed]) => (!role || advanced || allowed.includes(role)) &&
    (!group || name === group || name.startsWith(group + ' ')));
  const lines = visible.map(([name, usage]) =>
    'loom ' + name + (usage ? ' ' + usage.replace(/^(?![<\[-])([^ ]+)/, '<$1>') : ''));
  for (const cli of manualClis.filter(cli => !group || group === cli)) {
    lines.push(`loom ${cli} [CLI args…]`);
  }
  if (manualClis.includes(group)) {
    lines.push('Passes every argument verbatim to the native CLI, including --help and --.',
      'Reads the user account table (see loom help accounts).',
      'Runs in the current hc terminal or creates a terminal in the local space named 用户.',
      'Loom clears HC_TERMINAL_ID before launching the CLI, so commands like hc get need an explicit terminal ID.');
  }
  if (group === 'accounts' || group?.startsWith('accounts ')) lines.push(...globalAccountsHelp);
  else if (!group) lines.push(...globalAccountsHelp.slice(0, 2));
  if (!role && !group) {
    const publicAliases = Object.keys(obsolete).filter(alias => !['layout', 'handover'].includes(alias));
    lines.push('Compatible spellings:', ...publicAliases.map(alias => 'loom ' + alias));
  }
  if (advanced && (!group || group === 'card' || group === 'card start' || group === 'role spawn')) {
    lines.push('Advanced launch options: --cwd DIR --cli CLI --model MODEL --effort EFFORT --handover-from ADDR --trust-workspace');
  }
  if (!group) lines.push('Use --project DIR to select an absolute project path.', 'Read output supports --json and --all.');
  return lines;
}

const route = (command, args, path, extra) => ({ command, args, path, ...extra });
const simple = {
  card: { check: 'worker-check', handoff: 'worker-handoff', reassign: 'worker-handoff', keep: 'keep', release: 'release', show: 'state' },
  gate: { finding: 'audit-findings', escalate: 'escalate' },
  role: { show: 'state', spawn: 'spawn', stop: 'stop', resume: 'resume', switch: 'switch' },
  admin: { accounts: 'accounts', daemon: 'daemon', delivery: 'delivery-admin', doctor: 'doctor', lint: 'lint', upgrade: 'upgrade' },
  project: { recover: 'recover', pause: 'pause', unpause: 'pause' },
};
const internal = new Set(['notifications', 'layout', 'handover', 'rotation-policy', 'mem', 'daemon', 'upgrade']);

export function routeCommand(argv) {
  const [group, action, ...rest] = argv;
  const args = argv.slice(1);
  const legacy = legacySpelling(argv);
  if (legacy) {
    if (group === 'ls' && !has(args, '--json')) return route('status', args, legacy.path, legacy);
    if (group === 'memory' && action === 'search' && process.env.LOOM_PROJECT && process.env.LOOM_ADDR) return route('mem', args, legacy.path, legacy);
    // Legacy JSON consumers read the notification ledger, including non-todo events.
    if (group === 'notifications' && legacy.path === 'todo' && !has(args, '--json')) return route('todo', args, 'todo', legacy);
    return route(group, args, legacy.path, legacy);
  }
  const path = [group, action].filter(Boolean).join(' ');
  if (group === 'internal') {
    if (!internal.has(action)) invalid('Unknown internal command');
    if (action === 'notifications' && !has(rest, '--take') || action === 'daemon' &&
        (rest[0] !== 'start' || !has(rest, '--foreground')) ||
        action === 'upgrade' && !has(rest, '--holder') ||
        action === 'mem' && !['write', 'update', 'invalidate'].includes(rest[0])) invalid('Use an internal action');
    return route(action, action === 'upgrade' ? replace(rest, '--release', '--to') : rest, path);
  }
  if (group === 'status') {
    const live = has(args, '--live'), cost = has(args, '--cost');
    if (live && cost) invalid('Choose one of --live or --cost');
    if ((live || cost) && has(args, '--section')) invalid('--section requires snapshot status');
    if (live || cost) return route(live ? 'tui' : 'cost', args.filter(arg => arg !== (live ? '--live' : '--cost')),
      live ? 'status --live' : 'status --cost');
  }
  if (group === 'up' && has(args, '--adopt')) {
    return route('super', replace(args, '--adopt', '--terminal'), 'up --adopt');
  }
  if (group === 'down') return route('super', ['--close', ...args], 'down');
  if (group === 'grant' && action === 'host') return route('grant', [action, ...rest], path);
  if (group === 'grant' && action === 'tool') return route('senior-tool', rest, path);
  if (group === 'log') return route('hist', roles.includes(action) ? ['--role', ...args] : args, 'log', { combinedLog: true });
  if (group === 'card' && action === 'start') return route('card-start', rest, path);
  if (group === 'card' && action === 'resume') {
    return has(rest, '--tier') ? route('resume', rest, path) : route('assign', ['--resume-attempt', ...rest], path);
  }
  if (group === 'card' && action === 'show' && ['--evidence', '--log', '--diff'].some(flag => has(rest, flag))) {
    return route('card-evidence', rest, path);
  }
  if (group === 'gate' && action === 'pass') return route('notifications', ['--gate-complete', ...rest], path);
  if (group === 'role' && action === 'rotate') {
    if (rest[0] === '--abort') return route('rotation-policy', ['abort', ...rest.slice(1)], path);
    return route('rotate', rest[0] === 'self' ? ['--self', ...rest.slice(1)] : ['--target', ...rest], path);
  }
  if (group === 'role' && action === 'mark') {
    const kind = option(rest, '--kind');
    if (!has(rest, '--kind') || !['error', 'incident', 'spot-check', 'audit'].includes(kind)) invalid('Choose a valid --kind');
    return route('rotation-policy', [kind, '--target', rest[0], ...withoutOption(rest.slice(1), '--kind')], path);
  }
  if (group === 'rule' && action === 'add') {
    const kind = option(rest, '--kind');
    if (!has(rest, '--kind') || !['ruling', 'correction', 'constraint', 'rule-change'].includes(kind)) invalid('Choose a valid --kind');
    return route('rotation-policy', [kind, ...withoutOption(rest, '--kind')], path);
  }
  if (group === 'rule' && action === 'scope') return route('rotation-policy', ['scope', ...rest], path);
  if (group === 'admin' && action === 'upgrade' && has(rest, '--to')) invalid('Select a release with --release DIR');
  if (group === 'admin' && action === 'accounts') {
    if (rest[0] === 'refresh') return route('accounts', ['--refresh', ...rest.slice(1)], path);
    if (has(rest, '--refresh')) invalid('Use loom admin accounts refresh');
  }
  if (group === 'admin' && action === 'doctor') {
    if (rest[0] === 'fix') return route('doctor', ['--fix', ...rest.slice(1)], path);
    if (has(rest, '--fix')) invalid('Use loom admin doctor fix');
  }
  if (Object.hasOwn(simple, group) && Object.hasOwn(simple[group], action)) {
    const normalized = group === 'project' && action === 'unpause' ? ['--clear', ...rest] :
      group === 'admin' && action === 'upgrade' ? replace(rest, '--release', '--to') : rest;
    return route(simple[group][action], normalized, path);
  }
  if (group === 'gate' && ['show', 'reject'].includes(action)) return route('gate-disposition', [action, ...rest], path);
  if (group === 'worker' && action === 'resume') return route('worker-resume', rest, path);
  if (group === 'project' && ['up', 'resume'].includes(action) || group === 'gate' && action === 'pack' ||
      ['up', 'status', 'send', 'todo', 'rule', 'mem'].includes(group)) return route(group, args, group);
  if (groups.has(group)) invalid('Unknown verb: ' + path);
  invalid('Unknown command: ' + group);
}

function withoutOption(args, name) {
  return args.filter((arg, i) => arg !== name && !arg.startsWith(name + '=') && args[i - 1] !== name);
}

function distance(first, second) {
  let row = Array.from({ length: second.length + 1 }, (_, i) => i);
  for (const [i, left] of [...first].entries()) {
    const next = [i + 1];
    for (const [j, right] of [...second].entries()) {
      next.push(Math.min(row[j] + Number(left !== right), row[j + 1] + 1, next[j] + 1));
      if (i && j && left === second[j - 1] && first[i - 1] === right) next[j + 1] = Math.min(next[j + 1], row[j - 1] + 1);
    }
    row = next;
  }
  return row.at(-1);
}

const knownOptions = ['--project', '--json', '--all', '--owner', '--overdue', '--due', '--ttl', '--reason', '--evidence',
  '--wave', '--grep', '--since', '--tier', '--deliver', '--barrier', '--release', '--phase', '--candidate', '--kind'];
const closest = (input, names) => names.reduce((best, name) => distance(input, name) < distance(input, best) ? name : best);

export function guidance(args, code, message, project) {
  const [group, action] = args;
  const names = entries.map(([name]) => name);
  const prefix = names.includes(group + ' ' + action) ? group + ' ' + action : group;
  if (code === 'invalid-arguments') {
    if (/absolute project|absolute.*directory|Project directory does not exist/i.test(message)) {
      return `\nExample: loom ${prefix} --project ${JSON.stringify(project).replace(/^"([^"\s]+)"$/, '$1')}`;
    }
    const unknownOption = /Unknown option '([^']+)'/.exec(message)?.[1];
    if (unknownOption) {
      const correct = closest(unknownOption, knownOptions);
      const example = args.map(arg => arg === unknownOption ? correct : arg).join(' ');
      return `\nDid you mean ${correct}?\nExample: loom ${example}`;
    }
    const suggestion = closest(groups.has(group) && action && !action.startsWith('-') ? group + ' ' + action : group, names);
    const example = suggestion + ' --help';
    return `\nDid you mean ${suggestion}?\nExample: loom ${example}`;
  }
  if (code === 'forbidden' || code === 'permission-denied') {
    return '\nUse loom help to see allowed commands. Ask the Leader to run loom card start TASK --wave W when needed.';
  }
  if (code === 'not-ready' || code === 'state-conflict') return '\nCheck the current state with loom status or loom card show TASK.';
  return '';
}
