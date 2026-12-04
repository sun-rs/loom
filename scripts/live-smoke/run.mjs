#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { budgetStatus, initializeBudget, limits } from './budget.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = realpathSync(resolve(here, '../..'));
const plans = {
  codex: ['codex.short.1', 'codex.remote-connect', 'codex.remote-visible', 'codex.steer', 'codex.interrupt',
    'codex.active-host-restart', 'codex.replay', 'codex.hist-replay'],
  'codex-tui': ['codex.short.1', 'codex.remote-connect', 'codex.remote-visible'],
  'orch-main': ['orch.round.1'],
  'orch-fault': ['orch.round.4'],
  agy: ['agy.short', 'agy.long', 'agy.cross-process-esc', 'agy.replay', 'agy.reattach', 'agy.background', 'agy.hist-state'],
  opencode: ['qa1', 'abort', 'offline', 'duplicate-result', 'resume_context'],
  kimi: ['qa1', 'abort', 'offline', 'duplicate-result', 'resume_context'],
  pi: ['qa1', 'abort', 'offline', 'duplicate-result', 'resume_context'],
  chat: ['chat.two-turns'],
  'claude-esc': ['claude.cross-process-esc', 'claude.native-proof', 'claude.hist-state'],
  'claude-long': ['claude.long-paste', 'claude.native-proof', 'claude.hist-state'],
  'claude-followup': ['claude.consecutive-1', 'claude.consecutive-2', 'claude.cross-process-esc',
    'claude.native-proof', 'claude.hist-state'],
  claude: ['claude.long-paste', 'claude.consecutive-1', 'claude.consecutive-2', 'claude.cross-process-esc',
    'claude.native-proof', 'claude.hist-state'],
};

const { values } = parseArgs({ options: {
  scenario: { type: 'string', multiple: true },
  'with-claude': { type: 'boolean' },
  out: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} });
if (values.help) {
  console.log('node scripts/live-smoke/run.mjs [--scenario NAME ...] [--with-claude] [--out NEW_DIRECTORY]\n' +
    'Scenarios: ' + Object.keys(plans).join(', ') + '\n' +
    'Default: all primary scenarios except claude. codex-tui, claude-followup, claude-long, and claude-esc are focused selectors. Claude selections require --with-claude.');
  process.exit(0);
}
const selected = [...new Set(values.scenario ?? Object.keys(plans).filter(
  name => !['codex-tui', 'claude-followup', 'claude-long', 'claude-esc'].includes(name) &&
    (name !== 'claude' || values['with-claude'])))];
if (!selected.length || selected.some(name => !Object.hasOwn(plans, name)) ||
    (selected.some(name => name.startsWith('claude')) && !values['with-claude'])) {
  throw new Error('Invalid scenario selection. See --help; claude requires --with-claude.');
}
process.umask(0o077);
const prerequisites = [];
const usesPty = selected.some(name =>
  name === 'codex' || name === 'codex-tui' || name === 'agy' || name.startsWith('claude'));
if (usesPty) {
  prerequisites.push('packages/pty-holder/dist/index.js');
}
if (selected.some(name => name.startsWith('orch-'))) prerequisites.push('packages/orch-core/dist/index.js');
for (const file of prerequisites) {
  if (!existsSync(join(repo, file))) throw new Error('Missing ' + file + '. See scripts/live-smoke/README.md.');
}
if (usesPty && process.platform === 'darwin') {
  const pty = join(repo, 'packages/pty-holder/node_modules/node-pty');
  const helper = ['build/Release', 'build/Debug', 'prebuilds/darwin-' + process.arch]
    .map(path => join(pty, path, 'spawn-helper')).find(existsSync);
  try {
    if (!helper) throw new Error('Missing spawn-helper');
    accessSync(helper, constants.X_OK);
  } catch {
    throw new Error('Prepare node-pty spawn-helper first. See scripts/live-smoke/README.md.');
  }
}
const requestedOut = values.out && resolve(values.out);
const out = requestedOut
  ? join(realpathSync(dirname(requestedOut)), basename(requestedOut))
  : mkdtempSync('/tmp/cube-smoke-');
if (out === repo || out.startsWith(repo + sep)) throw new Error('Choose an output directory outside the worktree.');
if (requestedOut) mkdirSync(out, { mode: 0o700 });
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const codexVersion = spawnSync('/opt/homebrew/bin/codex', ['--version'], { encoding: 'utf8', timeout: 5000 });
const versions = { node: process.version, codex: codexVersion.status === 0 ? codexVersion.stdout.trim() : null };
const started = new Date().toISOString();
const { openHist } = await import('../../packages/cube-hist/src/index.ts');
const ledgerDirectory = mkdtempSync('/tmp/cs-ledger-');
const budget = join(ledgerDirectory, 'turns.sqlite');
const groups = [];
const active = new Set();
let stopped = false;
function interrupted() {
  stopped = true;
  for (const child of active) child.kill('SIGTERM');
}
process.on('SIGINT', interrupted);
process.on('SIGTERM', interrupted);

function run(binary, args, group, directory, log, phase, timeoutMs = 360000) {
  if (stopped) return Promise.resolve({ phase, code: null, signal: 'SIGTERM' });
  const fd = openSync(log, 'a', 0o600);
  let child;
  try {
    child = spawn(binary, args, {
      cwd: directory,
      env: { ...process.env, LIVE_SMOKE_BUDGET: budget, LIVE_SMOKE_SCOPE: group,
        CUBE_HIST_PATH: join(directory, 'hist.sqlite') },
      stdio: ['ignore', fd, fd],
    });
  } finally { closeSync(fd); }
  active.add(child);
  return new Promise(resolveRun => {
    let error, timedOut;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
    child.on('error', cause => { error = cause.code ?? cause.name; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      active.delete(child);
      resolveRun({ phase, code, signal, ...(error && { error }), ...(timedOut && { timedOut }) });
    });
  });
}

function records(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap(line => {
    if (!line.startsWith('{')) return [];
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function countHist(path, codex) {
  if (!existsSync(path)) return null;
  const hist = openHist(path, { readOnly: true });
  const starts = new Set();
  try {
    for (const { key } of hist.sessions()) {
      for (const row of hist.read({ key })) {
        const body = row.body;
        if (codex) {
          if (row.source === 'oar-record' && body.kind === 'frame' && body.body.type === 'turn/started') {
            starts.add(key.nativeId + '/' + body.body.native.turn.id);
          }
        } else if (row.source === 'oar-event' && body.kind === 'turn_started' &&
                   body.sessionId === key.nativeId && !body.agentPath.length) {
          starts.add(key.nativeId + '/' + (body.turnId ?? row.cursor));
        }
      }
    }
  } finally { hist.close(); }
  return starts.size;
}

function allocatedKiB(path) {
  const text = execFileSync('/usr/bin/du', ['-sk', path], { encoding: 'utf8' });
  return Number(text.trim().split(/\s+/, 1)[0]);
}

async function collect(name) {
  const directory = realpathSync(mkdtempSync('/tmp/cs-'));
  try {
    return await probe(name, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function probe(name, directory) {
  const log = join(out, name, 'run.jsonl');
  mkdirSync(dirname(log), { mode: 0o700 });
  const launch = (file, args, phase, maxMs) =>
    run(process.execPath, [join(here, file), ...args], name, directory, log, phase, maxMs);
  const steps = [];
  if (name === 'codex' || name === 'codex-tui') {
    steps.push(await launch('codex.mjs', [name === 'codex-tui' ? 'tui' : 'run', directory], 'hosted'));
  }
  else if (name.startsWith('orch-')) steps.push(await launch('orch.mjs', [name.slice(5), directory], name.slice(5)));
  else if (name === 'agy') steps.push(await launch('agy.mjs', ['run', directory], 'magpie'));
  else if (name.startsWith('claude')) {
    const mode = name === 'claude' ? 'run' : name.slice('claude-'.length);
    steps.push(await launch('claude.mjs', [mode, join(directory, 'session')], 'haiku'));
  }
  else if (name === 'chat') {
    steps.push(await run('python3', [join(here, 'chat-pty.py'), directory, 'kimi'], name, directory, log, 'pty'));
    steps.push(await launch('verify-chat.mjs', [directory, 'kimi'], 'history'));
  } else {
    const models = { opencode: 'opencode/deepseek-v4.1-flash-free', pi: 'aihubmix/deepseek-v4.1-flash' };
    mkdirSync(join(directory, 'cwd'), { mode: 0o700 });
    const phase = tag => launch('headless.mjs', [name, tag, directory, models[name] ?? ''], tag);
    steps.push(await phase('first'));
    if (steps[0].code === 37) {
      steps.push(await phase('read'));
      steps.push(await phase('second'));
    }
  }
  const events = records(log);
  const subscenarios = plans[name].map(label => {
    const event = events.find(row => (row.label === label || row.step === label) && row.result);
    return { name: label, result: event?.result ?? 'FAIL',
      ...(event?.reason && { reason: event.reason }), ...(!event && { reason: '未取得通过证据' }) };
  });
  const errors = events.filter(row => row.result === 'FAIL' ||
    /fatal|phase-error|internal-error|recycle-error|\.error|proof-fail|hist-replay-fail|probe_error|resume_error/.test(row.label ?? row.step ?? ''))
    .map(row => ({ check: row.label ?? row.step, reason: row.reason ?? row.error ?? '见探针日志' }));
  // The prior probe already recorded these auxiliary TUI RPC refusals.
  const knownTuiRefusals = new Set(['account/rateLimits/read', 'app/installed', 'thread/readState/update']);
  const guardFailures = events.filter(row => ['codex.final-guard', 'orch.guard'].includes(row.label)).flatMap(row => {
    const failures = [];
    if (row.modelReroute !== false) failures.push({ check: row.label, reason: 'Missing or rerouted model' });
    for (const rejected of row.rejected ?? []) {
      if (rejected.role !== 'tui' || !knownTuiRefusals.has(rejected.method) || rejected.model) {
        failures.push({ check: row.label, reason: 'Unexpected rejected RPC: ' + rejected.method });
      }
    }
    return failures;
  });
  errors.push(...guardFailures);
  if (guardFailures.length && ['codex', 'codex-tui'].includes(name)) {
    const coAttach = subscenarios.find(row => row.name === 'codex.remote-connect');
    coAttach.result = 'FAIL';
    coAttach.reason = guardFailures.map(row => row.reason).join(', ');
  }
  let observedNativeTurns;
  if (name === 'agy') observedNativeTurns = events.find(row => row.label === 'native.turn-count')?.count ?? null;
  else if (name.startsWith('claude')) observedNativeTurns = events.find(row => row.label === 'claude.budget')?.modelEnters ?? null;
  else if (name.startsWith('orch-')) {
    const path = events.find(row => row.label === 'orch.round-directory')?.directory;
    observedNativeTurns = path ? countHist(join(path, 'hist.sqlite'), true) : null;
  } else observedNativeTurns = countHist(join(directory, 'hist.sqlite'), name === 'codex' || name === 'codex-tui');

  const exitOK = steps.every(step => step.code === (step.phase === 'first' ? 37 : 0));
  const expectedTurns = { codex: 4, 'codex-tui': 1, 'orch-main': 8, 'orch-fault': 7,
    agy: 6, kimi: 4, opencode: 4, pi: 4, chat: 2, claude: 4, 'claude-followup': 3, 'claude-long': 1, 'claude-esc': 1 };
  if (observedNativeTurns !== expectedTurns[name]) {
    errors.push({ check: 'native-turn-count', reason: 'Expected ' + expectedTurns[name] + ', observed ' + observedNativeTurns });
  }
  const result = exitOK && !errors.length && subscenarios.every(row => row.result === 'PASS') ? 'PASS' : 'FAIL';
  const allocated = {
    scratchKiB: allocatedKiB(directory),
    ledgerKiB: allocatedKiB(ledgerDirectory),
    retainedKiB: allocatedKiB(out),
  };
  return { name, result, steps, subscenarios, errors, observedNativeTurns, log, allocated };
}

let accounting;
try {
  initializeBudget(budget);
  console.log('证据目录 ' + out);
  for (const name of selected) {
    if (stopped) break;
    console.log('运行 ' + name);
    let group;
    try { group = await collect(name); }
    catch (error) {
      group = { name, result: 'FAIL', errors: [{ check: 'runner', reason: error.code ?? error.name }],
        subscenarios: plans[name].map(label => ({ name: label, result: 'FAIL', reason: '未取得通过证据' })),
        observedNativeTurns: null, log: join(out, name, 'run.jsonl') };
    }
    groups.push(group);
    console.log(group.result + ' ' + name);
  }
  accounting = budgetStatus(budget);
} finally {
  rmSync(ledgerDirectory, { recursive: true, force: true });
}
const result = !stopped && groups.length === selected.length &&
  groups.every(group => group.result === 'PASS') && !accounting.blocked.length ? 'PASS' : 'FAIL';
const maxSampledKiB = Math.max(0, ...groups.filter(group => group.allocated).map(({ allocated }) =>
  allocated.scratchKiB + allocated.ledgerKiB + allocated.retainedKiB));
const disk = { maxSampledKiB, retainedKiBBeforeSummary: allocatedKiB(out) };
const summary = { result, revision, versions, started, finished: new Date().toISOString(), selected, groups, accounting, disk };
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
const groupTable = groups.map(group =>
  '| ' + [group.name, group.result, group.observedNativeTurns ?? '未核实', group.log].join(' | ') + ' |');
const failures = groups.filter(group => group.result === 'FAIL').flatMap(group =>
  group.errors.length ? group.errors.map(error => '- ' + group.name + ' / ' + error.check + ' · ' + error.reason)
    : group.subscenarios.filter(row => row.result === 'FAIL').map(row =>
      '- ' + group.name + ' / ' + row.name + ' · ' + (row.reason ?? '见探针日志')));

const budgets = Object.entries(limits).map(([runtime, limit]) => {
  const used = accounting.used.filter(row => row.runtime === runtime).reduce((sum, row) => sum + row.count, 0);
  return '| ' + [runtime, used, limit].join(' | ') + ' |';
});
const summaryText = [
  result + ' · Cube / orch 真实模型短测',
  '', '基线 `' + revision + '`，Codex CLI `' + (versions.codex ?? '未知') + '`。', '',
  '| 场景 | 结果 | 观测到的原生回合或 Enter | 日志 |', '| --- | --- | ---: | --- |', ...groupTable,
  '', '| 运行时 | 回合预算占位 | 上限 |', '| --- | ---: | ---: |', ...budgets,
  '', '场景结束前最大磁盘采样 ' + disk.maxSampledKiB + ' KiB。', '', ...failures, ...(failures.length ? [''] : []), 'JSON ' + join(out, 'summary.json'), '',
].join('\n');
writeFileSync(join(out, 'summary.md'), summaryText);
console.log(summaryText);
process.exitCode = result === 'PASS' ? 0 : 1;
