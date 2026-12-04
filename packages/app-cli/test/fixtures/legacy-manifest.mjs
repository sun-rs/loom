import { loadManifest } from '../../src/manifest.mjs';

const roles = ['super', 'leader', 'auditor', 'worker'];
const [superRole, leader, auditor, worker] = roles;
const senior = [superRole, leader, auditor];
const leaders = [superRole, leader];
const superOnly = [superRole];
const auditors = [auditor];
const leadersOnly = [leader];
const workers = [worker];

const flag = (name, summary, extra) => ({ name, summary, type: 'boolean', ...extra });
const option = (name, summary, extra) => ({ name, summary, type: 'string', ...extra });
const param = (name, summary, extra) => ({ name, summary, required: true, ...extra });
const need = (name, summary, extra) => option(name, summary, { required: true, ...extra });
const pick = (name, summary, values, extra) => option(name, summary, { values, ...extra });
const extra = { advanced: true };
const absolute = { format: 'absolute-path' };
const positive = { format: 'positive-integer' };
const nonblank = { format: 'nonblank' };
const project = option('project', 'Select the project root (absolute or relative to the current directory).', { ...nonblank, valueName: 'DIR' });
const all = flag('all', 'Include detailed or historical entries.');
const reason = option('reason', 'Explain the action.', nonblank);
const requiredReason = { ...reason, required: true };
const evidence = option('evidence', 'Reference evidence by file and line.', { valueName: 'FILE[:LINE]' });
const candidate = option('candidate', 'Select the candidate revision.', { valueName: 'REF' });
const target = param('target', 'Role, task, or session address.');
const id = param('id', 'Identifier.');
const task = param('task', 'Card ID.');
const role = param('role', 'Role or session address.');
const pathWords = path => path.split(' ').filter(Boolean);
const exclusive = (...options) => ({ kind: 'exclusive', options });
const oneOf = (...options) => ({ kind: 'one-of', options });
const requires = (option, ...options) => ({ kind: 'requires', when: { option }, options });
const forbids = (option, ...options) => ({ kind: 'forbids', when: { option }, options });
const when = (kind, option, equals, ...options) => ({ kind, when: { option, equals }, options });
const example = (...args) => ({ args });
const exampleId = [example('EXAMPLE')];

const commands = [];
function command(path, summary, declaration = {}) {
  const { json, human = 'text', topics, ...spec } = declaration;
  commands.push({
    path: pathWords(path), summary, ...spec,
    output: { human, ...(json && { json: typeof json === 'string' ? json : (path.replaceAll(' ', '-') + '-v1') }) },
    ...(topics && { skillTopics: topics }),
  });
}

function group(path, summary, spec) {
  command(path, summary, { subcommandsOnly: true, ...spec });
}

const statusSections = ['deliveries', 'todos', 'roles', 'accounts', 'roster'];
const live = flag('live', 'Open the interactive status view.');
const cost = flag('cost', 'Show session and project consumption estimates.');
const once = flag('once', 'Draw the live view once.');

group('', 'Operate and inspect Loom projects.', { examples: [example('status')] });
command('status', 'Summarize the current project, or show registered projects and global quota.', {
  json: true, human: 'status', topics: ['status'],
  options: [project, pick('section', 'Show one status section.', statusSections), all, live, once, cost,
    pick('view', 'Use the compatible roster view spelling.', ['roster'], extra),
    option('offset', 'Skip roster entries.', extra), option('limit', 'Limit roster entries.', extra)],
  conditions: [exclusive('live', 'cost'), forbids('cost', 'section'), requires('once', 'live'),
    forbids('live', 'section', 'json'), { ...exclusive('project', 'all'), when: { option: 'live' } }],
  examples: [example('--section', 'todos'), example('--live', '--once'), example('--cost')],
});

for (const cli of ['agy', 'claude', 'codex', 'opencode', 'kimi']) {
  command(cli, 'Launch the native ' + cli + ' CLI with the user account table.', {
    effect: 'dangerous', dispatch: 'native-cli',
    params: [param('cli-args', 'Arguments pass through verbatim, including --help and --. In hc, Loom launches in the current terminal and clears HC_TERMINAL_ID for the child. Otherwise it opens a terminal in 用户.', { required: false, rest: true })],
    examples: [example()],
  });
}

const launch = [
  option('cwd', 'Set the launch working directory.', { ...extra, ...absolute, valueName: 'DIR' }),
  option('cli', 'Select the runtime CLI.', extra), option('model', 'Select the runtime model.', extra),
  option('effort', 'Set the model reasoning effort.', extra),
  option('cli-version', 'Select a runtime version.', extra),
  option('entry', 'Set the runtime entry path.', extra), option('account-dir', 'Select the runtime account directory.', extra),
  option('timeout-ms', 'Set the launch timeout in milliseconds.', { ...extra, ...positive }),
];
command('up', 'Start or reopen Super.', {
  roles: superOnly, effect: 'dangerous', json: true, topics: ['project'],
  options: [project, flag('resume', 'Resume the existing Super session.'), flag('fresh', 'Start a fresh Super session.'),
    option('adopt', 'Adopt an existing terminal address.'), ...launch],
  conditions: [exclusive('resume', 'fresh', 'adopt')], examples: [example('--resume')],
});
command('down', 'Close the Super view.', { roles: superOnly, effect: 'dangerous', topics: ['project'], options: [reason], examples: [example()] });

command('send', 'Send a message to a session.', {
  effect: 'write', json: true, human: 'receipt', topics: ['delivery'],
  params: [param('target', 'Recipient address.'), param('message', 'Message text.', nonblank)],
  options: [project, pick('mode', 'Choose the delivery mode.', ['queue', 'steer', 'interrupt']),
    option('from', 'Select the sender with LOOM_EXTERNAL_SUPER=1. Managed sends use the authenticated session.', { valueName: 'ADDR' }),
    flag('expect-reply', 'Request an inbox reply.'), flag('wait', 'Wait for a reply from an external session. Managed sessions use --expect-reply.'),
    flag('urgent', 'Mark an eligible steer request urgent.', extra),
    flag('next-card', 'Reuse the same Worker worktree for an eligible adjacent card.', extra),
    { ...reason, ...extra }, option('id', 'Set the idempotent request identifier.', { ...extra, valueName: 'UUID' }),
    option('batch', 'Set the continuation batch identifier.', { ...extra, valueName: 'UUID' }),
    option('batch-size', 'Set the number of batch members.', { ...extra, ...positive, valueName: 'N' })],
  conditions: [exclusive('expect-reply', 'wait'), requires('batch', 'batch-size'), requires('batch-size', 'batch')],
  examples: [example('worker', 'Please return the card result.')],
});

const todoRead = [project, all, pick('owner', 'Filter by owner.', roles), flag('overdue', 'Include only overdue items.')];
group('todo', 'Read and manage project to-dos.', {
  dispatch: 'todo', json: true, human: 'list', topics: ['work'], options: todoRead, examples: [example('--owner', 'leader'), example('--overdue')],
});
command('todo list', 'List project to-dos.', { options: todoRead, json: 'todo-v1', human: 'list', examples: [example()] });
command('todo show', 'Show a to-do by ID.', {
  params: [id], options: todoRead, json: true, topics: ['work'], examples: [example('example-todo')],
});
command('todo add', 'Record a to-do or a decision request.', {
  roles: senior, effect: 'write', json: true, params: [param('text', 'To-do subject.', nonblank)],
  options: [project, pick('owner', 'Assign an owner.', roles), option('due', 'Set a duration such as 30m.'),
    option('kind', 'Select the to-do kind.'), option('phase', 'Select the phase for a completion notice.'), reason],
  conditions: [when('requires', 'kind', 'phase-complete', 'phase'), requires('due', 'owner')],
  examples: [example('Review the evidence', '--owner', 'auditor', '--due', '2h')],
});
command('todo done', 'Resolve a to-do.', {
  roles: senior, effect: 'write', json: true, params: [id], options: [project, requiredReason],
  examples: [example('example-todo', '--reason', 'Evidence reviewed')],
});

group('card', 'Inspect, run, and hand off work cards.');
command('card check', 'Verify the current card binding and baseline.', {
  roles: workers, effect: 'write', topics: ['card', 'worker-resume'], options: [project], examples: [example()],
});
const handoff = ['wip', 'passed', 'pending'].map(name => need(name, {
  wip: 'Describe work in progress.', passed: 'Record completed checks.', pending: 'Record remaining work.',
}[name]));
command('card handoff', 'Record progress at a step boundary.', {
  roles: workers, effect: 'write', topics: ['card', 'worker-resume'], options: [project, ...handoff],
  examples: [example('--wip', 'Module ready', '--passed', 'Unit tests', '--pending', 'Review')],
});

const launchControl = [
  ...launch.filter(item => ['cwd', 'cli', 'model', 'effort'].includes(item.name)),
  option('wave', 'Select the wave ID.'), option('task', 'Select the task ID.'),
  option('parent', 'Select the parent address.', extra), option('handover-from', 'Select the outgoing role address.', extra),
  option('resume-session', 'Resume a resident native session.', { ...extra, valueName: 'ID' }),
  pick('tier', 'Choose the execution tier.', ['sandbox', 'integration', 'host']),
  pick('mode', 'Choose the launch mode.', ['tui', 'headless'], extra),
  pick('deliver', 'Choose the result delivery mode.', ['stream', 'barrier'], extra),
  option('barrier', 'Name the delivery barrier.', extra), flag('trust-workspace', 'Mark the workspace trusted.', extra),
  flag('expect-red', 'Declare expected failing validation.', extra),
  flag('integration', 'Use the integration tier.', extra), flag('keep-warm', 'Keep the worker resident.', extra),
  reason,
];
const launchConditions = [exclusive('tier', 'integration'), when('requires', 'deliver', 'barrier', 'barrier')];
const prompt = param('prompt', 'Optional launch prompt.', { required: false });
command('card start', 'Dispatch a card in a worktree.', {
  roles: leaders, effect: 'dangerous', json: true, topics: ['card'], params: [task, prompt],
  options: [project, ...launchControl.filter(item => item.name !== 'task').map(item =>
    item.name === 'wave' ? { ...item, required: true } : item)],
  conditions: launchConditions,
  examples: [example('EXAMPLE', '--wave', 'WAVE', '--cwd', '/example/worktree', 'Inspect the card')],
});
command('card show', 'Show the card state or a selected evidence view.', {
  params: [task, param('file', 'Optional file for the diff view.', { required: false })],
  options: [project, all, flag('evidence', 'Show acceptance evidence.'), flag('log', 'Show the card log.'),
    flag('diff', 'Show the card diff.'), option('tail', 'Limit log lines.', { ...positive, valueName: 'N' })],
  conditions: [exclusive('evidence', 'log', 'diff'), { ...requires('tail', 'log'), rule: 'tail-needs-log' }],
  errorRules: { 'tail-needs-log': { message: '--tail requires --log.', code: 'invalid-arguments', exitCode: 2 } },
  json: true, topics: ['card', 'worker-resume'], examples: [example('EXAMPLE'), example('EXAMPLE', '--evidence')],
});
command('card resume', 'Resume a previous card attempt.', {
  roles: leaders, effect: 'dangerous', params: [task], options: [project, reason,
    pick('tier', 'Resume in the selected tier.', ['host']), ...launch.filter(item => item.name !== 'effort')],
  json: 'card-resume-host-v1', topics: ['worker-resume'], examples: [example('EXAMPLE')],
});
command('card keep', 'Keep a card worker resident.', {
  roles: leaders, effect: 'write', params: [task], options: [project, flag('clear', 'Clear the keep request.')], examples: exampleId,
});
command('card release', 'Release a card worker.', { roles: leaders, effect: 'dangerous', params: [task], options: [project], examples: exampleId });
command('card reassign', 'Rotate an existing card attempt to a different worker.', {
  roles: leadersOnly, effect: 'dangerous', params: [task], options: [project, requiredReason, evidence], examples: [example('EXAMPLE', '--reason', 'no-progress')],
});

group('gate', 'Inspect and advance review gates.');
const gateSpec = [project, candidate, option('base', 'Set the baseline revision.'), option('question', 'Record the review question.'),
  option('round', 'Select a positive round number.', { ...positive, valueName: 'N' })];
command('gate show', 'Show a review gate.', {
  params: [id], options: [project, all], json: true, topics: ['gate'], examples: [example('EXAMPLE')],
});
command('gate pack', 'Prepare the evidence for a gate round.', {
  roles: leadersOnly, effect: 'write', params: [id], options: [...gateSpec, flag('reuse', 'Reuse an existing round.'), evidence,
    option('conflict', 'Describe the review conflict.', extra), option('reviewer', 'Set the legacy review recipient.', extra)],
  conditions: [forbids('reuse', 'base', 'candidate', 'question')], json: true, topics: ['gate'], examples: [example('EXAMPLE')],
});
command('gate escalate', 'Escalate a reproducible gate finding.', {
  roles: leadersOnly, effect: 'write', params: [id], options: [...gateSpec.filter(item => item.name !== 'question'),
    requiredReason, { ...evidence, required: true }],
  examples: [example('EXAMPLE', '--reason', 'assertion', '--evidence', 'test.mjs:12')],
});
command('gate pass', 'Record a gate pass.', { roles: [auditor, superRole], effect: 'write', params: [id], options: [project, candidate], examples: exampleId });
command('gate reject', 'Record a gate rejection.', {
  roles: auditors, effect: 'write', params: [id], options: [project, all, requiredReason], json: true, examples: [example('EXAMPLE', '--reason', 'Missing replay evidence')],
});
command('gate finding', 'List or record phase findings.', {
  roles: auditors, effect: 'write', params: [param('phase', 'Phase ID.')], options: [project, option('id', 'Select the finding.'),
    option('category', 'Set the finding category.'), evidence, option('regression', 'Reference a project-relative regression test.')],
  conditions: [requires('category', 'id', 'evidence'), requires('regression', 'id')],
  topics: ['gate'], examples: [example('EXAMPLE')],
});

group('role', 'Inspect or manage role sessions.');
command('role show', 'Show a role session.', {
  params: [role], options: [project, all], topics: ['roles'], json: true, examples: [example('worker')],
});
command('role spawn', 'Launch a session for a role.', {
  roles: superOnly, effect: 'dangerous', json: true, params: [{ ...role, values: roles }, prompt], topics: ['roles'],
  options: [project, ...launchControl], conditions: launchConditions,
  examples: [example('leader', 'Review the project', '--cwd', '/example/worktree')],
});
command('role stop', 'Stop a role session.', { roles: leaders, effect: 'dangerous', json: true, params: [role], options: [project], examples: [example('leader')] });
command('role resume', 'Resume a resident role session.', {
  roles: superOnly, effect: 'dangerous', params: [role], options: [project, ...launch.filter(item => item.name !== 'effort')], json: true, examples: [example('leader')],
});
command('role switch', 'Switch the runtime profile of a role.', {
  roles: superOnly, effect: 'dangerous', params: [{ ...role, values: roles.slice(1) }],
  options: [project, need('to', 'Select the runtime profile.', { valueName: 'PROFILE' })], examples: [example('leader', '--to', '1')],
});
command('role rotate', 'Use loom role rotate auditor --project <DIR> for a named project target.', {
  roles: senior, effect: 'dangerous', json: true, params: [{ ...target, required: false }],
  options: [{ ...project, summary: 'Required for project roles, tasks, and addresses. Self uses its own LOOM_PROJECT. Super may omit this option.' }, reason,
    flag('prepare', 'Prepare the successor briefing.'), flag('passive', 'Select passive rotation.'),
    flag('abort', 'Abort a prepared rotation.'), ...launch.filter(item => ['cli', 'model', 'effort'].includes(item.name))],
  conditions: [exclusive('prepare', 'reason')],
  examples: [example('auditor', '--project', '/example/project'), example('self'), example('super')],
});
const ruleKinds = ['ruling', 'correction', 'constraint', 'rule-change'];
const markKinds = ['error', 'incident', 'spot-check', 'audit'];
const policyOptions = [project, option('id', 'Select the policy record.'), option('detail', 'Describe the action.'),
  evidence, option('verdict', 'Record the verdict.'), option('phase', 'Select the phase.'), option('goal', 'Select the goal.'),
  option('version', 'Select the policy version.'), option('supersedes', 'Identify the superseded record.'),
  option('delivery', 'Select the delivery ID.'), candidate];
command('role mark', 'Record an incident or audit observation.', {
  roles: senior, effect: 'write', params: [role], options: [...policyOptions, pick('kind', 'Select the record kind.', markKinds, { required: true })],
  examples: [example('leader', '--kind', 'error', '--detail', 'Reproducible error', '--evidence', 'REPORT.md:1')],
});
group('rule', 'Read and manage rulings.', {
  dispatch: 'rule', options: [project, all], json: true, topics: ['rulings'], examples: [example('status')],
});
command('rule list', 'List rulings.', { options: [project, all], json: 'rule-v1', examples: [example()] });
command('rule show', 'Read a ruling by number.', {
  params: [param('number', 'Ruling number.', positive)], options: [project, all], json: true, examples: [example('79')],
});
command('rule status', 'Show the effective ruling status.', {
  options: [project, all, pick('role', 'Filter by role.', roles)], json: true, topics: ['rulings'], examples: [example()],
});
command('rule scope', 'Read rulings applicable to a phase or goal.', {
  roles: senior, options: policyOptions, conditions: [oneOf('phase', 'goal')], examples: [example('--phase', 'EXAMPLE')],
});
command('rule add', 'Record a ruling or correction.', {
  roles: superOnly, effect: 'write', options: [...policyOptions, pick('kind', 'Select the ruling kind.', ruleKinds, { required: true })],
  examples: [example('--kind', 'ruling', '--detail', 'Record the reviewed decision', '--evidence', 'REPORT.md:1')],
});

group('grant', 'Inspect the host and tool grant commands.', { effect: 'dangerous' });
command('grant host', 'Process a host grant for a task or wave.', {
  roles: [leader, auditor, superRole], effect: 'dangerous', json: true, params: [{ ...task, required: false }],
  options: [project, reason, option('ttl', 'Set the grant duration.'), option('uses', 'Limit uses.', positive),
    option('write', 'Declare an authorized write directory.', { ...absolute, multiple: true, valueName: 'PATH' }),
    flag('wave', 'Interpret the target as a wave.'), flag('request', 'Request Super approval.'),
    flag('unconfined', 'Request an unconfined run.', extra), flag('standing', 'Select a standing grant.', extra),
    option('revoke', 'Revoke the selected grant.', extra), option('kind', 'Set the grant kind.'),
    option('kinds', 'Set standing grant kinds.', extra)],
  conditions: [exclusive('standing', 'revoke')], topics: ['grants'], examples: [example('EXAMPLE', '--reason', 'Approved task evidence')],
});
command('grant tool', 'Request a bounded tool override or retry.', {
  roles: auditors, effect: 'dangerous', json: true, params: [param('command', 'Command supplied after --.')],
  options: [project, reason, option('retry', 'Match the supplied command to a denial ID.', { valueName: 'DENY-ID' }),
    option('workdir', 'Match the original tool working directory.', { valueName: 'DIR' }),
    need('file', 'Identify the scoped file.', { valueName: 'PATH' }), need('lines', 'Set the scoped line range.', { valueName: 'START-END' })],
  examples: [example('--file', 'README.md', '--lines', '1-5', '--reason', 'Inspect evidence', '--', 'sed -n 1,5p README.md')],
});

command('log', 'Read history by role, task, wave, or text.', {
  params: [{ ...target, required: false }], options: [project, all, pick('role', 'Filter by role.', roles),
    option('wave', 'Select the wave.'), option('grep', 'Find matching history.'), option('since', 'Start at a time or cursor.'),
    option('before', 'Page before a turn cursor.'), option('page', 'Select a page.', positive),
    option('turn', 'Select one turn.', positive), option('turns', 'Limit the number of turns.', positive),
    pick('level', 'Select summary or detailed history.', ['L0', 'L1', 'L2']), option('outcome', 'Filter by turn outcome.'),
    flag('diff', 'Include the diff.'), flag('evidence', 'Include evidence.'),
    option('tool', 'Filter tool calls.', extra), option('cmd', 'Filter commands by regular expression.', extra),
    option('tail', 'Limit lines in detailed history.', { ...extra, ...positive }),
    pick('view', 'Select an activity view.', ['overview', 'query', 'timeline', 'tail', 'grep', 'detail', 'summarize'], extra),
    option('kind', 'Select an activity fact category.', extra), option('cursor', 'Continue an activity page.', extra),
    option('until', 'End the activity time window.', extra), option('field', 'Select a detail field.', extra),
    option('max-bytes', 'Limit activity response bytes.', { ...extra, ...positive }),
    option('seq', 'Select a detail record by Loom sequence.', { ...extra, ...positive }),
    option('limit', 'Limit activity records.', { ...extra, ...positive }),
    option('from', 'First activity turn.', extra), option('to', 'Last activity turn.', extra),
    option('line-offset', 'First detail line.', extra), option('line-limit', 'Limit detail lines.', { ...extra, ...positive }),
    option('column-offset', 'Start within a detail line.', extra), option('turn-offset', 'Continue an activity overview.', extra),
    flag('raw', 'Request audited raw activity as an authenticated senior role.', extra), flag('case-sensitive', 'Match exact case.', extra),
    flag('only-failed', 'Include only failed tool calls.', extra), flag('with-calls', 'Include tool calls.', extra)],
  conditions: [exclusive('turn', 'turns')], json: true, topics: ['history'], examples: [example('worker'), example('--wave', 'WAVE')],
});

group('mem', 'Read memory records and review proposals.');
command('mem search', 'Search project memory.', {
  roles: senior, params: [param('query', 'Search text.', nonblank)], options: [project], json: true, topics: ['memory'], examples: [example('handoff')],
});
command('mem show', 'Show a memory entry by ID.', { params: [id], options: [project], json: true, topics: ['memory'], examples: [example('EXAMPLE')] });
group('mem proposals', 'List or dispose of memory proposals.', { roles: superOnly });
command('mem proposals list', 'List pending memory proposals.', { roles: superOnly, options: [project], json: true, examples: [example()] });
command('mem proposals approve', 'Approve a memory proposal.', { roles: superOnly, effect: 'write', params: [id], options: [project], json: true, examples: exampleId });
command('mem proposals reject', 'Reject a memory proposal.', { roles: superOnly, effect: 'write', params: [id], options: [project, reason], json: true, examples: exampleId });

group('project', 'Inspect available project operations.', { effect: 'dangerous' });
command('project up', 'Start the project daemon and register its layout.', {
  roles: superOnly, effect: 'dangerous', params: [param('directory', 'Project directory.', { required: false, ...absolute })], options: [project], examples: [example('/example/project')],
});
command('project recover', 'Report projects that need recovery.', {
  roles: superOnly, options: [project, all, flag('all-projects', 'Inspect all registered projects.')],
  conditions: [exclusive('project', 'all-projects')], json: true, topics: ['project'], examples: [example('--all-projects')],
});
command('project pause', 'Pause project dispatch.', { roles: superOnly, effect: 'dangerous', options: [project, requiredReason], examples: [example('--reason', 'Review pending')] });
command('project unpause', 'Resume project dispatch.', { roles: superOnly, effect: 'dangerous', options: [project], examples: [example()] });

group('admin', 'Inspect administration tools.', { effect: 'dangerous' });
command('project resume', 'Restart the daemon and resume eligible project roles.', {
  roles: superOnly, effect: 'dangerous', json: true,
  params: [param('directory', 'Project directory.', { required: false, ...absolute })], options: [project],
  examples: [example('/example/project')],
});
group('worker', 'Manage worker sessions.');
command('worker resume', 'Resume one eligible Worker or those in the active role’s scope.', {
  roles: senior, effect: 'dangerous', json: true,
  params: [{ ...target, required: false }], options: [project], examples: [example()],
});

const accountOptions = [project, option('cli', 'Filter by runtime CLI.', { multiple: true }),
  flag('verbose', 'Include account sources, detailed windows, and diagnostics.'),
  flag('offline', 'Use cached account data.', extra)];
const codexHome = option('codex-home', 'Select a Codex home directory.', { ...absolute, ...extra, valueName: 'DIR' });
const account = param('account', 'Account alias or reference.');
const operation = need('operation-id', 'Set the operation identifier.', { valueName: 'UUID' });
group('admin accounts', 'Show runtime account summaries.', {
  dispatch: 'accounts', options: accountOptions, json: true, human: 'list', topics: ['accounts'], examples: [example()],
});
group('accounts', 'Read cached account summaries or manage the user account table.', {
  dispatch: 'accounts', options: accountOptions, json: true, human: 'list', examples: [example()],
});
command('accounts switch', 'Switch the active account in the user account table.', {
  effect: 'dangerous', json: true,
  params: [param('cli', 'Native runtime CLI.', { values: ['agy', 'claude', 'codex', 'opencode', 'kimi'] }),
    param('account', 'Account reference from the user account table.')],
  options: [project], examples: [example('agy', 'EXAMPLE')],
});
command('accounts migrate', 'Preview or apply migration from project to user accounts.', {
  effect: 'dangerous', json: true,
  params: [param('directory', 'Project directory.', { required: false, rest: true, ...absolute })],
  options: [project, flag('apply', 'Apply the migration.')], examples: [example('/example/project')],
});
command('admin accounts refresh', 'Refresh the account summary.', { roles: superOnly, effect: 'write', options: accountOptions, json: true, examples: [example()] });
command('admin accounts list', 'List registered accounts.', {
  roles: superOnly, options: [project], json: true, examples: [example('codex')],
});
command('admin accounts list codex', 'List registered Codex accounts.', { roles: superOnly, options: [project], json: 'admin-accounts-list-v1', examples: [example()] });
for (const action of ['add', 'remove', 'switch']) {
  group('admin accounts ' + action, 'Choose an account provider.', { roles: superOnly, effect: 'dangerous' });
}
command('admin accounts add codex', 'Register a Codex account.', {
  roles: superOnly, effect: 'dangerous',
  options: [project, need('from-home', 'Select the source home directory.', absolute), option('alias', 'Set the account alias.'), codexHome],
  json: true, examples: [example('--from-home', '/example/runtime-home')],
});
command('admin accounts remove codex', 'Remove a Codex account.', {
  roles: superOnly, effect: 'dangerous', params: [account], options: [project, codexHome], json: true, examples: exampleId,
});
for (const provider of ['agy', 'codex']) {
  command('admin accounts switch ' + provider, 'Switch the active ' + provider + ' account.', {
    roles: superOnly, effect: 'dangerous', params: [account], options: [project, ...(provider === 'codex' ? [codexHome] : [])], json: true, examples: exampleId,
  });
}
group('admin accounts codex', 'Inspect Codex account operations.', { roles: superOnly, effect: 'dangerous' });
group('admin accounts codex reset-card', 'Inspect Codex account reset-card operations.', { roles: superOnly, effect: 'dangerous' });
command('admin accounts codex reset-card consume', 'Preview or consume an available reset card.', {
  roles: superOnly, effect: 'dangerous', params: [{ ...account, required: false }],
  options: [project, codexHome, option('card', 'Select a reset card.'), flag('confirm', 'Confirm consumption.')],
  conditions: [requires('confirm', 'card')], json: true, examples: [example()],
});
command('admin accounts codex reset-card history', 'Show reset-card history.', { roles: superOnly, options: [project], json: true, examples: [example()] });
group('admin accounts codex magpie', 'Inspect Codex account handoff operations.', { roles: superOnly, effect: 'dangerous' });
const operationExample = ['--operation-id', '00000000-0000-4000-8000-000000000001'];
for (const [action, summary, params, options, args] of [
  ['import', 'Import a prepared account handoff.', [param('magpie-id', 'Magpie account ID.')],
    [need('from-logins', 'Select the prepared source file.'), operation, flag('confirm-source-paused', 'Confirm the source is paused.', { required: true })], ['EXAMPLE', '--from-logins', '/example/handoff.json', ...operationExample, '--confirm-source-paused']],
  ['reconcile', 'Reconcile account handoff state.', [], [], []],
  ['export', 'Prepare an account handoff.', [account], [need('output', 'Select the handoff output file.'), operation], ['EXAMPLE', '--output', '/example/handoff.json', ...operationExample]],
  ['ack', 'Acknowledge an account handoff.', [], [operation, flag('confirm-received', 'Confirm receipt.', { required: true })], [...operationExample, '--confirm-received']],
]) {
  command('admin accounts codex magpie ' + action, summary, { roles: superOnly, effect: 'dangerous', params, options: [project, ...options], json: true, examples: [example(...args)] });
}
group('admin accounts claude', 'Manage Claude account registrations.', { roles: superOnly, effect: 'dangerous' });
group('admin accounts claude ccbaga', 'Register Claude slots from CCBaga identities.', { roles: superOnly, effect: 'dangerous' });
command('admin accounts claude ccbaga import', 'Store a saved CCBaga identity in a private Loom slot.', {
  dispatch: 'claude-ccbaga-import', roles: superOnly, effect: 'dangerous', json: true,
  params: [param('identity-id', 'CCBaga saved identity ID.')],
  options: [project, need('from-vault', 'Select the paused identity vault directory.', { ...absolute, valueName: 'DIR' }),
    need('account-ref', 'Set the new Claude account reference.'), operation,
    flag('confirm-source-paused', 'Confirm source identity operations and renewal are paused.', { required: true }),
    option('expected-identity', 'Set the expected account or account:organization ID.'),
    option('expected-email', 'Set the expected login email.'), option('cell-egress', 'Record the account cell identifier.')],
  examples: [example('EXAMPLE', '--from-vault', '/example/identity-vault', '--account-ref', 'team-a',
    ...operationExample, '--confirm-source-paused', '--expected-email', 'team-a@example.test')],
});

group('admin daemon', 'Inspect project daemon operations.', { roles: superOnly, effect: 'dangerous' });
for (const action of ['start', 'stop', 'restart', 'status']) {
  command('admin daemon ' + action, {
    start: 'Start the project daemon.', stop: 'Stop the project daemon.',
    restart: 'Restart the project daemon.', status: 'Read the project daemon status.',
  }[action], {
    roles: superOnly, effect: action === 'status' ? 'read' : 'dangerous',
    options: [project, ...(action === 'start' ? [flag('foreground', 'Run in the foreground.', extra)] : [])], examples: [example()],
  });
}
group('admin delivery', 'Inspect delivery recovery operations.', { roles: superOnly, effect: 'dangerous' });
for (const action of ['check', 'mark-delivered', 'cancel', 'release']) {
  command('admin delivery ' + action, {
    check: 'Check the delivery queue.', 'mark-delivered': 'Mark a delivery as delivered.',
    cancel: 'Cancel a delivery.', release: 'Release a delivery.',
  }[action], {
    roles: superOnly, effect: action === 'check' ? 'read' : 'dangerous', params: action === 'check' ? [] : [id],
    options: [project, ...(action === 'check' ? [] : [action === 'release' ? reason : requiredReason])], json: true,
    examples: [action === 'check' ? example() : action === 'release' ? example('EXAMPLE') : example('EXAMPLE', '--reason', 'Delivery reviewed')],
  });
}
group('admin doctor', 'Report project health and residue.', {
  dispatch: 'doctor', roles: senior, options: [project, all, flag('prompts', 'Check local CLI versions and prompt handling.', extra)],
  json: true, examples: [example()],
});
command('admin doctor fix', 'Repair project-owned residue.', {
  roles: senior, effect: 'dangerous', options: [project, all], json: true, examples: [example()],
});
command('admin doctor fixtures', 'List or clear verified orphan test fixtures.', {
  roles: superOnly, effect: 'dangerous', json: true,
  params: [param('id', 'Verified fixture ID.', { required: false, rest: true })],
  options: [project, flag('execute', 'Clear the named test fixtures.')], examples: [example()],
});
command('admin lint', 'Check project and command conventions.', {
  roles: senior, options: [project, all, flag('source-only', 'Limit the check to source conventions.', extra)], json: true, examples: [example()],
});
command('admin upgrade', 'Manage release changes and upgrade checks.', {
  roles: superOnly, effect: 'dangerous', options: [project, option('release', 'Select the absolute release directory.', { ...absolute, valueName: 'DIR' }),
    flag('check', 'Check readiness for a release change.'), flag('rollback', 'Select rollback.'), flag('status', 'Show upgrade status.'),
    flag('post-check', 'Check pending deliveries after an upgrade.'), flag('no-canary', 'Skip the live release canary.')],
  conditions: [oneOf('release', 'rollback', 'status', 'post-check'), forbids('status', 'check'), forbids('post-check', 'check'),
    requires('no-canary', 'release'), forbids('no-canary', 'check')],
  json: true, examples: [example('--status')],
});

command('skill', 'Browse the command index by role or topic.', {
  dispatch: 'skill-index', topics: ['roles'], options: [pick('role', 'Select a role.', roles), option('topic', 'Select a topic.'), all],
  examples: [example('--role', 'leader', '--topic', 'card')],
});

const internals = { discoverability: 'internal' };
for (const [path, summary] of [
  ['internal', 'Loom-internal operations.'], ['internal layout', 'Internal layout operations.'],
  ['internal handover', 'Internal role handover operations.'], ['internal rotation-policy', 'Internal rotation records.'],
  ['internal mem', 'Internal memory mutations.'], ['internal daemon', 'Internal daemon operations.'],
]) group(path, summary, { ...internals, effect: 'dangerous' });
command('internal layout get', 'Read a layout address.', {
  ...internals, params: [{ ...role, values: ['leader', 'auditor', 'status'] }], options: [project], json: true,
});
command('internal layout adopt', 'Adopt project layout addresses.', {
  ...internals, effect: 'dangerous', options: [project, need('leader', 'Select the Leader address.'), need('auditor', 'Select the Auditor address.')],
});
for (const name of ['leader', 'auditor', 'super']) {
  command('internal handover ' + name, 'Hand over an active role.', {
    ...internals, effect: 'dangerous', options: [project, option('to', 'Select the successor address.')],
  });
}
for (const name of ['verify', 'verify-note', 'verify-decision', 'abort', 'profile']) {
  command('internal rotation-policy ' + name, 'Process the internal rotation action.', {
    ...internals, effect: 'dangerous', options: policyOptions,
  });
}
for (const name of ['write', 'update', 'invalidate']) {
  command('internal mem ' + name, 'Process a memory mutation.', {
    ...internals, effect: 'write', params: name === 'write' ? [] : [id], options: [project,
      ...(name === 'invalidate' ? [] : [need('entry', 'Supply the JSON memory entry.')]),
      need('request-id', 'Set the request identifier.'), need('expected-revision', 'Set the expected revision.'), reason],
    json: true,
  });
}
command('internal notifications', 'Acknowledge pending notifications.', {
  ...internals, effect: 'write', options: [project, flag('take', 'Acknowledge notifications.', { required: true })], json: true,
});
command('internal daemon start', 'Run the project daemon in the foreground.', {
  ...internals, effect: 'dangerous', options: [project, flag('foreground', 'Run in the foreground.', { required: true })],
});
command('internal upgrade', 'Run an upgrade through the active holder.', {
  ...internals, effect: 'dangerous', options: [project, need('holder', 'Select the holder session.'), option('release', 'Select the target release.', absolute),
    flag('check', 'Check readiness.'), flag('rollback', 'Select rollback.')],
  conditions: [oneOf('release', 'rollback')], json: true,
});

function alias(path, target, rewrite, discoverability = 'advanced') {
  const entry = commands.find(item => item.path.join(' ') === target);
  (entry.aliases ??= []).push({ path: pathWords(path), ...(rewrite && { rewrite }), discoverability });
}
for (const [path, target] of [
  ['ls', 'status'], ['hist', 'log'], ['keep', 'card keep'], ['release', 'card release'],
  ['worker-check', 'card check'], ['worker-handoff', 'card handoff'], ['state', 'card show'], ['escalate', 'gate escalate'],
  ['audit-findings', 'gate finding'], ['stop', 'role stop'], ['resume', 'role resume'], ['switch', 'role switch'],
  ['senior-tool', 'grant tool'], ['memory search', 'mem search'], ['recover', 'project recover'], ['pause', 'project pause'],
  ['super --close', 'down'], ['doctor', 'admin doctor'], ['lint', 'admin lint'], ['doctor --fix', 'admin doctor fix'],
  ['up --project', 'project up'], ['worker-resume', 'worker resume'], ['--skill', 'skill'],
]) alias(path, target);
alias('assign', 'card resume', { drop: ['--resume-attempt'] });
alias('tui', 'status', { prepend: ['--live'] });
alias('cost', 'status', { prepend: ['--cost'] });
alias('pause --clear', 'project unpause');
alias('super --terminal', 'up', { prepend: ['--adopt'] });
alias('rotate', 'role rotate');
alias('rotate --self', 'role rotate', { prepend: ['self'] });
alias('rotate --target', 'role rotate');
alias('notifications', 'todo');
alias('notifications --peek', 'todo');
alias('notifications --history', 'todo', { prepend: ['--all'] });
alias('upgrade', 'admin upgrade', { rename: { '--to': '--release' } });
alias('accounts --refresh', 'admin accounts refresh');
for (const entry of commands) {
  const path = entry.path.join(' ');
  if (path.startsWith('admin accounts ') && !path.startsWith('admin accounts switch') || path.startsWith('admin daemon ')) {
    alias(path.slice('admin '.length), path);
  }
  if (path.startsWith('internal layout ') || path.startsWith('internal handover ') || path.startsWith('internal mem ')) {
    alias(path.slice('internal '.length), path, undefined, 'internal');
  }
}
for (const name of roles) alias('state ' + name, 'role show', { prepend: [name] });
for (const name of roles.slice(0, 3)) alias('spawn ' + name, 'role spawn', { prepend: [name] });
alias('layout', 'internal layout', undefined, 'internal');
alias('handover', 'internal handover', undefined, 'internal');
alias('daemon', 'admin daemon');
alias('daemon start --foreground', 'internal daemon start', { prepend: ['--foreground'] }, 'internal');
alias('notifications --take', 'internal notifications', { prepend: ['--take'] }, 'internal');
alias('notifications --gate-complete', 'gate pass');
alias('notifications --resolve-decision', 'todo done');
for (const kind of ruleKinds) alias('rotation-policy ' + kind, 'rule add', { prepend: ['--kind', kind] });
alias('rotation-policy scope', 'rule scope');
for (const name of ['verify', 'verify-note', 'verify-decision', 'abort', 'profile']) {
  alias('rotation-policy ' + name, 'internal rotation-policy ' + name, undefined, 'internal');
}

export const loomManifest = loadManifest({ program: 'loom', roles, commands });
