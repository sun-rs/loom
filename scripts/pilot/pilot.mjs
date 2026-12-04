#!/opt/homebrew/bin/node
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appP1Candidate, createLoomApp } from '../../packages/app-roles/src/orchestrator.ts';
import { runCli } from '../../packages/app-cli/src/cli.ts';
import { openHist } from '../../packages/cube/src/index.ts';
import { dispatchSessionAddress } from '../../packages/orch/src/index.ts';
import { serve } from '../../packages/pty-holder/dist/service.js';
import { seniorLauncher } from './senior.mjs';
import { codex, codexModel, defaultCodexHome, goal, limits, pilot, project, target, workspace } from './config.mjs';
import { createPilotMemory } from './memory.mjs';

const mode = process.argv[2];
const root = join(workspace, '.pilot');
const statusPath = join(root, 'status.txt');
if (mode === 'status') {
  const refresh = process.argv[3] === '--live';
  do {
    if (refresh) process.stdout.write('\x1b[H\x1b[2J');
    process.stdout.write(existsSync(statusPath) ? readFileSync(statusPath, 'utf8') : 'Solars 研究启动中\n');
    if (refresh) await delay(2000);
  } while (refresh);
  process.exit(0);
}
if (!['start', 'boot-check'].includes(mode)) throw new Error('Usage: pilot.mjs start|boot-check|status [--live]');

process.umask(0o077);
mkdirSync(workspace, { recursive: true, mode: 0o700 });
if (realpathSync(workspace) !== workspace || realpathSync(target) !== target) throw new Error('Pilot paths must be canonical');
const projectConfig = JSON.parse(readFileSync(process.env.PILOT_PROJECT_CONFIG ?? join(pilot, 'project.json'), 'utf8'));
const permissionMode = Object.fromEntries(['leader', 'auditor'].map(role =>
  [role, projectConfig[role]?.permissionMode ?? 'auto']));
const used = {
  agy: Number(process.env.PILOT_AGY_USED ?? 0), codex: Number(process.env.PILOT_CODEX_USED ?? 0),
};
if (Object.entries(used).some(([runtime, count]) => !Number.isSafeInteger(count) || count < 0 || count >= limits[runtime]))
  throw new Error('Invalid remaining pilot turn budget');
const started = Date.now();
const deadline = Math.min(started + limits.wallMs, Number(process.env.PILOT_DEADLINE ?? Infinity));
if (!Number.isSafeInteger(deadline) || deadline <= started) throw new Error('Pilot wall-clock budget exhausted');
mkdirSync(root, { mode: 0o700 });
const scratch = realpathSync(mkdtempSync('/tmp/solars-pilot-'));
const runtimeDir = join(scratch, 'h');
mkdirSync(runtimeDir, { mode: 0o700 });
const logPath = join(root, 'events.jsonl');
const charter = join(root, 'charter.md');
const snapshot = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('/usr/bin/git', ['--no-optional-locks', '-C', target, ...args],
  { env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8', timeout: 5000 }).trimEnd();
const base = git('rev-parse', 'HEAD');
const originalStatus = git('status', '--porcelain=v1', '--untracked-files=all');
if (originalStatus) throw new Error('Solars is not clean at launch');
const charterBody = `# ${project}\n\n${goal}\n\n- 固定目标 ${target} @ ${base}\n- 目标仓及现有会话只读，所有制品写到 ${workspace}\n- Leader / Auditor 用受管 agy，Worker 用受管 Codex Sol medium\n- WIP 常态 3，硬上限 5；无人工作为 Super\n`;
writeFileSync(charter, charterBody, { flag: 'wx' });
const log = (label, evidence = {}) => writeFileSync(logPath,
  JSON.stringify({ at: new Date().toISOString(), label, ...evidence }) + '\n', { flag: 'a' });
const safeError = error => String(error?.message ?? error).replace(/Bearer\s+\S+/gi, '[redacted]')
  .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, '[email]').slice(0, 360);
const fault = error => log('app.error', { error: safeError(error), source: error?.stack?.split('\n').slice(1, 5) });
const finished = Promise.withResolvers();
let stopping = false;
const lifetime = new AbortController();
function stop(reason) {
  if (stopping) return;
  stopping = true;
  lifetime.abort();
  log('app.stop', { reason });
  finished.resolve();
}
const wall = setTimeout(() => stop('wall-clock limit'), deadline - started);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop(signal));
const turns = { agy: new Set(), codex: new Set() };
function book(runtime, slot, input) {
  const key = JSON.stringify([slot, input]);
  if (turns[runtime].has(key)) return;
  if (Date.now() >= deadline || used[runtime] + turns[runtime].size >= limits[runtime]) {
    stop(runtime + ' turn limit');
    throw new Error('Pilot turn limit reached');
  }
  turns[runtime].add(key);
  log('turn.admitted', { runtime, slot, count: turns[runtime].size });
}
const history = openHist(join(root, 'hist.sqlite'));
const holder = await serve(runtimeDir);
const senior = seniorLauncher(scratch, runtimeDir, log, lifetime.signal);
const bindings = new Map(), inboxes = new Map(), tabs = [], watchers = [];
const version = execFileSync(codex, ['--version'], { encoding: 'utf8', timeout: 3000 }).trim().match(/\d+\.\d+\.\d+/)?.[0];
const sender = { runtime: 'pilot', nativeId: project };
const db = join(root, 'orch.sqlite');
const app = createLoomApp({
  project, history, currentCharterSha256: () => snapshot(readFileSync(charter)),
  approval: { candidate: appP1Candidate, project, charterSha256: snapshot(charterBody),
    runtimes: Object.fromEntries(Object.entries(permissionMode).map(([role, value]) =>
      [role, { runtime: 'agy', mode: 'tui', permissionMode: value }])),
    readOnlyResearch: { executable: { command: join(pilot, 'codex-proxy.mjs'), version },
      codex: { model: codexModel, effort: 'medium', artifactCwd: true } } },
  tui: { runtimeDir, agy: slot => senior.options(slot.role, join(runtimeDir, slot.role, '.gemini', 'antigravity-cli')) },
  delivery: { db, scheduling: { maxConcurrent: 3 }, onError: fault, transportTimeoutMs: 45_000 },
  oa: { directory: root, sender, cards: {}, resultMs: 40_000, onEvent: event => log('oa.reminder', event), onError: fault,
    incidents: { finalNotifier: intent => { log('oa.incident.user', { id: intent.id, kind: intent.kind }); } } },
  beforePrompt: (slot, input) => book(slot.role === 'worker' ? 'codex' : 'agy', slot.id, input),
});
const runId = app.core.createRun({ objective: goal }).id;
let eventCursor = 0;
const memory = createPilotMemory({ storageDir: join(workspace, '.pilot-memory'), project, app, history, log });
const cli = directory => `${join(pilot, 'loom.mjs')} ${directory}`;
const report = join(workspace, 'RESEARCH.md'), candidates = join(workspace, 'candidates');
const gateReport = join(workspace, 'AUDIT.md');
const roleAddress = role => dispatchSessionAddress(app.roles.who(bindings.get(role)).key);
const mail = ({ id, to, from = dispatchSessionAddress(sender), ...rest }) =>
  app.core.insertMessage({ runId, id, to, from, ...rest });
const good = (id, data) => ({ stdout: JSON.stringify({ id, ...data }, null, 2) + '\n', stderr: '', exitCode: 0 });
const bad = error => ({ stdout: '', stderr: safeError(error) + '\n', exitCode: 1 });
const toolsByRole = {
  leader: 'card start/show/accept，status，gate pack，decision request，mem write',
  auditor: 'status，gate pass/reject，mem list/approve/reject/write',
  worker: 'card check/show/report，status',
};
function summarize() {
  const { stdout } = lastStatus;
  const info = app.status();
  const usage = app.usage();
  const view = `${project}  ${new Date().toISOString()}\n${stdout}` + usage.byRole.map(row =>
    `${row.role} · 回合 ${row.turns} · 请求 ${row.requests ?? '未知'} · token ${row.rawTokens ?? '未知'}`).join('\n') + '\n';
  writeFileSync(statusPath + '.tmp', view);
  renameSync(statusPath + '.tmp', statusPath);
  return { info, usage };
}
let lastStatus = { stdout: '' };
let capture;
function verifyTarget() {
  const finalStatus = git('status', '--porcelain=v1', '--untracked-files=all');
  const finalBase = git('rev-parse', 'HEAD');
  log('solars.git-check', { clean: finalStatus === '', baseUnchanged: finalBase === base });
  if (finalStatus || finalBase !== base) {
    process.exitCode = 1;
    stop('Solars Git state changed');
  }
  return { finalStatus, finalBase };
}
async function refresh() {
  lastStatus = await runCli(['status', '--project', project], app.readPorts);
  const { info, usage } = summarize();
  const before = eventCursor;
  let settled = false;
  for (let rows; (rows = app.core.events.read(eventCursor)).length; eventCursor = rows.at(-1).sequence) {
    for (const row of rows) {
      log('orch.' + row.type, { sequence: row.sequence, id: row.objectId,
        status: row.status, task: row.taskId, dispatch: row.dispatchId, from: row.from, to: row.to });
      settled ||= row.type === 'turn.completed' || row.type === 'dispatch.settled';
    }
  }
  if (settled) verifyTarget();
  if (eventCursor !== before && !stopping) {
    void memory.tick();
    for (const item of app.oa.list({ filter: item => item.owner === 'user' && item.type === 'decision' }).items) {
      const decision = app.core.getMessageById('pilot-default:' + item.id);
      if (!decision) continue;
      app.oa.done(item.id, decision.body);
      mail({ id: 'pilot-answer:' + item.id, to: `run:${runId}`, type: 'status', subject: '用户授权的默认决定',
        body: decision.body, payload: JSON.stringify({ event: 'decision' }) });
      log('user.proxy', { id: item.id, resolution: decision.body });
    }
  }
  const tasks = app.core.listTasks({ runId }).map(task => ({ id: task.id, status: task.status,
    result: task.result, dispatch: app.core.getDispatchContext(task.id), card: app.oa.cards.show(task.id) }));
  capture = { info, usage, tasks, reminders: app.oa.history({ limit: 100 }), incidents: app.oa.incidents.list(),
    decisions: app.oa.list({ owner: 'user', all: true }), tabs, turns: { codex: turns.codex.size, agy: turns.agy.size } };
}

function under(path, parent) {
  return typeof path === 'string' && path.startsWith(parent + '/') && resolve(path) === path;
}
function regular(path, parent) {
  return under(path, parent) && realpathSync(path) === path && lstatSync(path).isFile();
}
function ensureDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (realpathSync(path) !== path) throw new Error('Workspace directory must be canonical');
}

const authoring = join(workspace, 'cards');
const evidenceRoot = join(workspace, 'evidence');
for (const directory of [authoring, evidenceRoot, candidates]) ensureDirectory(directory);
const candidatesReady = () => {
  const files = readdirSync(candidates).filter(name => name.endsWith('.md')).map(name => join(candidates, name));
  if (files.length < 3 || files.length > 8 || !files.every(path => regular(path, candidates))) throw new Error('门禁需要 3–8 个独立候选任务 Markdown 文件');
  return files;
};
const putFile = (path, data) => {
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  try { renameSync(temporary, path); }
  finally { rmSync(temporary, { force: true }); }
};
function openInbox(id, role, directory) {
  ensureDirectory(directory);
  inboxes.set(id, { role, directory });
  const working = new Set();
  const drain = () => {
    if (stopping) return;
    for (const name of readdirSync(directory)) {
      if (!/^[a-f0-9-]{36}\.request$/.test(name) || working.has(name)) continue;
      const request = join(directory, name), result = request.slice(0, -8) + '.result';
      if (existsSync(result)) continue;
      working.add(name);
      void Promise.resolve().then(async () => {
        if (!regular(request, directory) || lstatSync(request).size > 262_144) throw new Error('Invalid command envelope');
        const args = JSON.parse(readFileSync(request, 'utf8'));
        if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error('Invalid command arguments');
        return route(id, role, args);
      }).catch(error => { fault(error); return bad(error); })
        .then(output => putFile(result, output)).catch(fault).finally(() => working.delete(name));
    }
  };
  watchers.push(watch(directory, drain));
  drain();
}

async function startWorker(task, directory) {
  const id = task.id;
  if (bindings.has(id)) return;
  if (used.codex + turns.codex.size >= limits.codex || Date.now() >= deadline) throw new Error('Codex pilot budget exhausted');
  // First dispatches have one native turn. The active dispatch's tools and
  // completion all run within that turn. Disable extra native starts per card.
  if (used.codex + app.core.listTasks({ runId }).length > limits.codex) throw new Error('Codex pilot allocation exhausted');
  const auth = join(directory, 'auth.json');
  symlinkSync(join(defaultCodexHome, 'auth.json'), auth);
  writeFileSync(join(directory, '.pilot-worker.json'), JSON.stringify({ deadline, turns: 1 }), { flag: 'wx' });
  const inbox = join(directory, '.rpc');
  openInbox(id, 'worker', inbox);
  const caller = await app.roles.start({ id, role: 'worker', runId }, { taskId: id });
  bindings.set(id, caller);
  log('role.ready', { role: 'worker', id, key: caller.key });
}

async function route(id, role, args) {
  const caller = bindings.get(id), actor = app.roles.who(caller);
  if (!actor) throw new Error('角色尚未绑定或已退出');
  const [group, action, ...rest] = args;
  if (group === 'mem') {
    if (role === 'worker') throw new Error('Worker 无记忆写入或审核权限');
    return good('memory', await memory.command(actor, action, rest));
  }
  if (group === 'gate') return gate(role, action, rest);
  if (group === 'decision') {
    const [question, fallback] = rest;
    if (role !== 'leader' || action !== 'request' || !question || !fallback) throw new Error('decision request 需要问题和既有授权内的默认答案');
    const dedupeKey = snapshot(question + '\n' + fallback);
    const item = app.oa.add({ owner: 'user', type: 'decision', subject: question, delayMs: 1000, dedupeKey });
    mail({ id: 'pilot-default:' + item.id, to: 'user', type: 'heartbeat', subject: question, body: fallback });
    return good(item.id, { state: item.status });
  }
  const cards = app.cards(caller);
  return runCli(args, { ...app.readPorts, mail: app.mail(caller), card: async (verb, input) => {
    let directory;
    try {
      if (verb === 'start') {
        if (role !== 'leader' || !/^[A-Z0-9][A-Z0-9-]{1,50}$/.test(input.id ?? '')) throw new Error('Leader 卡号须为大写字母、数字和连字符');
        directory = join(evidenceRoot, input.id);
        if (input.cwd !== target || input.base !== base || input['write-path']?.length !== 1 || input['write-path'][0] !== directory ||
          !regular(input.path, authoring) || basename(input.path) !== input.id + '.json' || readFileSync(input.path, 'utf8').trim() !== input.spec?.trim())
          throw new Error('卡面、固定基线、目标或制品目录与项目章程不符');
        ensureDirectory(directory);
        const spec = JSON.parse(input.spec);
        if (spec.artifacts.some(path => !under(path, directory) || path.split('/').at(-1).startsWith('.')))
          throw new Error('Worker 制品必须在独立卡目录内');
        if (!spec.prerequisites.includes('首检')) throw new Error('卡面需列明首检前置条件');
      }
      const result = await cards(verb, input);
      if (verb === 'start' && result.taskStatus === 'ready' && !bindings.has(result.id)) {
        await startWorker(app.core.getTask(result.id), directory);
        // roles.start also ticks after idle observation. The explicit tick
        // returns the first durable claim when startup and the composer race.
        await app.coordinator.tick(runId, result.id);
        const dispatched = await cards('show', input);
        log('card.start', { id: dispatched.id, actor: id, state: dispatched.state, dispatch: dispatched.dispatchId });
        return dispatched;
      }
      if (verb === 'report' && result.receipt) {
        mail({ id: 'pilot-receipt:' + result.dispatchId + ':' + snapshot(result.receipt).slice(0, 12),
          from: roleAddress(id), to: `run:${runId}`, subject: `Worker ${result.id} 回执`, type: 'status',
          body: `${result.receipt}\n通过卡面入口查询证据后验收或处理遗留项。`, senderDispatchId: result.dispatchId });
      }
      if (['start', 'check', 'report', 'accept'].includes(verb)) log('card.' + verb,
        { id: result.id, actor: id, state: result.state, checked: result.checked, dispatch: result.dispatchId });
      return result;
    } catch (error) { log('card.rejected', { verb, actor: id, id: input.id, error: safeError(error) }); throw error; }
  } }, undefined, { role });
}

async function gate(role, action, args) {
  const taskId = 'SOLARS-RESEARCH-PHASE';
  if (role === 'leader' && action === 'pack') {
    const tasks = app.core.listTasks({ runId }).filter(task => task.id !== taskId);
    if (!tasks.length || tasks.some(task => app.oa.cards.show(task.id)?.closeReason !== 'accepted')) throw new Error('所有研究卡验收后方可交门禁');
    if (!regular(report, workspace)) throw new Error('需要 RESEARCH.md');
    const files = [report, ...candidatesReady()];
    const pack = files.map(path => ({ path, sha256: snapshot(readFileSync(path)) }));
    const review = app.core.transaction(() => {
      if (!app.core.getTask(taskId)) app.core.createTask({ id: taskId, runId, spec: 'Auditor independently reviews research deliverables' });
      const current = app.core.listGates({ taskId, status: 'pending' })[0];
      if (current) return current;
      const review = app.core.createGate({ taskId, question: '验收 Solars 只读研究', options: ['pass', 'reject'] });
      const todo = app.oa.add({ owner: app.roles.who(bindings.get('auditor')).key, type: 'phase-complete',
        subject: '独立核验 Solars 研究制品', delayMs: 180_000, dedupeKey: review.id });
      const body = { gate: review.id, todo: todo.id, pack, tasks: tasks.map(({ id }) => id) };
      mail({ id: review.id, from: roleAddress('leader'), to: roleAddress('auditor'),
        type: 'decision_gate', subject: 'Solars 只读研究独立门禁', body: JSON.stringify(body) +
          `\n在 ${gateReport} 写判断与证据。随后用 ${cli(inboxes.get('auditor').directory)} gate pass|reject ${review.id}。待审项目记忆如有，可同轮审核。`,
        payload: JSON.stringify(body) });
      return review;
    });
    return good(review.id, { status: review.status });
  }
  if (role !== 'auditor' || !['pass', 'reject'].includes(action)) throw new Error('只有 Auditor 可以裁决阶段门禁');
  const [gateId] = args, review = app.core.getGate(gateId);
  if (review?.task_id !== taskId || !regular(gateReport, workspace)) throw new Error('需要本阶段门禁 ID 和 AUDIT.md');
  const { pack, todo } = JSON.parse(app.core.getMessageById(gateId).payload);
  if (pack.some(({ path, sha256 }) => snapshot(readFileSync(path)) !== sha256)) throw new Error('交审制品已发生变化');
  app.core.transaction(() => {
    app.core.resolveGate(gateId, `${action} ${gateReport} sha256=${snapshot(readFileSync(gateReport))}`);
    app.oa.done(todo, action);
    if (action === 'pass') app.core.updateTaskStatus(taskId, 'completed', gateReport);
    mail({ id: 'pilot-gate-result:' + gateId, to: `run:${runId}`, from: roleAddress('auditor'),
      type: 'status', subject: 'Auditor 门禁结果', body: `${action} ${gateReport}`,
      ...(action === 'reject' ? { payload: JSON.stringify({ event: 'reject' }) } : {}) });
  });
  log('gate.' + action, { gateId });
  if (action === 'pass') setTimeout(() => stop('Auditor gate passed'), 30_000).unref();
  return good(gateId, { status: action });
}

const node = process.execPath;
function tab(role, command) {
  try { openTab(role, command); }
  catch (error) { log('herdr.error', { role, error: safeError(error) }); }
}
function openTab(role, command) {
  const output = execFileSync('/Users/sun/.local/bin/hc', ['run', '--bg', '--json', '--no-parent',
    '--cwd', workspace, '--name', 'solars-research-' + role.toLowerCase(), '--label', `where=${project} / ${role}`, '--', ...command],
    { encoding: 'utf8', timeout: 7000 }).trim();
  const row = JSON.parse(output);
  const address = row.addr ?? row.address ?? row.id ?? row.terminal?.addr ?? row.terminal?.id;
  if (!address) throw new Error('hc did not return a tab address');
  tabs.push({ role, address });
  log('herdr.tab', { role, address });
}
async function openSenior(role, input = '') {
  const dir = join(root, 'rpc-' + role);
  openInbox(role, role, dir);
  const binding = { id: role, role, runId };
  const injection = await memory.startup(binding);
  const tools = `本试点终端桥接命令是 ${cli(dir)}，用法包括 ${toolsByRole[role]}。可多次调用工具并留在同一模型回合。仅用 worktree 外侧的制品目录，不操作 Solars 文件、会话、进程或凭据。Solars 只读目标 ${target}，固定基线 ${base}；项目 ${workspace}。`;
  const opening = app.roles.start(binding, { cwd: workspace });
  const caller = await senior.bootstrap(role, opening, book);
  bindings.set(role, caller);
  log('role.ready', { role, key: caller.key });
  if (input) mail({ id: 'pilot-user-goal', to: `run:${runId}`, from: 'user', type: 'status', subject: '用户研究目标',
    body: tools + '\n' + (injection ? injection + '\n' : '') + input });
  if (mode === 'start') tab(role === 'leader' ? 'Leader' : 'Auditor', [node,
    join(pilot, '../../packages/pty-holder-mirror/src/loom-pty-mirror.mjs'), 'attach', senior.sessions.get(role), '--observe', '--runtime-dir', runtimeDir]);
  return caller;
}
const leaderInput = `【用户目标】${goal}

拆 2–3 张互补的真实研究卡，Worker 实做、你验收，不自己代写 Worker 取证。每张用大写卡号，先在 ${authoring}/<ID>.json 保存 JSON 卡面，然后对该 JSON 原样调用
${cli(join(root, 'rpc-leader'))} card start <ID> --json --path ${authoring}/<ID>.json --cwd ${target} --base ${base} --write-path ${evidenceRoot}/<ID> --spec "\$(cat ${authoring}/<ID>.json)"。
Worker 只读目录和卡制品路径写进卡面。卡面字段 goal, permissions, commit, tests, red, green, acceptance, prerequisites 为非空字符串，lineBudget 为非负整数，artifacts 是独立卡目录下的绝对文件路径数组。prerequisites 明写用 ${join(pilot, 'loom.mjs')} ${evidenceRoot}/<ID>/.rpc card check --json 首检，三行回执用同入口 card report <ID> --dispatch <从首检返回的派发ID> --receipt "三行回执"，使用 --json。Worker 的 cwd 是独立卡制品目录，目标用绝对路径。避免浏览任何凭据、联网、执行项目测试、旧 Loom、hc 或已有运行态。必要的日志和卡用静态文件引用。状态由邮件驱动，发卡后结束本轮等回执，不轮询。
每张 DONE 先查看文件，再 card accept <ID> --json。全齐后写 ${report} 与 ${candidates}/ 下 3–8 份独立 Markdown 候选任务，门禁 ${cli(join(root, 'rpc-leader'))} gate pack。需要项目授权人选择时使用 decision request '问题' '章程内默认答案'。不要使用原生提问。研究范围保持只读，候选不施工。`;

let heartbeat;
try {
  log('app.start', { pid: process.pid, base, runtimeDir, runId, deadline, mode, permissionMode, used });
  await refresh();
  if (mode === 'start') tab('Status', [node, join(pilot, 'pilot.mjs'), 'status', '--live']);
  await openSenior('auditor');
  if (mode === 'boot-check') stop('native agy boot confirmed');
  else {
    await openSenior('leader', leaderInput);
    await refresh();
    heartbeat = setInterval(() => void refresh().catch(fault), 1500);
  }
  await finished.promise;
} catch (error) {
  fault(error);
  stop('startup or host failure');
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  clearTimeout(wall);
  for (const watcher of watchers) watcher.close();
  try {
    await refresh();
    const agyUsage = await senior.usage().catch(error => { fault(error); return []; });
    putFile(join(root, 'final.json'), { ...capture, base, originalStatus, ...verifyTarget(), permissionMode, used, agyUsage,
      memory: await memory.close(), started, ended: Date.now() });
  } catch (error) { fault(error); process.exitCode = 1; }
  await app.close();
  history.close();
  senior.client.disconnect();
  await holder.shutdown();
  for (const { directory, role } of inboxes.values()) if (role === 'worker') {
    const artifact = resolve(directory, '..');
    rmSync(join(artifact, 'auth.json'), { force: true });
  }
  rmSync(scratch, { recursive: true, force: true });
}

process.exit(process.exitCode ?? 0);
