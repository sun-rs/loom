// These names and their order are part of the historical JSON error messages.
const names = [
  'up', 'down', 'status', 'status --live',
  'send', 'todo', 'todo show', 'todo add',
  'todo done', 'card check', 'card handoff', 'card start',
  'card show', 'card resume', 'card keep', 'card release',
  'card reassign', 'gate show', 'gate pack', 'gate escalate',
  'gate pass', 'gate reject', 'gate finding', 'role show',
  'role spawn', 'role stop', 'role resume', 'role switch',
  'role rotate', 'role mark', 'rule', 'rule show',
  'rule status', 'rule scope', 'rule add', 'grant host',
  'grant tool', 'log', 'mem search', 'mem show',
  'mem proposals', 'project up', 'project recover', 'project resume',
  'worker resume', 'project pause', 'project unpause', 'admin accounts',
  'admin accounts add codex', 'admin accounts remove codex', 'admin accounts switch agy', 'admin accounts switch codex',
  'admin accounts codex reset-card consume', 'admin accounts codex magpie import', 'admin accounts codex magpie reconcile', 'admin accounts codex magpie export',
  'admin accounts codex magpie ack', 'admin accounts codex reset-card history', 'admin daemon', 'admin delivery',
  'admin doctor', 'admin doctor fixtures', 'admin lint', 'admin upgrade',
];
export const legacyGroups = new Set(names.map(name => name.split(' ')[0]));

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

export function legacyJsonHint(args, code, message, project) {
  const [group, action] = args;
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
    const suggestion = closest(legacyGroups.has(group) && action && !action.startsWith('-') ? group + ' ' + action : group, names);
    const example = suggestion + ' --help';
    return `\nDid you mean ${suggestion}?\nExample: loom ${example}`;
  }
  if (code === 'forbidden' || code === 'permission-denied') {
    return '\nUse loom help to see allowed commands. Ask the Leader to run loom card start TASK --wave W when needed.';
  }
  if (code === 'not-ready' || code === 'state-conflict') return '\nCheck the current state with loom status or loom card show TASK.';
  return '';
}
