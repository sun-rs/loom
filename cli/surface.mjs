import { roles } from '../index/index.mjs';
import { CommandError } from './sessions.mjs';
import { legacyGroups } from './legacy-json-error.mjs';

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

const route = (command, args, path, extra) => ({ command, args, path, ...extra });
const simple = {
  card: { check: 'worker-check', handoff: 'worker-handoff', reassign: 'worker-handoff', keep: 'keep', release: 'release', show: 'state' },
  gate: { finding: 'audit-findings', escalate: 'escalate' },
  role: { show: 'state', spawn: 'spawn', stop: 'stop', resume: 'resume', switch: 'switch' },
  admin: { accounts: 'accounts', daemon: 'daemon', delivery: 'delivery-admin', doctor: 'doctor', lint: 'lint', upgrade: 'upgrade' },
  project: { recover: 'recover', pause: 'pause', unpause: 'pause' },
};
const internal = new Set(['notifications', 'layout', 'handover', 'rotation-policy', 'mem', 'daemon', 'upgrade']);

export function routeCommand(argv, { mode } = {}) {
  const [group, action, ...rest] = argv;
  const args = argv.slice(1);
  const legacy = legacySpelling(argv);
  if (legacy) {
    if (group === 'rotate' && action === 'self') return route('rotate', ['--self', ...rest], legacy.path, legacy);
    if (group === 'ls' && mode !== 'json') return route('status', args, legacy.path, legacy);
    if (group === 'memory' && action === 'search' && process.env.LOOM_PROJECT && process.env.LOOM_ADDR) return route('mem', args, legacy.path, legacy);
    // Legacy JSON consumers read the notification ledger, including non-todo events.
    if (group === 'notifications' && legacy.path === 'todo' && mode !== 'json') return route('todo', args, 'todo', legacy);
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
    const [target, ...options] = rest;
    if (target === '--abort') return route('rotation-policy', ['abort', ...options], path);
    if (target === 'self') return route('rotate', ['--self', ...options], path);
    if (target === '--self' || target === undefined) return route('rotate', rest, path);
    return route('rotate', ['--target', ...rest], path);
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
  if (legacyGroups.has(group)) invalid('Unknown verb: ' + path);
  invalid('Unknown command: ' + group);
}

function withoutOption(args, name) {
  return args.filter((arg, i) => arg !== name && !arg.startsWith(name + '=') && args[i - 1] !== name);
}
