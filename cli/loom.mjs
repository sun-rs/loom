import { parseArgs } from 'node:util';
import { guidance, globalAccountsHelp, legacySpelling, publicHelp, routeCommand } from './surface.mjs';
import { launchManualCli, manualClis } from './launch.mjs';
import { durationMs } from '../lib/worker-tiers.mjs';
import { memoryCommand } from './memory.mjs';
import { roles } from '../index/index.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { control, daemonUsage, grantUsage, spawnHelp, spawnUsage, startDaemon, workerGrant } from './control.mjs';
import { checkDeliveryQueue, upgrade, upgradePendingExit, upgradeUsage } from './upgrade.mjs';
import { history, historyReader, waveHistory } from './history.mjs';
import { callerAddress, managedProject, projectDirectory, projectIndex, projectOption, projectReceipt, projectSessions } from './project.mjs';
import { send, sendAdvancedHelp, sendHelp, sendUsage } from './send.mjs';
import { CommandError, predecessors, readState, resolveTarget } from './sessions.mjs';
import { presentState } from './state.mjs';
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
import { runSeniorTool, seniorToolUsage } from './senior-tool.mjs';

const strings = (...keys) => Object.fromEntries(keys.map(key => [key, { type: 'string' }]));
const flags = (...keys) => Object.fromEntries(keys.map(key => [key, { type: 'boolean' }]));
const projectArgs = strings('project');
const help = {
  'senior-tool': [seniorToolUsage],
  lint: ['loom lint [--project DIR] [--json]'],
  'audit-findings': ['loom audit-findings <phase> [--project DIR]',
    'loom audit-findings <phase> --id ID --category CATEGORY --evidence TEXT',
    'loom audit-findings <phase> --id ID --regression PROJECT_RELATIVE_PATH'],
  hist: [
    'loom hist <role|task|addr> [--project DIR] [--turn N | --turns N] [--level L1|L2] [--json]',
    'loom hist --role ROLE [--project DIR] [--since ISO-TIME|N|turn:ADDR#N] [--turn N | --turns N] [--level L1|L2] [--json]',
    'loom hist --wave W [--project DIR] [--diff] [--evidence] [--json]',
    'loom hist --grep KW [--project DIR] [--turns N] [--level L1|L2] [--json]',
    'History paging: [--before N|turn:ADDR#N] [--page N] or [--all] for L1 summaries. Page 1 is the newest.',
    'Turn filters: [--outcome failed|aborted|quota|blocked|unverified|recovered] [--diff] [--evidence]',
    'L2 tool filters: [--tool shell|edit|read|other] [--cmd REGEX] [--tail N] [--only-failed] [--with-calls]',
  ],
  state: ['loom state <target> [--project DIR]'],
  memory: ['loom memory search <query> [--project DIR] [--json]'],
  mem: [
    'loom mem search <query> [--project DIR] [--json]',
    'loom mem show <id> [--project DIR] [--json]',
    'loom mem write --entry <json> --request-id <id> --expected-revision null [--project DIR] [--json]',
    'loom mem update <id> --entry <json> --request-id <id> --expected-revision <revision> [--project DIR] [--json]',
    'loom mem invalidate <id> --request-id <id> --expected-revision <revision> [--project DIR] [--json]',
    'loom mem proposals list [--project DIR] [--json]',
    'loom mem proposals approve <id> [--project DIR] [--json]',
    'loom mem proposals reject <id> [--reason TEXT] [--project DIR] [--json]',
  ],
  status: ['loom status [--project DIR] [--json] [--all] [--section deliveries|todos|roles|accounts|roster]'],
  pause: ['loom pause --reason TEXT [--project DIR]', 'loom pause --clear [--project DIR]'],
  accounts: [
    ...globalAccountsHelp,
    'loom accounts [--project DIR] [--json] [--refresh] [--cli CLI[,CLI...]]',
    'loom accounts add codex --from-home DIR [--alias NAME] [--codex-home DIR] [--json]',
    'loom accounts list [codex] [--json]',
    'loom admin accounts switch agy <accountRef> [--json]',
    'loom admin accounts switch codex <account> [--codex-home DIR] [--json]',
    'loom accounts remove codex <account> [--json]',
    'loom accounts codex reset-card consume [account] [--card ID] [--confirm] [--codex-home DIR] [--json]',
    'loom accounts codex magpie import <magpie-id> --from-logins FILE --operation-id UUID --confirm-source-paused [--json]',
    'loom accounts codex magpie reconcile [--json]',
    'loom accounts codex magpie export <account-ref> --output FILE --operation-id UUID [--json]',
    'loom accounts codex magpie ack --operation-id UUID --confirm-received [--json]',
    'loom accounts codex reset-card history [--json]',
    'Omit --confirm to list available card IDs and expiry dates in a dry run. To consume, supply both --card ID and --confirm.',
  ],
  up: [
    'loom up [--project DIR]',
    'loom up [--resume | --fresh] [--cli CLI] [--model MODEL] [--effort EFFORT] [--entry PATH] [--account-dir DIR] [--cwd DIR] [--timeout-ms N] [--json]',
    'Starts or resumes Super in the global "Loom" space. Legacy: loom up --project DIR (use loom project up DIR).',
  ],
  project: ['loom project up [DIR] [--project DIR]', 'loom project resume [DIR] [--project DIR] [--json]'],
  'worker-resume': ['loom worker resume [TASK|ADDR] [--project DIR] [--json]'],
  recover: ['loom project recover [--project DIR | --all-projects] [--all] [--json]'],
  resume: ['loom resume <addr> [--tier host] [--project DIR] [--cli CLI] [--model MODEL] [--account-dir DIR] [--entry PATH] [--timeout-ms N] [--json]'],
  tui: ['loom tui [--project DIR | --all] [--once]'],
  layout: [
    'loom layout get <leader|auditor|status> [--project DIR] [--json]',
    'loom layout adopt --project DIR --leader HC_ADDRESS --auditor HC_ADDRESS',
  ],
  super: ['loom super --terminal HC_ADDRESS [--project DIR]', 'loom super --close [--reason TEXT]'],
  cost: ['loom cost [--project DIR]', 'Reports role usage, rotation briefing tokens, the rolling consumption pyramid, estimated USD costs, session-tree RSS and per-turn acceptance timing.'],
  gate: ['loom gate pack <gate-id> [--round N] [--reuse] [--project DIR] [--base REF] [--candidate REF] [--question TEXT]'],
  escalate: ['loom escalate <gate-id> --reason REASON --evidence TEXT [--round N] [--project DIR] [--base REF] [--candidate REF]',
    'Leader only. Reasons: protected-file, assertion, skip-only, confirmed-fact-miss, sandbox-escape.'],
  stop: ['loom stop <target> [--project DIR]'],
  send: [sendUsage, sendHelp],
  handover: ['loom handover <leader|auditor|super> --project DIR [--to ADDR]'],
  spawn: [spawnUsage, spawnHelp],
  assign: ['loom assign --resume-attempt <task|addr> [--reason TEXT] [--project DIR]'],
  keep: ['loom keep <task|addr> [--clear] [--project DIR]'],
  release: ['loom release <task|addr> [--project DIR]'],
  'worker-check': ['loom worker-check [--project DIR]'],
  'worker-handoff': ['loom worker-handoff --wip TEXT --passed TEXT --pending TEXT [--project DIR]',
    'loom worker-handoff <task|addr> [--reason no-progress | --reason fabrication|overreach --evidence TEXT] [--project DIR]'],
  grant: [grantUsage,
    'loom grant host --standing --kinds full-test,eval,proof --project DIR --ttl DURATION --uses N --reason REASON (Super)',
    'loom grant host --revoke ID [--project DIR] (Super)',
    'loom grant host TASK --unconfined --kind full-test|eval|proof --reason REASON [--ttl DURATION] [--project DIR] (Leader)',
    'The active Leader or Auditor can self-sign standard host grants for a task until the card ends. The Leader can use --request to ask Super.',
    '--unconfined disables Loom outer Seatbelt for all CLIs. It requires Super issuance or a standing grant.'],
  rotate: ['loom rotate --self [--prepare | --reason R] [--project DIR]',
    'loom rotate --target <leader|auditor|ADDR> [--prepare | --reason R] [--cli CLI] [--model MODEL] [--effort EFFORT] [--passive] [--project DIR] (Super)'],
  'rotation-policy': ['loom rotation-policy <scope|ruling|correction|profile|error|incident|spot-check|audit|constraint|verify-note|verify|verify-decision|abort|rule-change> [--project DIR]',
    'Scope uses --phase or --goal. Records use --target, --detail and --evidence FILE[:LINE] where required. See docs/ORG.md for actions and verdicts.'],
  switch: ['loom switch <leader|auditor|worker> --project DIR --to <1-based index|cli/model/effort[/fast]>'],
  daemon: [daemonUsage],
  upgrade: [upgradeUsage],
  ls: ['loom ls [--project DIR]'],
  doctor: ['loom doctor --project DIR [--fix | --prompts]', 'Reports project-owned residue. --prompts checks local CLI versions and prompt handling in an isolated test.'],
  notifications: [
    'loom notifications [--project DIR] [--peek|--take|--history]',
    'loom notifications [--project DIR] --needs-decision TEXT [--kind decision | --audit-escalation REASON]',
    'loom notifications [--project DIR] --resolve-decision ID --reason TEXT',
    'loom notifications [--project DIR] --complete TEXT [--phase ID]',
    'loom notifications [--project DIR] --gate-complete ID [--candidate SHA]',
    'Previews pending events by default. --take acknowledges them. --history includes acknowledged events.',
  ],
};
const commands = {
  hist: { ...strings('turn', 'turns', 'level', 'role', 'project', 'since', 'before', 'page', 'outcome', 'wave', 'grep', 'tool', 'cmd', 'tail'),
    ...flags('json', 'diff', 'evidence', 'only-failed', 'with-calls', 'all') },
  lint: { ...projectArgs, ...flags('json', 'source-only', 'all') },
  'audit-findings': { ...projectArgs, ...strings('id', 'category', 'evidence', 'regression') },
  state: { ...projectArgs, ...flags('json', 'all') }, stop: projectArgs,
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
    ...flags('json', 'refresh', 'offline', 'confirm', 'confirm-source-paused', 'confirm-received'),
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
  gate: { ...projectArgs, ...strings('base', 'candidate', 'question', 'round', 'reviewer', 'conflict', 'evidence'), ...flags('reuse') },
  escalate: { ...projectArgs, ...strings('base', 'candidate', 'reason', 'evidence', 'round') },
  memory: { ...projectArgs, ...flags('json') },
  mem: { ...projectArgs, ...strings('entry', 'request-id', 'expected-revision', 'reason'), ...flags('json') },
  'rotation-policy': { ...projectArgs, ...strings('target', 'id', 'detail', 'evidence', 'verdict', 'phase', 'goal', 'version', 'supersedes', 'delivery', 'candidate') },
  switch: { ...projectArgs, ...strings('to') },
  rotate: { ...projectArgs, ...flags('self', 'prepare', 'passive'), ...strings('target', 'reason', 'cli', 'model', 'effort') },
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

async function hist(values, positionals, directory, combined) {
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
    return { ...output, wave, waves: await waveHistory(sessions, reader, directory, wave, { showDiff, evidence }) };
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

const emit = value => console.log(JSON.stringify(value));
const errorExit = code => code === 'invalid-arguments' ? 2 :
  ['forbidden', 'permission-denied', 'not-found', 'ambiguous-target'].includes(code) ? 3 :
    ['not-ready', 'not-implemented', 'state-conflict'].includes(code) ? 4 : 1;

function render(entries, invocation, all) {
  let lines = entries.flatMap(line => String(line).split(/\r?\n/));
  if (!all && lines.length > 20) lines = [...lines.slice(0, 19), '更多：loom ' + invocation + ' --all'];
  if (lines.length) console.log(lines.join('\n'));
}

function roleForHelp() {
  const project = process.env.LOOM_PROJECT;
  const addr = callerAddress();
  if (project && addr) return projectSessions(projectDirectory()).find(row => row.addr === addr && row.endedAt === null)?.role;
}

function evidencePath(value) {
  return /^[^\0\r\n:]+(?::[1-9]\d*)?$/.test(value) && Boolean(value.split(':')[0].trim());
}

const unavailable = name => { throw new CommandError('not-implemented', name + ' is not implemented yet'); };

function renderTodos(rows, invocation, all) {
  render(rows.map(row => {
    const title = (row.text ?? row.subject ?? row.type).replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ');
    const age = row.waitingMs === undefined ? '' :
      ` ${row.owner} ${row.stage} ${Math.floor(row.waitingMs / 60_000)}m${row.overdue ? ' overdue' : ''}`;
    return `${row.id}${age} · ${title}`;
  }), invocation, all);
}

async function todo(directory, values, positionals) {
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
      if (values.json) emit({ ...receipt, todo: displayed });
      else renderTodos([displayed], 'todo show ' + displayed.id, all);
    } else {
      const displayed = rows.map(displayTodo);
      if (values.json) emit({ ...receipt, [result.notifications ? 'notifications' : 'todos']: displayed });
      else renderTodos(displayed, 'todo', all);
    }
    return;
  }

  if (tail.length !== 1 || !tail[0].trim() || values.overdue || values.all || values.peek || values.history) invalid('Expected a todo ID or subject');
  const [subject] = tail;
  if (verb === 'done') {
    if (!reason?.trim() || [kind, due, owner, phase, evidence].some(value => value !== undefined)) {
      invalid('Todo done requires --reason TEXT');
    }
    await writeTodo(directory, values, { action: 'done', subject, reason });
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
    await writeTodo(directory, values, { action: 'add', subject, owner, due, kind });
    return;
  }
  emit({ ...await request(directory, 'notifications', args), ...projectReceipt(directory) });
}

async function writeTodo(directory, values, args) {
  const result = await request(directory, 'todo', args);
  const row = displayTodo(result.todo);
  if (values.json) emit({ ...result, ...projectReceipt(directory), todo: row });
  else console.log(`OK todo ${row.id} owner=${row.owner}`);
}

function isMagpieCommand(args) {
  const offset = args[0] === 'admin' ? 1 : 0;
  return args[offset] === 'accounts' && args[offset + 1] === 'codex' && args[offset + 2] === 'magpie';
}

function reportError(error, args, { manual = false } = {}) {
  const code = typeof error.code === 'string' && /^[a-z-]+$/.test(error.code) ? error.code : 'unavailable';
  if (isMagpieCommand(args)) {
    const message = code === 'invalid-arguments' ? 'Check arguments with loom admin accounts codex magpie --help.' :
      code === 'unavailable' ? 'Magpie handoff could not reach its local service.' : error.message;
    emit({ ok: false, error: { code, message } });
    return errorExit(code);
  }
  let hint = '';
  if (!manual) {
    let project;
    try { project = projectDirectory(); } catch { project = process.cwd(); }
    hint = guidance(args, code, error.message, project);
  }
  emit({ ok: false, error: { code, message: error.message + hint,
    ...(error.freshCommand && { freshCommand: error.freshCommand }) } });
  return errorExit(code);
}

export async function main(argv, manualOptions) {
  const [group, ...rest] = argv;
  if (manualClis.includes(group)) {
    try { return await launchManualCli({ cli: group, args: rest }, manualOptions); }
    catch (error) { return reportError(error, [group], { manual: true }); }
  }
  const advanced = group === '--help-all' || rest.includes('--help-all');
  if (!group || ['help', '--help', '-h', '--help-all'].includes(group) || advanced) {
    const topic = group === 'help' ? rest.filter(arg => arg !== '--help-all').join(' ') : advanced && group !== '--help-all' ? group : undefined;
    const role = advanced ? undefined : roleForHelp();
    console.log(publicHelp(role, advanced, topic).join('\n'));
    return 0;
  }
  if (rest.length === 1 && ['--help', '-h'].includes(rest[0]) && Object.hasOwn(help, group) &&
      legacySpelling([group]) && !['layout', 'handover'].includes(group)) {
    console.log([...help[group], projectOption].join('\n'));
    return 0;
  }
  if (rest.at(-1) === '--help' || rest.at(-1) === '-h') {
    const topic = [group, ...rest.slice(0, -1)].join(' ');
    const lines = publicHelp(roleForHelp(), false, topic);
    if (lines.length) { console.log(lines.join('\n')); return 0; }
  }
  try {
    if (group === 'accounts' && ['switch', 'migrate'].includes(rest[0])) {
      const { values, positionals } = parse('global-accounts', rest);
      const { runGlobalAccounts, formatGlobalAccounts } = await import('./global-accounts.mjs');
      const result = await runGlobalAccounts(positionals, values);
      if (values.json) emit(result);
      else console.log(formatGlobalAccounts(result));
      return 0;
    }
    const routing = routeCommand(argv);
    if (routing.alias) {
      if (process.env.LOOM_PROJECT && process.env.LOOM_ADDR) {
        try { await request(projectDirectory(), 'cli-alias', { alias: routing.alias }, { timeout: 750 }); }
        catch { /* A legacy daemon or offline project can still serve the command. */ }
      } else if (process.stderr.isTTY) console.error('→ 新写法：loom ' + routing.path);
    }
    return await runCommand(routing, argv);
  } catch (error) {
    return reportError(error, argv);
  }
}

async function runCommand(routing, argv) {
  const { command, args: rest } = routing;
  {
    if (command === 'send') {
      if (rest.length === 1 && rest[0] === '--help-advanced') {
        console.log([sendUsage, sendHelp, sendAdvancedHelp, projectOption].join('\n'));
        return 0;
      }
      const result = await send(rest);
      if (!result.ok) return reportError(result.error, argv);
      if (rest.includes('--json')) emit(result);
      else if (result.status === 'recorded') console.log('OK Super todo ' + result.todoId);
      else console.log('OK send ' + (result.id ?? result.deliveryId ?? result.receipt ?? result.addr ?? 'queued'));
      return 0;
    }
    if (command === 'spawn' || command === 'daemon') {
      const result = await control(command, rest);
      if (result) emit(result);
      return result?.ok === false ? result.pending ? upgradePendingExit : 1 : 0;
    }
    if (command === 'grant') {
      emit(await workerGrant(rest));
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
        emit(result);
        return result.ok ? 0 : upgradePendingExit;
      }
      const result = await request(directory, command, { action, id, reason });
      if (json) emit(result);
      else console.log(`OK delivery ${id} ${result.delivery.status}`);
      return 0;
    }
    if (command === 'upgrade') {
      const result = await upgrade(rest);
      emit(result);
      return result.eligible === false ? 4 : result.ok ? 0 : result.pending || result.check ? upgradePendingExit : 1;
    }
    if (command === 'handover') {
      const { main: handover, queueBrief } = await import('../handover/cli.mjs');
      return await handover(rest, {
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
          if (result.project) emit({ ...result, ...projectReceipt(result.project) });
          else emit(result);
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
      emit(await testFixtureOrphans({ ids: positionals, execute: values.execute,
        protectedPaths: values.project ? [projectDirectory(values.project)] : [] }));
      return 0;
    }
    if (['up', 'project', 'recover', 'resume', 'worker-resume', 'tui', 'layout', 'super'].includes(command)) {
      const { values, positionals } = parse(command, rest);
      if (command === 'tui') {
        if (positionals.length || values.all && values.project !== undefined) invalid(help.tui[0]);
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
        if (!['up', 'resume'].includes(action) || positionals.length > 2 || dir && values.project !== undefined) invalid(help.project[0]);
        const project = projectDirectory(dir ?? values.project);
        if (action === 'up') emit(await runProjectUp(project));
        else {
          const { requireSuperCaller } = await import('../daemon/recover.mjs');
          requireSuperCaller(process.env, project);
          await startDaemon(project);
          emit({ ...await request(project, 'project-resume', {}), ...projectReceipt(project) });
        }
        return 0;
      }
      if (command === 'worker-resume') {
        if (positionals.length > 1 || positionals[0] === '') invalid(help['worker-resume'][0]);
        const project = projectDirectory(values.project);
        emit({ ...await request(project, 'worker-resume', { target: positionals[0] }), ...projectReceipt(project) });
        return 0;
      }
      if (command === 'up') {
        if (values.project !== undefined) {
          if (positionals.length) invalid(help.up[0]);
          emit(await runProjectUp(projectDirectory(values.project)));
          return 0;
        }
        if (positionals.length) invalid(help.up[0]);
        const timeoutMs = values['timeout-ms'] === undefined ? undefined : positiveNumber(values['timeout-ms']);
        if (values['timeout-ms'] !== undefined && timeoutMs === undefined) invalid('Expected a positive integer for --timeout-ms');
        const { formatSuperChooseText, superUp } = await import('../daemon/super-up.mjs');
        const result = await superUp({
          resume: values.resume, fresh: values.fresh, cli: values.cli, model: values.model, effort: values.effort,
          entry: values.entry, accountDir: values['account-dir'], cwd: values.cwd, cliVersion: values['cli-version'],
          ...(timeoutMs !== undefined && { readyTimeoutMs: timeoutMs }),
        });
        if (result.action === 'choose' && !values.json) console.log(formatSuperChooseText(result));
        else emit(result);
        return 0;
      }
      if (command === 'recover') {
        if (positionals.length || values['all-projects'] && values.project !== undefined) invalid(help.recover[0]);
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
        if (values.json) emit(result);
        else console.log(formatRecoverText(result));
        return 0;
      }
      if (command === 'resume') {
        const [target] = positionals;
        if (positionals.length !== 1 || !target.trim()) invalid(help.resume[0]);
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
          emit({ ...result, ...projectReceipt(project) });
          return 0;
        } catch (error) {
          if (daemonAbsent(error)) {
            throw new CommandError('not-ready', `loomd is not running for this project. Run loom project up ${project} first.`);
          }
          throw error;
        }
      }
      if (command === 'super' && values.close) {
        if (positionals.length || values.terminal !== undefined) invalid(help.super[1]);
        const { superClose } = await import('../daemon/super-up.mjs');
        emit(await superClose({ reason: values.reason ?? 'normal' }));
        return 0;
      }
      const project = projectDirectory(values.project);
      const { readLayout, superLayout, visibleRoles } = await import('../daemon/herdr-layout.mjs');
      if (command === 'super') {
        if (positionals.length || !/^t[0-9a-z]+$/.test(values.terminal ?? '')) invalid(help.super[0]);
        emit({ ok: true, layout: await superLayout(project, values.terminal) });
      } else if (positionals[0] === 'get') {
        const role = positionals[1];
        if (positionals.length !== 2 || ![...visibleRoles, 'status'].includes(role) || values.leader || values.auditor) invalid(help.layout[0]);
        const tab = readLayout(project)?.tabs[role];
        if (!tab?.terminal || tab.addr && !projectIndex(project).query({ addr: tab.addr }).some(row => row.endedAt === null)) {
          throw new CommandError('not-found', `No live ${role} terminal recorded in ${project}`);
        }
        if (values.json) emit(tab);
        else console.log(tab.terminal);
      } else {
        if (positionals.length !== 1 || positionals[0] !== 'adopt' || values.json ||
            !visibleRoles.every(role => /^t[0-9a-z]+$/.test(values[role] ?? ''))) invalid(help.layout[1]);
        emit(await request(project, 'layout-adopt', { leader: values.leader, auditor: values.auditor }));
      }
      return 0;
    }
    if (command === 'senior-tool') return await runSeniorTool(rest);
    if (command === 'card-start') {
      const [task, ...args] = rest;
      if (!task) invalid('Expected a card ID');
      emit(await control('spawn', ['worker', ...args], { cardId: task }));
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
      if (values.json) emit(result);
      else render(result.diff?.split('\n') ?? result.log?.map(entry => entry.body) ??
        [...(result.acceptance ?? []), ...(result.lastResult ? [JSON.stringify(result.lastResult)] : [])],
      'card show ' + task, values.all);
      return 0;
    }
    const { values, positionals } = parse(command, rest);
    if (command === 'doctor' && values.prompts && values.fix) invalid(help.doctor[0]);
    if (command === 'mem') {
      let directory;
      try { directory = projectDirectory(values.project); }
      catch { invalid('Expected an accessible absolute project directory'); }
      emit(await memoryCommand(directory, positionals, values));
      return 0;
    }
    const directory = projectDirectory(values.project);
    let result;
    if (command === 'todo') {
      await todo(directory, values, positionals);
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
        if (values.json) emit(result);
        else render((result.sessions ?? []).map(({ role, addr, rules }) =>
          `${role} ${addr} · ${rules.state} · ${rules.ruleVersion} · ${rules.rulingsVersion}`), 'rule status', values.all);
        return 0;
      }
      const result = await request(directory, 'gate-' + verb, { gate: id, reason: values.reason });
      if (values.json) emit(result);
      else if (verb === 'reject') console.log(`OK gate ${id} REJECT`);
      else render([`Candidate ${result.candidate ?? 'unknown'}`, `Rulings ${result.rulingsVersion}`,
        ...(result.blocker ? [`Pending ${result.blocker}`] : []), ...result.packet.split('\n')], 'gate show ' + id, values.all);
      return 0;
    }
    if (command === 'lint') {
      if (positionals.length) invalid(help.lint[0]);
      const { lintProject, lintDiagnostic } = await import('../lint/project.mjs');
      const lint = lintProject(directory, { aliases: !values['source-only'] });
      if (values.json) emit(lint);
      else if (lint.ok) console.log(`Loom lint passed (${lint.files} files).`);
      else console.error(lint.violations.map(lintDiagnostic).join('\n'));
      return lint.ok ? 0 : 1;
    } else if (command === 'audit-findings') {
      const [phase] = positionals;
      if (positionals.length !== 1) invalid(help[command][0]);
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
    } else if (command === 'rotate') {
      if (positionals.length || values.prepare && values.reason !== undefined ||
          Boolean(values.self) === Boolean(values.target) || values.self && values.passive) invalid(help.rotate[0]);
      result = await request(directory, 'rotate', values);
    } else if (command === 'rotation-policy') {
      if (positionals.length !== 1) invalid(help['rotation-policy'][0]);
      result = await request(directory, 'rotation-policy', { ...values, action: positionals[0] });
    } else if (command === 'memory') {
      const [action, query] = positionals;
      if (positionals.length !== 2 || action !== 'search' || !query.trim()) invalid(help.memory[0]);
      const matches = legacyMemoryLibrary(directory).searchMemory(query);
      if (values.json) emit(matches);
      else if (matches.length) console.log(matches.map(indexLine).join('\n'));
      return 0;
    } else if (command === 'gate' || command === 'escalate') {
      const escalate = command === 'escalate';
      const gate = positionals[escalate ? 0 : 1];
      const round = positiveNumber(values.round);
      if (escalate ? positionals.length !== 1 || !values.reason || !evidencePath(values.evidence ?? '') :
        positionals.length !== 2 || positionals[0] !== 'pack') invalid(help[command][0]);
      if (values.round !== undefined && round === undefined || values.reuse &&
          [values.base, values.candidate, values.question].some(value => value !== undefined)) invalid(help[command][0]);
      try { result = await request(directory, escalate ? 'escalate' : 'gate-pack', {
        gate, base: values.base, candidate: values.candidate, question: values.question, reason: values.reason,
        evidence: values.evidence, round, reuse: values.reuse, reviewer: values.reviewer, conflict: values.conflict,
      }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (command === 'pause') {
      if (positionals.length || (values.clear ? values.reason !== undefined : !values.reason?.trim())) invalid(help.pause[0]);
      try { result = await request(directory, 'pause', { reason: values.reason, clear: values.clear }); }
      catch (error) {
        if (!daemonAbsent(error)) throw error;
        throw new CommandError('not-ready', 'loomd is not running for this project');
      }
    } else if (command === 'switch') {
      const [role] = positionals;
      if (positionals.length !== 1 || !['leader', 'auditor', 'worker'].includes(role) || !values.to?.trim()) invalid(help.switch[0]);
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
          ![wip, passed, pending].every(value => value?.trim()))) invalid(help[command].join('\n'));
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
      if (positionals.length !== 1 || !target.trim() || command === 'assign' && !values['resume-attempt']) invalid(help[command][0]);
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
        render(lines, 'log ' + positionals.join(' '), values.all);
        return 0;
      }
    } else if (command === 'state' || command === 'stop') {
      if (positionals.length !== 1 || !positionals[0].trim()) invalid(`Expected one ${command} target`);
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
      }
    } else {
      if (command !== 'accounts' && positionals.length) invalid(help[command][0]);
      if (command === 'accounts') {
        const {
          formatAccountsText, formatCodexVaultText, runAccounts, runCodexVaultCommand,
        } = await import('./accounts.mjs');
        if (positionals.length) {
          const { action, result: subResult } = await runCodexVaultCommand(positionals, { ...values, project: directory });
          result = subResult;
          if (!values.json) {
            console.log(action === 'overview'
              ? formatAccountsText(result, { color: process.stdout.isTTY && !Object.hasOwn(process.env, 'NO_COLOR') })
              : formatCodexVaultText(action, result));
            return 0;
          }
          if (action.startsWith('magpie-')) {
            emit(result);
            return 0;
          }
        } else {
          result = await runAccounts({ ...values, project: directory });
          if (!values.json) {
            console.log(formatAccountsText(result, { color: process.stdout.isTTY && !Object.hasOwn(process.env, 'NO_COLOR') }));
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
        const snapshot = await projectStatus(directory, { all, view,
          ...(offset !== undefined && { offset: Number(offset) }), ...(limit !== undefined && { limit: Number(limit) }) });
        const identity = projectReceipt(directory);
        if (section) {
          const detail = section === 'roles' ? { ok: true, roles: snapshot.sessions } : snapshot;
          if (json) emit({ ...detail, ...identity });
          else printStatusSection(section, detail);
        } else {
          const report = { ...snapshot, ...identity };
          if (all) {
            const omitLimitation = ({ limitation, ...row }) => row;
            report.sessions = report.sessions.map(omitLimitation);
            report.health = { ...report.health, roles: report.health.roles.map(omitLimitation) };
          }
          if (json) emit(all ? report : compactStatus(report));
          else printStatus(report, { all });
        }
        return 0;
      } else if (command === 'cost') {
        const { projectCost } = await import('./cost.mjs');
        const { sessionMemory } = await import('./status.mjs');
        result = { ok: true, ...projectCost(directory, projectSessions(directory)), memory: await sessionMemory(directory) };
      } else if (command === 'doctor') {
        if (values.prompts) {
          const { promptDoctor } = await import('./prompt-doctor.mjs');
          const result = await promptDoctor(directory);
          emit({ ...result, ...projectReceipt(directory) });
          return result.ok ? 0 : 1;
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
              values.reason !== undefined)) invalid(help.notifications[0]);
        if (gateComplete !== undefined && !routing.alias && routing.path === 'gate pass' && roleForHelp() === 'auditor') {
          const result = await request(directory, 'gate-pass', { gate: gateComplete, candidate: values.candidate });
          if (values.json) emit(result);
          else console.log(`OK gate ${gateComplete} ${result.verdict ?? 'PASS'}`);
          return 0;
        }
        if (resolveDecision !== undefined) {
          await writeTodo(directory, values, { action: 'done', subject: resolveDecision, reason: values.reason });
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
    emit({ ...result, ...projectReceipt(directory) });
    return 0;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
