import { parseArgs } from 'node:util';
import { routeCommand } from './surface.mjs';
import { commandOutput, loomManifest, parseInvocation } from './output.mjs';
import { legacyJsonHint } from './legacy-json-error.mjs';
import { renderSkillIndex } from '../lib/agent-cli-render/src/index.mjs';
import { launchManualCli, manualClis } from './launch.mjs';
import { durationMs } from '../lib/worker-tiers.mjs';
import { memoryCommand } from './memory.mjs';
import { roles } from '../index/index.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { requireClientProjectScope } from '../daemon/socket-auth.mjs';
import { control, daemonUsage, grantUsage, startDaemon, workerGrant } from './control.mjs';
import { checkDeliveryQueue, upgrade, upgradePendingExit, upgradeUsage } from './upgrade.mjs';
import { history, historyReader, readLocalActivity, waveHistory } from './history.mjs';
import { maskActivityValues } from '../lib/activity-digest.mjs';
import { callerAddress, managedProject, projectDirectory, projectIndex, projectReceipt, projectSessions } from './project.mjs';
import { send } from './send.mjs';
import { CommandError, predecessors, readState, resolveTarget } from './sessions.mjs';
import { presentState, stateView } from './state.mjs';
import { withTuiVersionWarnings } from './tui-version.mjs';
import { pendingWork } from '../inbox/engine.mjs';
import { messageIdPattern } from '../inbox/message.mjs';
import { readText } from '../daemon/io.mjs';
import { readNotifications } from '../daemon/notifications.mjs';
import { displayTodo } from './status-health.mjs';
import { readProjectTodos } from '../daemon/todos.mjs';
import { readPolicy } from './policy.mjs';
import { indexLine } from '../lib/agent-memory/memory/project.mjs';
import { legacyMemoryLibrary } from '../lib/project-memory-library.mjs';
import { join } from 'node:path';
import { runSeniorTool } from './senior-tool.mjs';

const strings = (...keys) => Object.fromEntries(keys.map(key => [key, { type: 'string' }]));
const flags = (...keys) => Object.fromEntries(keys.map(key => [key, { type: 'boolean' }]));
const projectArgs = strings('project');
// Existing validation messages also appear inside explicit JSON errors.
const argumentMessages = {
  lint: ['loom lint [--project DIR] [--json]'],
  'audit-findings': ['loom audit-findings <phase> [--project DIR]'],
  memory: ['loom memory search <query> [--project DIR] [--json]'],
  pause: ['loom pause --reason TEXT [--project DIR]'],
  up: ['loom up [--project DIR]'],
  project: ['loom project up [DIR] [--project DIR]'],
  'worker-resume': ['loom worker resume [TASK|ADDR] [--project DIR] [--json]'],
  recover: ['loom project recover [--project DIR | --all-projects] [--all] [--json]'],
  resume: ['loom resume <addr> [--tier host] [--project DIR] [--cli CLI] [--model MODEL] [--account-dir DIR] [--entry PATH] [--timeout-ms N] [--json]'],
  tui: ['loom tui [--project DIR | --all] [--once]'],
  layout: [
    'loom layout get <leader|auditor|status> [--project DIR] [--json]',
    'loom layout adopt --project DIR --leader HC_ADDRESS --auditor HC_ADDRESS',
  ],
  super: ['loom super --terminal HC_ADDRESS [--project DIR]', 'loom super --close [--reason TEXT]'],
  gate: ['loom gate pack <gate-id> [--round N] [--reuse] [--project DIR] [--base REF] [--candidate REF] [--question TEXT]'],
  escalate: ['loom escalate <gate-id> --reason REASON --evidence TEXT [--round N] [--project DIR] [--base REF] [--candidate REF]'],
  assign: ['loom assign --resume-attempt <task|addr> [--reason TEXT] [--project DIR]'],
  keep: ['loom keep <task|addr> [--clear] [--project DIR]'],
  release: ['loom release <task|addr> [--project DIR]'],
  'worker-handoff': ['loom worker-handoff --wip TEXT --passed TEXT --pending TEXT [--project DIR]',
    'loom worker-handoff <task|addr> [--reason no-progress | --reason fabrication|overreach --evidence TEXT] [--project DIR]'],
  'rotation-policy': ['loom rotation-policy <scope|ruling|correction|profile|error|incident|spot-check|audit|constraint|verify-note|verify|verify-decision|abort|rule-change> [--project DIR]'],
  switch: ['loom switch <leader|auditor|worker> --project DIR --to <1-based index|cli/model/effort[/fast]>'],
  doctor: ['loom doctor --project DIR [--fix | --prompts]'],
  notifications: ['loom notifications [--project DIR] [--peek|--take|--history]'],
};
const activityOptions = {
  ...strings('view', 'kind', 'cursor', 'until', 'field'),
  ...strings('max-bytes', 'seq', 'limit', 'from', 'to', 'line-offset', 'line-limit', 'column-offset', 'turn-offset'),
  ...flags('raw', 'case-sensitive'),
};
const commands = {
  hist: { ...strings('turn', 'turns', 'level', 'role', 'project', 'since', 'before', 'page', 'outcome', 'wave', 'grep', 'tool', 'cmd', 'tail'),
    ...flags('json', 'diff', 'evidence', 'only-failed', 'with-calls', 'all'), ...activityOptions },
  lint: { ...projectArgs, ...flags('json', 'source-only', 'all') },
  'audit-findings': { ...projectArgs, ...strings('id', 'category', 'evidence', 'regression') },
  state: { ...projectArgs, ...flags('json', 'all') }, stop: { ...projectArgs, ...flags('json') },
  ls: { ...projectArgs, ...flags('json') }, cost: { ...projectArgs, ...flags('json', 'all') },
  assign: { ...projectArgs, ...flags('resume-attempt'), ...strings('reason') },
  keep: { ...projectArgs, ...flags('clear') },
  release: projectArgs,
  'delivery-admin': { ...projectArgs, ...strings('reason'), ...flags('json') },
  'worker-check': projectArgs,
  'worker-handoff': { ...projectArgs, ...strings('wip', 'passed', 'pending', 'reason', 'evidence') },
  status: { ...projectArgs, ...flags('json', 'all'), ...strings('section', 'view', 'offset', 'limit') },
  pause: { ...projectArgs, ...strings('reason'), ...flags('clear') },
  'global-accounts': { ...projectArgs, ...flags('json', 'apply') },
  accounts: {
    ...projectArgs,
    ...flags('json', 'refresh', 'offline', 'verbose', 'confirm', 'confirm-source-paused', 'confirm-received'),
    ...strings('alias', 'codex-home', 'card', 'from-home', 'from-logins', 'operation-id', 'output'),
    cli: { type: 'string', multiple: true },
  },
  up: { ...projectArgs, ...flags('resume', 'fresh', 'json'), ...strings('cli', 'model', 'effort', 'entry', 'account-dir', 'cwd', 'timeout-ms', 'cli-version') },
  project: { ...projectArgs, ...flags('json') },
  'worker-resume': { ...projectArgs, ...flags('json') },
  recover: { ...projectArgs, ...flags('all-projects', 'all', 'json') },
  resume: { ...projectArgs, ...strings('cli', 'model', 'account-dir', 'entry', 'timeout-ms', 'cli-version', 'tier'), ...flags('json') },
  tui: { ...projectArgs, ...flags('all', 'once') },
  layout: { ...projectArgs, ...strings('leader', 'auditor'), ...flags('json') },
  super: { ...projectArgs, ...strings('terminal', 'reason'), ...flags('close') },
  gate: { ...projectArgs, ...strings('base', 'candidate', 'question', 'round', 'reviewer', 'conflict', 'evidence'), ...flags('reuse', 'json') },
  escalate: { ...projectArgs, ...strings('base', 'candidate', 'reason', 'evidence', 'round') },
  memory: { ...projectArgs, ...flags('json') },
  mem: { ...projectArgs, ...strings('entry', 'request-id', 'expected-revision', 'reason'), ...flags('json') },
  'rotation-policy': { ...projectArgs, ...strings('target', 'id', 'detail', 'evidence', 'verdict', 'phase', 'goal', 'version', 'supersedes', 'delivery', 'candidate') },
  switch: { ...projectArgs, ...strings('to') },
  rotate: { ...projectArgs, ...flags('self', 'prepare', 'passive', 'json'), ...strings('target', 'reason', 'cli', 'model', 'effort') },
  doctor: { ...projectArgs, ...flags('fix', 'prompts', 'json', 'all', 'execute') },
  todo: { ...projectArgs, ...flags('json', 'all', 'overdue', 'peek', 'history'),
    ...strings('owner', 'due', 'kind', 'phase', 'reason', 'evidence') },
  rule: { ...projectArgs, ...flags('json', 'all'), ...strings('role') },
  'gate-disposition': { ...projectArgs, ...flags('json', 'all'), ...strings('reason') },
  notifications: { ...projectArgs, ...flags('peek', 'take', 'history', 'json'),
    ...strings('needs-decision', 'kind', 'audit-escalation', 'complete', 'phase', 'gate-complete', 'candidate', 'resolve-decision', 'reason') },
};

function readPendingWork(project, addr) {
  const { messages } = JSON.parse(readText(join(project, '.project', 'inbox', 'state.json'), '{"messages":[]}'));
  const ended = new Set(messages.length ? projectSessions(project).filter(row => row.endedAt != null).map(row => row.addr) : []);
  return pendingWork(messages, addr, undefined, target => ended.has(target));
}

function invalid(message) {
  throw new CommandError('invalid-arguments', message);
}

function rotationProject({ self, target, project, prepare, reason, passive }, positionals) {
  if (positionals.length || prepare && reason !== undefined || Boolean(self) === Boolean(target) || self && passive) {
    invalid('Invalid rotation arguments. See loom role rotate --help.');
  }
  if (self) {
    if (!process.env.LOOM_PROJECT) invalid('Self-rotation requires a managed session with LOOM_PROJECT.');
    const own = projectDirectory(process.env.LOOM_PROJECT);
    if (project !== undefined && projectDirectory(project) !== own) {
      throw new CommandError('forbidden', 'Self-rotation can only select its own project.');
    }
    return own;
  }
  if (target !== 'super' && project === undefined) {
    invalid('Project targets require --project.\nUse loom role rotate auditor --project <DIR>.');
  }
  return projectDirectory(project);
}

function positiveNumber(value) {
  const number = Number(value);
  if (/^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0) return number;
}

function turnCursor(value) {
  const index = positiveNumber(value.replace(/^turn:/, ''));
  if (index !== undefined) return { index };
  const cursor = /^turn:([^#]+)#(\d+)$/.exec(value);
  if (cursor && positiveNumber(cursor[2]) !== undefined) return { addr: cursor[1], index: Number(cursor[2]) };
}

function sinceValue(value) {
  const cursor = turnCursor(value);
  if (cursor) return cursor;
  const date = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
  if (date.test(value)) {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return { at };
  }
  invalid('Expected an ISO time, a positive turn number or turn:ADDR#N for --since');
}

function printHistory(result, print) {
  if (result.activity) {
    print(JSON.stringify(result.activity));
    return;
  }
  if (result.waves) {
    for (const wave of result.waves) print(JSON.stringify(wave, null, 2));
    return;
  }
  print(`${result.addr ?? result.role ?? result.projectId} ${result.level}`);
  if (!result.turns.length) print('暂无轮次');
  for (const turn of result.turns) {
    if (result.level === 'L2') print(JSON.stringify(turn, null, 2));
    else {
      const label = turn.addr ? `第 ${turn.timelineIndex} 轮 · ${turn.addr}#${turn.index}\n` : '';
      print(`\n${label}${turn.summary}`);
      for (const event of turn.seniorTools ?? []) print([event.type, event.category, event.reason].filter(Boolean).join(' · '));
      if (turn.diff) print(JSON.stringify(turn.diff, null, 2));
      for (const card of turn.evidence ?? []) print(`${card.path}\n${card.summary ?? ''}`);
    }
  }
  if (result.pagination?.nextBefore) print(`\n更早轮次 · --before ${result.pagination.nextBefore}`);
  for (const gap of result.missing ?? []) print(`\n${gap.addr} · ${gap.message}`);
}

async function layeredHistory(values, positionals, project) {
  const [target] = positionals;
  if (!target?.trim() || positionals.length !== 1) invalid('Select one activity history target');
  const permitted = new Set([...Object.keys(activityOptions), 'project', 'json', 'level', 'turn', 'since', 'grep', 'tail']);
  if (Object.keys(values).some(key => !permitted.has(key))) invalid('Unsupported option for an activity view');
  const level = values.level ?? (values.seq !== undefined || values.view === 'detail' ? 'L2' : values.view === 'overview' ? 'L0' : 'L1');
  const view = values.view ?? (level === 'L0' ? 'overview' : level === 'L2' ? 'detail' : values.kind ? 'query' : 'timeline');
  if (!['L0', 'L1', 'L2'].includes(level) || (level === 'L0') !== (view === 'overview') || (level === 'L2') !== (view === 'detail')) {
    invalid('Activity level does not match the selected view');
  }
  const options = { view, target };
  for (const key of ['kind', 'cursor', 'since', 'until', 'grep', 'field', 'raw', 'case-sensitive']) {
    if (values[key] !== undefined) options[key === 'case-sensitive' ? 'caseSensitive' : key] = values[key];
  }
  for (const key of ['max-bytes', 'seq', 'limit', 'turn', 'from', 'to', 'tail', 'line-offset', 'line-limit', 'column-offset', 'turn-offset']) {
    if (values[key] === undefined) continue;
    const value = key.endsWith('-offset') || ['from', 'to', 'turn'].includes(key) ?
      (/^\d+$/.test(values[key]) && Number.isSafeInteger(Number(values[key])) ? Number(values[key]) : undefined) : positiveNumber(values[key]);
    if (value === undefined) invalid(`Invalid number for --${key}`);
    options[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  if (view === 'detail' && options.seq === undefined) invalid('Activity detail requires --seq');
  if (view !== 'detail' && options.seq !== undefined) invalid('--seq requires the detail view');
  const receipt = { ok: true, ...projectReceipt(project), level };
  if (managedProject(project)) {
    try { return { ...receipt, ...await request(project, 'activity-history', options) }; }
    catch (error) {
      if (!daemonAbsent(error)) throw error;
      throw new CommandError(options.raw ? 'raw-forbidden' : 'not-ready', 'Activity history requires the project daemon');
    }
  }
  if (options.raw) throw new CommandError('raw-forbidden', 'Raw history requires an authenticated Loom daemon');
  const row = resolveTarget(projectSessions(project), target, callerAddress());
  return { ...receipt, addr: row.addr, activity: readLocalActivity(project, row, options) };
}

async function hist(values, positionals, directory, combined) {
  if (values.level === 'L0' || Object.keys(activityOptions).some(key => values[key] !== undefined)) {
    return layeredHistory(values, positionals, directory);
  }
  const { role, wave, outcome, tool, grep, all } = values;
  const onlyFailed = values['only-failed'];
  const withCalls = values['with-calls'];
  const toolFilters = tool || values.cmd !== undefined || values.tail !== undefined || onlyFailed || withCalls;
  const level = values.level ?? (toolFilters ? 'L2' : 'L1');
  if (!['L1', 'L2'].includes(level)) invalid('Expected L1 or L2 for --level');
  if (outcome !== undefined && !['failed', 'aborted', 'quota', 'blocked', 'unverified', 'recovered'].includes(outcome)) invalid('Invalid --outcome');
  if (tool !== undefined && !['shell', 'edit', 'read', 'other'].includes(tool)) invalid('Expected shell, edit, read or other for --tool');
  if (level === 'L1' && toolFilters) invalid('Tool filters require L2');
  for (const key of ['turn', 'turns', 'tail', 'page']) {
    if (values[key] !== undefined && positiveNumber(values[key]) === undefined) invalid(`Expected a positive integer for --${key}`);
  }
  const before = values.before === undefined ? undefined : turnCursor(values.before);
  if (values.before !== undefined && !before) invalid('Expected a positive turn number or turn:ADDR#N for --before');
  const page = positiveNumber(values.page);
  if (values.turn !== undefined && (values.turns !== undefined || values.since !== undefined || before || page || all)) {
    invalid('--turn selects a single turn. Use it without range or page options.');
  }
  if (all && (level !== 'L1' || page || values.turns !== undefined)) {
    invalid('--all shows L1 summaries without a page size or page number.');
  }
  if (grep !== undefined && !grep.trim()) invalid('Expected a keyword for --grep');
  if (positionals.length > 1 || positionals.some(target => !target.trim()) ||
      role !== undefined && (!roles.includes(role) || positionals.length > 0) ||
      values.since !== undefined && !role && !combined) invalid('Expected one history target or --role ROLE');
  let command;
  if (values.cmd !== undefined) {
    try { command = new RegExp(values.cmd); } catch (error) { invalid(error.message); }
  }
  const scope = Boolean(values.project !== undefined || process.env.LOOM_PROJECT || role || wave || grep);
  let sessions = projectSessions(directory, scope);
  const combinedWave = combined && wave !== undefined && (positionals.length || role || grep || values.since);
  if (combinedWave) sessions = sessions.filter(row => row.wave === wave);
  const reader = historyReader(directory);
  const showDiff = Boolean(values.diff);
  const evidence = Boolean(values.evidence);
  const output = { ok: true, ...projectReceipt(directory) };
  if (wave !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(wave)) invalid('Invalid --wave');
  if (wave !== undefined && !combinedWave) {
    if (Object.keys(values).some(key => !['wave', 'project', 'diff', 'evidence', 'json'].includes(key)) || positionals.length) {
      invalid('--wave accepts only --project, --diff, --evidence and --json');
    }
    return { ...output, wave, waves: maskActivityValues(await waveHistory(sessions, reader, directory, wave, { showDiff, evidence })) };
  }
  const since = values.since === undefined ? undefined : sinceValue(values.since);
  const exact = positiveNumber(values.turn);
  const defaultCount = level === 'L2' ? 1 : 5;
  const count = all ? Infinity : positiveNumber(values.turns) ??
    (!before && !page && (outcome || grep || since) ? Infinity : defaultCount);
  const options = { level, count, since, before, page, exact, outcome, grep: grep?.toLowerCase(), tool, command,
    tail: positiveNumber(values.tail) ?? 20, showDiff, evidence, onlyFailed, withCalls,
    latestSettled: level === 'L2' && !all && !before && !page && values.turns === undefined &&
      !exact && !since && !outcome && !grep && !toolFilters };
  if (role || grep && !positionals.length) {
    const matches = role ? sessions.filter(row => row.role === role) : sessions;
    if (role && !matches.length) throw new CommandError('not-found', `No ${role} sessions in ${directory}`);
    return { ...output, ...(role && { role }), level, ...await history(matches, reader, { ...options, timeline: true }) };
  }
  if (!positionals.length) invalid('Expected a history target, --role, --wave or --grep');
  const session = resolveTarget(sessions, positionals[0], callerAddress());
  const chain = exact ? [session] : predecessors(session, sessions);
  return { ...output, addr: session.addr, level, ...await history(chain, reader,
    { ...options, exactAddr: exact ? session.addr : undefined, timeline: chain.length > 1 }) };
}

function parse(command, args) {
  try {
    return parseArgs({ args, options: commands[command], allowPositionals: true });
  } catch (error) {
    if (command === 'mem') invalid('Invalid loom mem arguments. See loom mem --help.');
    invalid(error.message);
  }
}

const errorExit = code => code === 'invalid-arguments' ? 2 :
  ['forbidden', 'permission-denied', 'not-found', 'ambiguous-target'].includes(code) ? 3 :
    ['not-ready', 'not-implemented', 'state-conflict'].includes(code) ? 4 : 1;

function roleForHelp() {
  const project = process.env.LOOM_PROJECT;
  const addr = callerAddress();
  if (project && addr) {
    try { return projectSessions(projectDirectory()).find(row => row.addr === addr && row.endedAt === null)?.role; }
    catch { return undefined; }
  }
}

function evidencePath(value) {
  return /^[^\0\r\n:]+(?::[1-9]\d*)?$/.test(value) && Boolean(value.split(':')[0].trim());
}

const unavailable = name => { throw new CommandError('not-implemented', name + ' is not implemented yet'); };

function todoList(rows) {
  return {
    columns: ['ID', 'Owner', 'Stage', 'Subject'],
    rows: rows.map(row => [row.id, row.owner, row.waitingMs === undefined ? row.stage :
      `${row.stage} ${Math.floor(row.waitingMs / 60_000)}m${row.overdue ? ' overdue' : ''}`,
    row.text ?? row.subject ?? row.type]),
    empty: 'No open to-dos.',
  };
}

async function todo(directory, values, positionals, output) {
  const [verb, ...tail] = positionals;
  const { owner, overdue, due, kind, reason, phase, evidence } = values;
  const all = values.all || values.history;
  if (!verb || verb === 'list' || verb === 'show') {
    const show = verb === 'show';
    const [subject] = tail;
    if (tail.length !== (show ? 1 : 0) || show && !subject.trim() ||
        [due, reason, kind, phase, evidence].some(value => value !== undefined)) {
      invalid('Use loom todo to read, or an explicit write verb.');
    }
    let result;
    try {
      result = await request(directory, 'todo', { action: show ? 'show' : 'list', subject, owner, overdue, all });
    }
    catch (error) {
      const olderDaemon = error.code === 'invalid-arguments' && error.message === 'Unknown loomd request';
      if (!olderDaemon && !daemonAbsent(error)) throw error;
      const stored = readProjectTodos(directory, Date.now(), readPolicy(directory, { optional: true }).todoSla);
      if (stored) result = { todos: stored.filter(row => row.project === directory) };
      else {
        const notifications = olderDaemon ? (await request(directory, 'notifications', { history: all })).notifications :
          readNotifications(directory).filter(row => all || row.takenAt == null && row.resolvedAt == null);
        result = { notifications: notifications.sort((a, b) => a.at - b.at) };
      }
    }
    const rows = (result.todos ?? result.notifications ?? [result.todo]).filter(row =>
      (show || all || row.resolvedAt == null) && (!owner || (row.owner ?? 'super') === owner) &&
      (!overdue || (row.overdue ?? (row.dueAt <= Date.now() && row.resolvedAt == null))));
    const receipt = { ok: true, ...projectReceipt(directory) };
    if (show) {
      const selected = rows.find(row => row.id === subject || displayTodo(row).id === subject);
      if (!selected) throw new CommandError('not-found', 'Todo not found: ' + subject);
      const displayed = displayTodo(selected);
      if (values.json) output.json({ ...receipt, todo: displayed });
      else output.human(todoList([displayed]));
    } else {
      const displayed = rows.map(displayTodo);
      if (values.json) output.json({ ...receipt, [result.notifications ? 'notifications' : 'todos']: displayed });
      else output.page(todoList(displayed), 'todo', all);
    }
    return;
  }

  if (tail.length !== 1 || !tail[0].trim() || values.overdue || values.all || values.peek || values.history) invalid('Expected a todo ID or subject');
  const [subject] = tail;
  if (verb === 'done') {
    if (!reason?.trim() || [kind, due, owner, phase, evidence].some(value => value !== undefined)) {
      invalid('Todo done requires --reason TEXT');
    }
    await writeTodo(directory, values, { action: 'done', subject, reason }, output);
    return;
  }
  if (verb !== 'add') invalid('Unknown todo verb: ' + verb);
  if (due !== undefined && durationMs(due) === undefined) invalid('Expected a positive duration, such as 30m or 2h');
  let args;
  if (evidence !== undefined) invalid('Unexpected --evidence');
  if (kind === 'decision' && due === undefined && owner === undefined && phase === undefined && reason === undefined) {
    args = { decision: subject, kind };
  } else if (kind === 'audit-escalation' && due === undefined && owner === undefined && phase === undefined) {
    args = { decision: subject, auditEscalation: reason ?? 'blocking-disagreement' };
  } else if (kind === 'phase-complete' && due === undefined) {
    if (!phase || owner && owner !== 'super' || reason !== undefined) invalid('Phase completion requires --phase ID and owner super');
    args = { complete: subject, phase };
  } else {
    if (!owner || due === undefined) invalid('Todo add requires --owner ROLE and --due DURATION');
    if (phase !== undefined || reason !== undefined) invalid('Unexpected --phase or --reason');
    await writeTodo(directory, values, { action: 'add', subject, owner, due, kind }, output);
    return;
  }
  output.json({ ...await request(directory, 'notifications', args), ...projectReceipt(directory) });
}

async function writeTodo(directory, values, args, output) {
  const result = await request(directory, 'todo', args);
  const row = displayTodo(result.todo);
  if (values.json) output.json({ ...result, ...projectReceipt(directory), todo: row });
  else output.human(`OK todo ${row.id} owner=${row.owner}`);
}

function isMagpieCommand(args) {
  const offset = args[0] === 'admin' ? 1 : 0;
  return args[offset] === 'accounts' && args[offset + 1] === 'codex' && args[offset + 2] === 'magpie';
}

function reportError(error, args, invocation, { manual = false, role } = {}) {
  const code = typeof error.code === 'string' && /^[a-z-]+$/.test(error.code) ? error.code : 'unavailable';
  const exitCode = errorExit(code);
  let message = error.message;
  const magpie = isMagpieCommand(args);
  const ccbaga = invocation.entry.dispatch === 'claude-ccbaga-import';
  if (magpie) {
    if (code === 'invalid-arguments') message = 'Check arguments with loom admin accounts codex magpie --help.';
    if (code === 'unavailable') message = 'Magpie handoff could not reach its local service.';
  }
  if (invocation.mode === 'json') {
    if (!magpie && !ccbaga) {
      let project = process.cwd();
      if (code === 'invalid-arguments') {
        try { project = projectDirectory(); } catch { /* Use the working directory in argument hints. */ }
      }
      message += legacyJsonHint(args, code, message, project);
    }
    return commandOutput(invocation).json({ ok: false, error: { code, message,
      ...(!magpie && error.freshCommand && { freshCommand: error.freshCommand }) } }, exitCode);
  }
  const diagnostic = manual || code === 'forbidden' || code === 'permission-denied' ? invocation :
    parseInvocation(loomManifest, args, { role: role() });
  const parsed = diagnostic.error;
  const useParseError = code === 'invalid-arguments' && !magpie && parsed && (
    parsed.rule === 'unknown-command' && /^Unknown (?:command|verb|todo verb)/.test(message) ||
    parsed.rule === 'unknown-option' && /^Unknown option/.test(message) ||
    parsed.rule === 'missing-parameter' && /^(?:Expected|loom send)/.test(message));
  if (useParseError) message = parsed.message;
  if (code === 'forbidden' || code === 'permission-denied') message += '\nAsk the Leader if you need access.';
  if (code === 'invalid-arguments' && /absolute project|Project directory does not exist/i.test(message)) {
    const path = diagnostic.entry.path.join(' ');
    const directory = process.cwd();
    const argument = /^[\w./@+-]+$/.test(directory) ? directory : "'" + directory.replaceAll("'", "'\"'\"'") + "'";
    if (path) message += '\nExample: loom ' + path + ' --project ' + argument;
  }
  if (code === 'not-ready' || code === 'state-conflict') {
    message += '\nCheck the current state with loom status or loom card show TASK.';
  }
  if (error.freshCommand && !magpie) message += '\n' + error.freshCommand;
  if (manual) message = code + ': ' + message;
  return commandOutput(useParseError ? diagnostic : { ...diagnostic, kind: 'command' })
    .error({ code, message, ...(useParseError && { rule: parsed.rule }) }, exitCode);
}

async function reportAlias(routing, output) {
  if (!routing.alias) return;
  if (process.env.LOOM_PROJECT && process.env.LOOM_ADDR) {
    try { await request(projectDirectory(), 'cli-alias', { alias: routing.alias }, { timeout: 750 }); }
    catch { /* A legacy daemon or offline project can still serve the command. */ }
  } else if (process.stderr.isTTY) output.notice('→ 新写法：loom ' + routing.path);
}

export async function main(argv, manualOptions) {
  const [group, ...rest] = argv;
  // A leading native CLI name owns its argv, including help and JSON switches.
  if (manualClis.includes(group)) {
    const invocation = parseInvocation(loomManifest, [group]);
    const { notice } = commandOutput(invocation);
    try { return await launchManualCli({ cli: group, args: rest }, { report: message => notice(message, { singleLine: true }), ...manualOptions }); }
    catch (error) { return reportError(error, [group], invocation, { manual: true }); }
  }
  let selectedRole;
  const role = () => (selectedRole ??= { value: roleForHelp() }).value;
  const invocation = parseInvocation(loomManifest, argv);
  const output = commandOutput(invocation);
  const fail = error => reportError(error, argv, invocation, { role });
  try {
    if (invocation.kind === 'help') {
      const current = parseInvocation(loomManifest, argv, { role: role() });
      const helpOutput = commandOutput(current);
      return current.kind === 'help' ? helpOutput.help() : helpOutput.error(current.error, current.exitCode);
    }
    if (invocation.entry.dispatch === 'skill-index') {
      if (invocation.kind === 'error') {
        if (invocation.mode === 'json') return fail(new CommandError('invalid-arguments', invocation.error.message));
        return output.error(invocation.error, invocation.exitCode);
      }
      const { values } = invocation;
      return output.document(renderSkillIndex(loomManifest, { role: values.role ?? role(), topic: values.topic, all: values.all }));
    }
    if (invocation.kind === 'error' && (['help', '--help', '-h', '--help-all', '--help-advanced'].includes(group) ||
        ['invalid-help', 'hidden-help'].includes(invocation.error.rule))) {
      const current = parseInvocation(loomManifest, argv, { role: role() });
      if (invocation.mode === 'json') return fail(new CommandError('invalid-arguments', current.error.message));
      return commandOutput(current).error(current.error, current.exitCode);
    }
    if (invocation.entry.dispatch === 'claude-ccbaga-import') {
      if (invocation.kind === 'error') invalid('Check arguments with loom admin accounts claude ccbaga import --help.');
      if (Object.hasOwn(process.env, 'LOOM_ADDR') || process.env.LOOM_EXTERNAL_SUPER !== '1') {
        throw new CommandError('forbidden', 'CCBaga registration requires an external Super shell');
      }
      const { runClaudeCcbagaImport } = await import('./accounts.mjs');
      const { readPolicy } = await import('./policy.mjs');
      const { positionals, values } = invocation;
      const projectAccounts = readPolicy(projectDirectory(values.project), { optional: true }).accounts;
      const result = await runClaudeCcbagaImport(positionals, values, projectAccounts);
      if (values.json) output.json(result);
      else output.human(`claude · ${result.accountRef} · ${result.configDir} · ${result.status} · ${result.operationId}`);
      return 0;
    }
    if (group === 'accounts' && ['switch', 'migrate'].includes(rest[0])) {
      const { values, positionals } = parse('global-accounts', rest);
      const { runGlobalAccounts, formatGlobalAccounts } = await import('./global-accounts.mjs');
      try {
        const result = await runGlobalAccounts(positionals, values);
        if (values.json) output.json(result);
        else output.human(formatGlobalAccounts(result));
        return 0;
      } catch (error) {
        if (error.code !== 'not-found' || positionals[0] !== 'switch' || positionals[1] !== 'codex' ||
            !managedProject(projectDirectory(values.project))) throw error;
        const vaultArgs = ['admin', ...argv];
        const vaultInvocation = parseInvocation(loomManifest, vaultArgs);
        return await runCommand(routeCommand(vaultArgs, vaultInvocation), output, vaultInvocation, fail);
      }
    }
    const routing = routeCommand(argv, invocation);
    if (!['rotate', 'handover', 'super', 'layout'].includes(routing.command)) await reportAlias(routing, output);
    return await runCommand(routing, output, invocation, fail);
  } catch (error) {
    return fail(error);
  }
}

async function runCommand(routing, output, invocation, fail) {
  const { command, args: rest } = routing;
  {
    if (command === 'send') {
      const result = await send(rest, invocation);
      if (!result.ok) return fail(result.error);
      if (invocation.mode === 'json') output.json(result);
      else if (result.status === 'recorded') output.human('OK Super todo ' + result.todoId);
      else output.human('OK send ' + (result.id ?? result.deliveryId ?? result.receipt ?? result.addr ?? 'queued'));
      return 0;
    }
    if (command === 'spawn' || command === 'daemon') {
      const result = await control(command, rest);
      if (result) return output.json(result, result.ok === false ? result.pending ? upgradePendingExit : 1 : 0);
      return 0;
    }
    if (command === 'grant') {
      output.json(await workerGrant(rest));
      return 0;
    }
    if (command === 'delivery-admin') {
      const { values, positionals: [action, id, ...extra] } = parse(command, rest);
      const { project, reason, json } = values;
      if (extra.length || (action === 'check' ? id !== undefined || reason !== undefined :
        !['mark-delivered', 'cancel', 'release'].includes(action) || !messageIdPattern.test(id ?? '') ||
        (action !== 'release' || reason !== undefined) && !reason?.trim())) {
        invalid('Use loom admin delivery mark-delivered|cancel ID --reason TEXT, release ID [--reason TEXT], or check');
      }
      const directory = projectDirectory(project);
      if (action === 'check') {
        const result = await checkDeliveryQueue(directory);
        return output.json(result, result.ok ? 0 : upgradePendingExit);
      }
      const result = await request(directory, command, { action, id, reason });
      if (json) output.json(result);
      else output.human(`OK delivery ${id} ${result.delivery.status}`);
      return 0;
    }
    if (command === 'upgrade') {
      const result = await upgrade(rest, { warn: output.warn });
      return output.json(result, result.eligible === false ? 4 : result.ok ? 0 : result.pending || result.check ? upgradePendingExit : 1);
    }
    if (command === 'handover') {
      const { main: handover, queueBrief } = await import('../handover/cli.mjs');
      return await handover(rest, {
        onAuthorized: () => reportAlias(routing, output),
        indexFor(_requested, directory) {
          const rows = projectSessions(directory);
          // The handover reader expects one internal project key even for
          // old local databases that stored nicknames.
          return { index: { query: () => rows.map(row => ({ ...row, project: directory })) }, project: directory };
        },
        async queue({ projectDir, from, to, brief }) {
          if (!managedProject(projectDir)) return queueBrief({ projectDir, to, brief });
          try { return await request(projectDir, 'handover', { target: to, from, text: brief }); }
          catch (error) {
            if (!daemonAbsent(error)) throw error;
            throw new CommandError('not-ready', 'loomd must be running to hand over in-flight work');
          }
        },
        projectDirectory,
        locate: false,
        emit(result) {
          if (result.project) output.json({ ...result, ...projectReceipt(result.project) });
          else output.json(result);
        },
      });
    }
    if (command === 'doctor' && rest[0] === 'fixtures') {
      const { values, positionals } = parse(command, rest.slice(1));
      if (values.fix || values.prompts || values.all || Boolean(positionals.length) !== Boolean(values.execute) ||
          positionals.some(id => !/^[a-f0-9]{64}$/.test(id)) || new Set(positionals).size !== positionals.length) {
        invalid('Use loom admin doctor fixtures [--execute ID...]');
      }
      if (process.env.LOOM_ADDR && process.env.LOOM_ROLE !== 'super') {
        throw new CommandError('forbidden', '测试孤儿回收由 Super 管理');
      }
      const { testFixtureOrphans } = await import('../daemon/test-fixtures.mjs');
      output.json(await testFixtureOrphans({ ids: positionals, execute: values.execute,
        protectedPaths: values.project ? [projectDirectory(values.project)] : [] }));
      return 0;
    }
    if (['up', 'project', 'recover', 'resume', 'worker-resume', 'tui', 'layout', 'super'].includes(command)) {
      const { values, positionals } = parse(command, rest);
      if (command === 'tui') {
        if (positionals.length || values.all && values.project !== undefined) invalid(argumentMessages.tui[0]);
        const { statusTui } = await import('./status-tui.mjs');
        return await statusTui({ project: values.all ? undefined : projectDirectory(values.project), once: values.once });
      }
      async function runProjectUp(project) {
        await startDaemon(project);
        const { registerGlobalProject } = await import('../daemon/global-registry.mjs');
        const { releaseId } = await import('../daemon/release.mjs');
        try { registerGlobalProject(project, { release: releaseId(), lastOnlineAt: Date.now(), lastShutdown: 'abnormal' }); }
        catch { /* Global registry updates are best-effort if LOOM_GLOBAL_DIR is unwritable. */ }
        try {
          return { ...await request(project, 'layout-up'), ...projectReceipt(project) };
        } catch (error) {
          if (error.code === 'herdr-disabled') {
            return { ok: true, layout: null, layoutSkipped: 'herdr-disabled', ...projectReceipt(project) };
          }
          throw error;
        }
      }
      if (command === 'project') {
        const [action, dir] = positionals;
        if (!['up', 'resume'].includes(action) || positionals.length > 2 || dir && values.project !== undefined) invalid(argumentMessages.project[0]);
        const project = projectDirectory(dir ?? values.project);
        if (action === 'up') output.json(await runProjectUp(project));
        else {
          const { requireSuperCaller } = await import('../daemon/recover.mjs');
          requireSuperCaller(process.env, project);
          await startDaemon(project);
          output.json({ ...await request(project, 'project-resume', {}), ...projectReceipt(project) });
        }
        return 0;
      }
      if (command === 'worker-resume') {
        if (positionals.length > 1 || positionals[0] === '') invalid(argumentMessages['worker-resume'][0]);
        const project = projectDirectory(values.project);
        output.json({ ...await request(project, 'worker-resume', { target: positionals[0] }), ...projectReceipt(project) });
        return 0;
      }
      if (command === 'up') {
        if (values.project !== undefined) {
          if (positionals.length) invalid(argumentMessages.up[0]);
          output.json(await runProjectUp(projectDirectory(values.project)));
          return 0;
        }
        if (positionals.length) invalid(argumentMessages.up[0]);
        const timeoutMs = values['timeout-ms'] === undefined ? undefined : positiveNumber(values['timeout-ms']);
        if (values['timeout-ms'] !== undefined && timeoutMs === undefined) invalid('Expected a positive integer for --timeout-ms');
        const { formatSuperChooseText, superUp } = await import('../daemon/super-up.mjs');
        const result = await superUp({
          resume: values.resume, fresh: values.fresh, cli: values.cli, model: values.model, effort: values.effort,
          entry: values.entry, accountDir: values['account-dir'], cwd: values.cwd, cliVersion: values['cli-version'],
          ...(timeoutMs !== undefined && { readyTimeoutMs: timeoutMs }),
        });
        if (result.action === 'choose' && !values.json) output.human(formatSuperChooseText(result));
        else output.json(result);
        return 0;
      }
      if (command === 'recover') {
        if (positionals.length || values['all-projects'] && values.project !== undefined) invalid(argumentMessages.recover[0]);
        const { formatRecoverText, recoverAllProjects, recoverProject, requireSuperCaller } = await import('../daemon/recover.mjs');
        const scope = values['all-projects'] ? undefined : projectDirectory(values.project);
        requireSuperCaller(process.env, scope);
        const options = values.all ? { all: true } : {};
        let result;
        if (values['all-projects']) {
          result = await recoverAllProjects(options);
        } else {
          try { result = { ok: true, ...await request(scope, 'recover', options) }; }
          catch (error) {
            if (!daemonAbsent(error)) throw error;
            result = { ok: true, ...await recoverProject(scope, options) };
          }
        }
        if (values.json) output.json(result);
        else output.human(formatRecoverText(result));
        return 0;
      }
      if (command === 'resume') {
        const [target] = positionals;
        if (positionals.length !== 1 || !target.trim()) invalid(argumentMessages.resume[0]);
        const timeoutMs = values['timeout-ms'] === undefined ? undefined : positiveNumber(values['timeout-ms']);
        if (values['timeout-ms'] !== undefined && timeoutMs === undefined) invalid('Expected a positive integer for --timeout-ms');
        const project = projectDirectory(values.project);
        const { resolveAccountDir } = await import('../daemon/global-registry.mjs');
        const accountDirs = {
          codex: resolveAccountDir('codex'), agy: resolveAccountDir('agy'),
          claude: resolveAccountDir('claude'), opencode: resolveAccountDir('opencode'),
        };
        try {
          const result = await request(project, 'resume', {
            target, cli: values.cli, model: values.model, accountDir: values['account-dir'], accountDirs,
            entry: values.entry, cliVersion: values['cli-version'], ...(values.tier !== undefined && { tier: values.tier }),
            ...(timeoutMs !== undefined && { timeoutMs }),
          });
          output.json({ ...result, ...projectReceipt(project) });
          return 0;
        } catch (error) {
          if (daemonAbsent(error)) {
            throw new CommandError('not-ready', `loomd is not running for this project. Run loom project up ${project} first.`);
          }
          throw error;
        }
      }
      if (command === 'super' && values.close) {
        if (positionals.length || values.terminal !== undefined) invalid(argumentMessages.super[1]);
        await reportAlias(routing, output);
        const { superClose } = await import('../daemon/super-up.mjs');
        output.json(await superClose({ reason: values.reason ?? 'normal' }));
        return 0;
      }
      const project = projectDirectory(values.project);
      if (command === 'super') {
        requireClientProjectScope(project);
        if (positionals.length || !/^t[0-9a-z]+$/.test(values.terminal ?? '')) invalid(argumentMessages.super[0]);
        const { requireExternalSuperCaller } = await import('../daemon/recover.mjs');
        requireExternalSuperCaller();
        await reportAlias(routing, output);
        const { superLayout } = await import('../daemon/herdr-layout.mjs');
        output.json({ ok: true, layout: await superLayout(project, values.terminal) });
        return 0;
      }
      if (positionals[0] === 'adopt') requireClientProjectScope(project);
      const { readLayout, visibleRoles } = await import('../daemon/herdr-layout.mjs');
      if (positionals[0] === 'get') {
        const role = positionals[1];
        if (positionals.length !== 2 || ![...visibleRoles, 'status'].includes(role) || values.leader || values.auditor) invalid(argumentMessages.layout[0]);
        await reportAlias(routing, output);
        const tab = readLayout(project)?.tabs[role];
        if (!tab?.terminal || tab.addr && !projectIndex(project).query({ addr: tab.addr }).some(row => row.endedAt === null)) {
          throw new CommandError('not-found', `No live ${role} terminal recorded in ${project}`);
        }
        if (values.json) output.json(tab);
        else output.human(tab.terminal);
      } else {
        if (positionals.length !== 1 || positionals[0] !== 'adopt' || values.json ||
            !visibleRoles.every(role => /^t[0-9a-z]+$/.test(values[role] ?? ''))) invalid(argumentMessages.layout[1]);
        const result = await request(project, 'layout-adopt', { leader: values.leader, auditor: values.auditor });
        await reportAlias(routing, output);
        output.json(result);
      }
      return 0;
    }
    if (command === 'senior-tool') return await runSeniorTool(rest, output);
    if (command === 'card-start') {
      const [task, ...args] = rest;
      if (!task) invalid('Expected a card ID');
      output.json(await control('spawn', ['worker', ...args], { cardId: task }));
      return 0;
    }
    if (command === 'card-evidence') {
      const [task, ...options] = rest;
      if (!task || task.startsWith('-')) invalid('Expected a card ID');
      const diffIndex = options.indexOf('--diff');
      const file = diffIndex >= 0 && !options[diffIndex + 1]?.startsWith('-') ? options[diffIndex + 1] : undefined;
      const { values } = parseArgs({ args: options.filter((_, index) => file === undefined || index !== diffIndex + 1),
        options: { ...projectArgs, ...flags('evidence', 'log', 'diff', 'json', 'all'), ...strings('tail') } });
      const views = ['evidence', 'log', 'diff'].filter(view => values[view]);
      if (views.length !== 1 || values.tail !== undefined && (!values.log || !positiveNumber(values.tail))) {
        invalid('Choose one card evidence view and use --tail only with --log');
      }
      const result = await request(projectDirectory(values.project), 'card-evidence', {
        task, action: views[0], tail: positiveNumber(values.tail) ?? 20, file,
      });
      if (values.json) output.json(result);
      else output.page(result.diff ?? (result.log?.map(entry => entry.body) ??
        [...(result.acceptance ?? []), ...(result.lastResult ? [JSON.stringify(result.lastResult)] : [])]).join('\n'),
      'card show ' + task, values.all);
      return 0;
    }
    const { values, positionals } = parse(command, rest);
    if (command === 'rotate') {
      const { json, ...args } = values;
      const directory = rotationProject(args, positionals);
      requireClientProjectScope(directory);
      const receipt = projectReceipt(directory);
      if (args.self) {
        const injectedId = process.env.LOOM_PROJECT_ID;
        if (injectedId !== undefined && injectedId !== receipt.projectId) {
          throw new CommandError('forbidden', 'Self-rotation project ID does not match the launch project.');
        }
        Object.assign(args, receipt);
      } else if (args.project !== undefined) args.project = directory;
      await reportAlias(routing, output);
      const result = await request(directory, 'rotate', args);
      const action = result.rotation?.action;
      return output.json({ ...result, ...receipt },
        action && !['rotated', 'already_rotated'].includes(action) ? 1 : 0);
    }
    if (command === 'doctor' && values.prompts && values.fix) invalid(argumentMessages.doctor[0]);
    if (command === 'mem') {
      let directory;
      try { directory = projectDirectory(values.project); }
      catch { invalid('Expected an accessible project directory'); }
      output.json(await memoryCommand(directory, positionals, values));
      return 0;
    }
    const globalOverview = command === 'status' || command === 'accounts' && !positionals.length && !values.json && !values.refresh;
    const directory = projectDirectory(values.project, undefined, { fallback: !globalOverview });
    let result;
    if (command === 'todo') {
      await todo(directory, values, positionals, output);
      return 0;
    }
    if (command === 'rule' || command === 'gate-disposition') {
      const [verb, id] = positionals;
      if (command === 'rule' && (positionals.length > 2 || ![undefined, 'list', 'show', 'status'].includes(verb) ||
        (verb === 'show' ? !id : id !== undefined) || values.role && verb !== 'status')) invalid('Invalid rule query');
      if (command === 'gate-disposition' && (positionals.length !== 2 || (verb === 'reject' ? !values.reason?.trim() : values.reason !== undefined))) {
        invalid('Expected a gate ID and, for reject, --reason TEXT');
      }
      if (command === 'rule') {
        if (verb !== 'status') unavailable('Rule query');
        const result = await request(directory, 'rule-status', { role: values.role });
        if (values.json) output.json(result);
        else output.page({ columns: ['Role', 'Address', 'State', 'Rule version', 'Rulings version'],
          rows: (result.sessions ?? []).map(({ role, addr, rules }) =>
            [role, addr, rules.state, rules.ruleVersion, rules.rulingsVersion]) }, 'rule status', values.all);
        return 0;
      }
      const result = await request(directory, 'gate-' + verb, { gate: id, reason: values.reason });
      if (values.json) output.json(result);
      else if (verb === 'reject') output.human(`OK gate ${id} REJECT`);
      else output.page([`Candidate ${result.candidate ?? 'unknown'}`, `Rulings ${result.rulingsVersion}`,
        ...(result.blocker ? [`Pending ${result.blocker}`] : []), result.packet].join('\n'), 'gate show ' + id, values.all);
      return 0;
    }
    if (command === 'lint') {
      if (positionals.length) invalid(argumentMessages.lint[0]);
      const { lintProject, lintDiagnostic } = await import('../lint/project.mjs');
      const lint = lintProject(directory, { aliases: !values['source-only'] });
      if (values.json) return output.json(lint, lint.ok ? 0 : 1);
      if (lint.ok) output.human(`Loom lint passed (${lint.files} files).`);
      else return output.error({ message: lint.violations.map(lintDiagnostic).join('\n') }, 1);
      return lint.ok ? 0 : 1;
    } else if (command === 'audit-findings') {
      const [phase] = positionals;
      if (positionals.length !== 1) invalid(argumentMessages[command][0]);
      const { id, category, evidence, regression } = values;
      try { result = await request(directory, command, { phase, id, category, evidence, regression }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        if ([id, category, evidence, regression].some(value => value !== undefined)) {
          throw new CommandError('not-ready', 'loomd must be running to record an audit finding');
        }
        const { summarizeAuditFindings } = await import('../daemon/audit-findings.mjs');
        result = { ok: true, ...summarizeAuditFindings(readNotifications(directory), phase) };
      }
    } else if (command === 'rotation-policy') {
      if (positionals.length !== 1) invalid(argumentMessages['rotation-policy'][0]);
      result = await request(directory, 'rotation-policy', { ...values,
        project: values.project === undefined ? undefined : directory, action: positionals[0] });
    } else if (command === 'memory') {
      const [action, query] = positionals;
      if (positionals.length !== 2 || action !== 'search' || !query.trim()) invalid(argumentMessages.memory[0]);
      const matches = legacyMemoryLibrary(directory).searchMemory(query);
      if (values.json) output.json(matches);
      else if (matches.length) output.human(matches.map(indexLine).join('\n'));
      return 0;
    } else if (command === 'gate' || command === 'escalate') {
      const escalate = command === 'escalate';
      const gate = positionals[escalate ? 0 : 1];
      const round = positiveNumber(values.round);
      if (escalate ? positionals.length !== 1 || !values.reason || !evidencePath(values.evidence ?? '') :
        positionals.length !== 2 || positionals[0] !== 'pack') invalid(argumentMessages[command][0]);
      if (values.round !== undefined && round === undefined || values.reuse &&
          [values.base, values.candidate, values.question].some(value => value !== undefined)) invalid(argumentMessages[command][0]);
      try { result = await request(directory, escalate ? 'escalate' : 'gate-pack', {
        gate, base: values.base, candidate: values.candidate, question: values.question, reason: values.reason,
        evidence: values.evidence, round, reuse: values.reuse, reviewer: values.reviewer, conflict: values.conflict,
      }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (command === 'pause') {
      if (positionals.length || (values.clear ? values.reason !== undefined : !values.reason?.trim())) invalid(argumentMessages.pause[0]);
      try { result = await request(directory, 'pause', { reason: values.reason, clear: values.clear }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (command === 'switch') {
      const [role] = positionals;
      if (positionals.length !== 1 || !['leader', 'auditor', 'worker'].includes(role) || !values.to?.trim()) invalid(argumentMessages.switch[0]);
      try { result = await request(directory, 'switch', { role, to: values.to }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
      if (result.session) result = await withTuiVersionWarnings(result, result.session);
    } else if (['worker-check', 'worker-handoff'].includes(command)) {
      const [target] = positionals;
      const { wip, passed, pending, reason, evidence } = values;
      if (evidence !== undefined && !evidencePath(evidence)) invalid('Evidence must be FILE[:LINE] with a positive line');
      if (command === 'worker-check' ? positionals.length :
        positionals.length > 1 || !target && (reason !== undefined || evidence !== undefined ||
          ![wip, passed, pending].every(value => value?.trim()))) invalid(argumentMessages[command].join('\n'));
      try { result = await request(directory, command, { target, wip, passed, pending, reason, evidence }); }
      catch (error) {
        if (command === 'worker-check' && error.syscall === 'connect' && ['EPERM', 'EACCES'].includes(error.code)) {
          throw new CommandError('not-ready', `Card check cannot reach loomd.sock (${error.code}). ` +
            'If the card authorizes offline baseline verification, use git rev-parse HEAD and git status --short. ' +
            'A daemon receipt still requires access to the project socket.');
        }
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (['keep', 'assign', 'release'].includes(command)) {
      const [target] = positionals;
      if (positionals.length !== 1 || !target.trim() || command === 'assign' && !values['resume-attempt']) invalid(argumentMessages[command][0]);
      try { result = await request(directory, command, { target, reason: values.reason, ...(command === 'keep' && { keep: !values.clear }) }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (command === 'hist') {
      result = await hist(values, positionals, directory, routing.combinedLog);
      if (!values.json) {
        const lines = [];
        printHistory(result, text => lines.push(text));
        output.page(lines.join('\n'), 'log ' + positionals.join(' '), values.all);
        return 0;
      }
    } else if (command === 'state' || command === 'stop') {
      if (positionals.length !== 1 || !positionals[0].trim()) invalid(`Expected one ${command} target`);
      if (command === 'stop') requireClientProjectScope(directory);
      const [target] = positionals;
      const resolveSession = () => resolveTarget(
        projectSessions(directory, values.project !== undefined || Boolean(process.env.LOOM_PROJECT)), target, callerAddress());
      let session;
      if (managedProject(directory)) {
        try {
          result = await request(directory, command, { target });
          if (command === 'state') session = projectIndex(directory).query({ addr: result.addr })[0];
        } catch (error) {
          if (!daemonAbsent(error)) throw error;
          if (command === 'stop') throw new CommandError('not-ready', 'loomd is not running for this project');
          session = resolveSession();
          result = { ok: true, addr: session.addr, ...await readState(session, directory), ...readPendingWork(directory, session.addr) };
        }
      } else if (command === 'state') {
        session = resolveSession();
        result = { ok: true, addr: session.addr, ...await readState(session, directory), ...readPendingWork(directory, session.addr) };
      } else {
        throw new CommandError('unsupported', 'loom stop requires a daemon-managed session');
      }
      if (command === 'state') {
        if (!session) throw new CommandError('not-ready', `No indexed session matches ${result.addr}`);
        result.rotations ??= projectIndex(directory).rotations().filter(item => item.project === session.project);
        result = await withTuiVersionWarnings(presentState(result, session, directory), session);
        if (!values.json && !routing.alias) return output.human(stateView(result, session));
      }
    } else {
      if (command !== 'accounts' && positionals.length) invalid(argumentMessages[command]?.[0] ?? 'Unexpected positional argument');
      if (command === 'accounts') {
        const {
          formatAccountsText, formatCodexVaultText, parseAccountClis, readVaultCodexEntries, runAccounts, runCodexVaultCommand,
        } = await import('./accounts.mjs');
        const { formatAccountOverview, globalAccountView } = await import('./account-overview.mjs');
        const includeCodexEmail = !values.json;
        const format = values.verbose ? formatAccountsText : formatAccountOverview;
        if (positionals.length) {
          const { action, result: subResult } = await runCodexVaultCommand(positionals, { ...values, project: directory, includeCodexEmail });
          result = subResult;
          if (!values.json) {
            output.human(action === 'overview'
              ? format(result, { includeCodexEmail })
              : formatCodexVaultText(action, result));
            return 0;
          }
          if (action.startsWith('magpie-')) {
            output.json(result);
            return 0;
          }
        } else {
          if (directory) result = await runAccounts({ ...values, project: directory, includeCodexEmail });
          else {
            const selected = parseAccountClis(values.cli);
            const vaultEntries = includeCodexEmail && (!selected || selected.includes('codex'))
              ? await readVaultCodexEntries(undefined, true) : [];
            result = globalAccountView(undefined, { vaultEntries, includeCodexEmail });
            if (selected) result.accounts = result.accounts.filter(account => selected.includes(account.cli));
          }
          if (!values.json) {
            output.human(format(result, { includeCodexEmail }));
            return 0;
          }
        }
      } else if (command === 'status') {
        const { compactStatus, statusSections, statusSectionUsage } = await import('./status-summary.mjs');
        const { projectStatus, printStatus, printStatusSection } = await import('./status.mjs');
        const { all, json } = values;
        if (values.view && (values.view !== 'roster' || values.section)) invalid('Use --view roster or --section');
        const section = values.view ?? values.section;
        if (section !== undefined && !statusSections.includes(section)) invalid('Invalid status section. Use --section ' + statusSectionUsage);
        const view = section ?? (all ? undefined : 'summary');
        const { offset, limit } = values;
        if ([offset, limit].some(value => value !== undefined && (view !== 'roster' || !/^\d+$/.test(value)))) {
          invalid('Roster paging requires a nonnegative integer');
        }
        if (!directory) {
          if (section && section !== 'accounts') invalid('Select a Loom project with --project DIR for this status section');
          const { globalStatus, globalProjectOverview } = await import('./global-status.mjs');
          const { formatAccountOverview } = await import('./account-overview.mjs');
          const report = await globalStatus();
          if (json) return output.json(section ? { ok: true, scope: 'global', accounts: report.accounts } : report);
          if (!section) output.document(globalProjectOverview(report.projects) + '\n');
          return output.human('\n全局账号额度\n\n' + formatAccountOverview(report));
        }
        const snapshot = await projectStatus(directory, { all, view,
          ...(offset !== undefined && { offset: Number(offset) }), ...(limit !== undefined && { limit: Number(limit) }) });
        const identity = projectReceipt(directory);
        if (section) {
          const detail = section === 'roles' ? { ok: true, roles: snapshot.sessions } : snapshot;
          if (json) output.json({ ...detail, ...identity });
          else {
            const lines = [];
            printStatusSection(section, detail, line => lines.push(line));
            output.human(lines.join('\n'));
          }
        } else {
          const report = { ...snapshot, ...identity };
          if (all) {
            const omitLimitation = ({ limitation, ...row }) => row;
            report.sessions = report.sessions.map(omitLimitation);
            report.health = { ...report.health, roles: report.health.roles.map(omitLimitation) };
          }
          if (json) output.json(all ? report : compactStatus(report));
          else {
            const lines = [];
            printStatus(report, { all, write: line => lines.push(line) });
            output.human(lines.join('\n'));
          }
        }
        return 0;
      } else if (command === 'cost') {
        const { projectCost } = await import('./cost.mjs');
        const { sessionMemory } = await import('./status.mjs');
        result = { ok: true, ...projectCost(directory, projectSessions(directory)), memory: await sessionMemory(directory) };
      } else if (command === 'doctor') {
        if (values.fix || values.prompts) requireClientProjectScope(directory);
        if (values.prompts) {
          const { promptDoctor } = await import('./prompt-doctor.mjs');
          const result = await promptDoctor(directory);
          return output.json({ ...result, ...projectReceipt(directory) }, result.ok ? 0 : 1);
        }
        const { doctor } = await import('./doctor.mjs');
        result = await doctor(directory, Boolean(values.fix));
      } else if (command === 'notifications') {
        const decision = values['needs-decision'];
        const auditEscalation = values['audit-escalation'];
        const gateComplete = values['gate-complete'];
        const resolveDecision = values['resolve-decision'];
        const writes = [values.complete, decision, gateComplete, resolveDecision].filter(value => value !== undefined).length;
        if ([values.peek, values.take, values.history].filter(Boolean).length > 1 ||
            writes > 1 || auditEscalation !== undefined && decision === undefined || values.kind !== undefined &&
            (decision === undefined || values.kind !== 'decision' || auditEscalation !== undefined) ||
            values.phase !== undefined && values.complete === undefined || values.candidate !== undefined && gateComplete === undefined ||
            (values.take || values.history) && writes || (resolveDecision !== undefined ? !values.reason?.trim() || !resolveDecision.trim() :
              values.reason !== undefined)) invalid(argumentMessages.notifications[0]);
        if (gateComplete !== undefined && !routing.alias && routing.path === 'gate pass' && roleForHelp() === 'auditor') {
          const result = await request(directory, 'gate-pass', { gate: gateComplete, candidate: values.candidate });
          if (values.json) output.json(result);
          else output.human(`OK gate ${gateComplete} ${result.verdict ?? 'PASS'}`);
          return 0;
        }
        if (resolveDecision !== undefined) {
          await writeTodo(directory, values, { action: 'done', subject: resolveDecision, reason: values.reason }, output);
          return 0;
        }
        try { result = await request(directory, command, { take: values.take, history: values.history,
          decision, kind: values.kind, auditEscalation, gateComplete, candidate: values.candidate, complete: values.complete, phase: values.phase }); }
        catch (error) {
          if (!daemonAbsent(error)) throw error;
          if (values.take || writes) {
            throw new CommandError('not-ready', 'loomd is not running for this project');
          }
          result = { ok: true, notifications: readNotifications(directory).filter(event =>
            values.history || event.takenAt == null && event.resolvedAt == null) };
        }
      } else {
        let work;
        if (managedProject(directory)) {
          try {
            const { pendingDeliveries, pendingContinuations, awaitingUser, workers } = await request(directory, 'ls');
            work = { pendingDeliveries, pendingContinuations, ...(awaitingUser?.length && { awaitingUser }), workers };
          } catch (error) { if (!daemonAbsent(error)) throw error; }
        }
        const prompts = new Map((work?.awaitingUser ?? []).map(({ addr, ...prompt }) => [addr, prompt]));
        const { workers = [], ...pending } = work ?? readPendingWork(directory);
        const workerStates = new Map(workers.map(({ addr, ...fields }) => [addr, fields]));
        result = { ok: true, ...pending,
          sessions: projectSessions(directory, values.project !== undefined || Boolean(process.env.LOOM_PROJECT)).map(row =>
            ({ ...row, ...(prompts.has(row.addr) && { state: prompts.get(row.addr).kind, userPrompt: prompts.get(row.addr) }),
              ...workerStates.get(row.addr) })) };
      }
    }
    output.json({ ...result, ...projectReceipt(directory) });
    return 0;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
