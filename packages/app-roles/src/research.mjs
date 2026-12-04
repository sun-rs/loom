import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { appP1Candidate, createLoomApp } from './orchestrator.ts';
import { ensureDirectory, regular, researchRpc } from './research-rpc.mjs';
import { runCli } from '@loom/app-cli/cli';
import { isTuiSession, openHist } from '@loom/cube';
import { dispatchSessionAddress } from '@loom/orch';
import { serve } from '../../pty-holder/dist/service.js';
import { seniorLauncher, seniorSandbox } from './research-senior.mjs';
import { createResearchMemory } from './research-memory.mjs';
import { AppServerHost, CODEX_MODEL, codexTuiArgs } from '../../codex-hosted/src/index.ts';
import { codexRoleConfig } from './worker-sandbox.ts';

export async function startResearch({ mode = 'start', live, defaultProjectConfig, createMemoryProvider, usageProviders, proxy, launchCommand, shortStudy,
  codex, codexModel, goal, limits, project, target, workspace, settings, agyModel,
  agyExecutable, gateTaskId, expectedGitDirectory, showTabs = true }, terminal = { serve }) {
  const root = join(workspace, '.pilot');
  const statusPath = join(root, 'status.txt');
  if (mode === 'status') {
    const refresh = live;
    do {
      if (refresh) process.stdout.write('\x1b[H\x1b[2J');
      const status = existsSync(statusPath) ? readFileSync(statusPath, 'utf8') : '研究启动中\n';
      process.stdout.write(process.stdout.isTTY ? status : stripVTControlCharacters(status));
      if (refresh) await delay(2000);
    } while (refresh);
    return;
  }
  if (!['start', 'boot-check'].includes(mode)) throw new Error('Usage: pilot.mjs start|boot-check|status [--live]');

  process.umask(0o077);
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  if (realpathSync(workspace) !== workspace || realpathSync(target) !== target) throw new Error('Pilot paths must be canonical');
  const projectConfig = JSON.parse(readFileSync(process.env.PILOT_PROJECT_CONFIG ?? defaultProjectConfig, 'utf8'));
  const seniorRoles = ['leader', 'auditor'];
  const hostedRoles = seniorRoles.filter(role => projectConfig[role]?.runtime === 'codex-hosted');
  const codexRoles = seniorRoles.filter(role => hostedRoles.includes(role) || projectConfig[role]?.runtime === 'codex-headless');
  if (codexRoles.some(role => (projectConfig[role].model ?? CODEX_MODEL) !== CODEX_MODEL)) throw new Error('Unsupported senior role model');
  const disabledMcpServers = projectConfig.disabledMcpServers ?? [];
  if (!Array.isArray(disabledMcpServers) || disabledMcpServers.some(name => typeof name !== 'string' || !/^[\w-]+$/.test(name)))
    throw new Error('Invalid disabled MCP server list');
  const permissionMode = Object.fromEntries(seniorRoles.filter(role => !codexRoles.includes(role)).map(role =>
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
  const scratch = realpathSync(mkdtempSync('/tmp/loom-research-'));
  const runtimeDir = join(scratch, 'h'), workerRuntime = join(scratch, 'workers');
  mkdirSync(runtimeDir, { mode: 0o700 });
  mkdirSync(workerRuntime, { mode: 0o700 });
  const logPath = join(root, 'events.jsonl');
  const charter = join(root, 'charter.md');
  const snapshot = value => createHash('sha256').update(value).digest('hex');
  const git = (...args) => execFileSync('/usr/bin/git', ['--no-optional-locks', '-C', target, ...args],
    { env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8', timeout: 5000 }).trimEnd();
  if (expectedGitDirectory && git('rev-parse', '--path-format=absolute', '--git-common-dir') !== expectedGitDirectory)
    throw new Error('Unexpected target Git metadata');
  const base = git('rev-parse', 'HEAD');
  const originalStatus = git('status', '--porcelain=v1', '--untracked-files=all');
  if (originalStatus) throw new Error('Research target is not clean at launch');
  const effort = role => projectConfig[role]?.effort ?? (role === 'leader' ? 'high' : 'medium');
  const description = role => codexRoles.includes(role) ? `${hostedRoles.includes(role) ? '托管' : '无头'} Codex Sol ${effort(role)}` : '受管 agy';
  const charterBody = `# ${project}\n\n${goal}\n\n- 固定目标 ${target} @ ${base}\n- 目标仓及现有会话只读，所有制品写到 ${workspace}\n- Leader 用${description('leader')}，Auditor 用${description('auditor')}，Worker 用受管 Codex Sol medium\n- WIP 常态 3，硬上限 5；无人工作为 Super\n`;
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
  const signals = new Map(['SIGTERM', 'SIGINT'].map(signal => [signal, () => stop(signal)]));
  for (const [signal, handler] of signals) process.on(signal, handler);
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
  let holder;
  const senior = Object.keys(permissionMode).length ? seniorLauncher(scratch, runtimeDir, log, lifetime.signal,
    { settings, agyModel, workspace, agyExecutable }) : undefined;
  const hosts = Object.fromEntries(hostedRoles.map(role => {
    const state = join(runtimeDir, role);
    ensureDirectory(state);
    const policy = seniorSandbox(runtimeDir, workspace, role, join(root, 'rpc-' + role));
    const native = codexRoleConfig(state, policy.writePaths, policy.files, [...policy.denyRead, join(scratch, 'c')], disabledMcpServers, 'local');
    return [role, new AppServerHost({ scope: `${project}-${role}`, cwd: workspace, command: codex, stateDir: join(scratch, 'c'),
      codexHome: join(homedir(), '.codex'), effort: effort(role), disableWebSearch: true, startupMs: limits.hostStartupMs,
      env: { CODEX_SQLITE_HOME: undefined, TMPDIR: state, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined,
        OPENAI_BASE_URL: undefined, CODEX_ACCOUNT: undefined, NODE_OPTIONS: undefined },
      permissionProfile: { id: native.profile, args: native.args } })];
  }));
  const bindings = new Map(), inboxes = new Map(), seniorDirectories = new Map(), tabs = [], watchers = new Map();
  const version = execFileSync(codex, ['--version'], { encoding: 'utf8', timeout: 3000 }).trim().match(/\d+\.\d+\.\d+/)?.[0];
  const sender = { runtime: 'pilot', nativeId: project };
  const db = join(root, 'orch.sqlite');
  const app = createLoomApp({
    project, history, codexHost: hosts.leader, codexAuditorHost: hosts.auditor, currentCharterSha256: () => snapshot(readFileSync(charter)),
    approval: { candidate: appP1Candidate, project, charterSha256: snapshot(charterBody),
      runtimes: { ...Object.fromEntries(Object.entries(permissionMode).map(([role, value]) =>
        [role, { runtime: 'agy', mode: 'tui', permissionMode: value }])),
        ...Object.fromEntries(codexRoles.map(role => [role, { runtime: 'codex', mode: 'headless' }])) },
      readOnlyResearch: { runtimeDir: workerRuntime, executable: { command: fileURLToPath(proxy), version },
        codex: { model: codexModel, effort: 'medium', artifactCwd: true, backend: codex, disabledMcpServers } } },
    tui: { runtimeDir, ...senior && { agySandbox: slot => senior.sandbox(slot.role, seniorDirectories.get(slot.id)),
      agy: slot => senior.options(slot.role, join(runtimeDir, slot.role, '.gemini', 'antigravity-cli')) } },
    decisions: projectConfig.decisions, usageProviders: { ...usageProviders,
      ...Object.fromEntries(codexRoles.map(role => [role, usageProviders?.worker])) }, businessAuditor: 'auditor',
    prepareResearchWorker({ id }, state) {
      writeFileSync(join(state, '.pilot-worker.json'), JSON.stringify({ deadline, turns: limits.codex - used.codex }), { flag: 'wx' });
      openInbox(id, 'worker', workerInbox(id));
    },
    notifySuper: intent => { log('oa.incident.super', { id: intent.id, kind: intent.kind }); },
    delivery: { db, scheduling: { maxConcurrent: 3 }, onError: fault, transportTimeoutMs: 45_000 },
    oa: { directory: root, sender, cards: {}, resultMs: 40_000, onEvent: event => log('oa.reminder', event), onError: fault,
      incidents: { finalNotifier: intent => { log('oa.incident.user', { id: intent.id, kind: intent.kind }); } } },
    beforePrompt: (slot, input) => book(slot.role === 'worker' || codexRoles.includes(slot.role) ? 'codex' : 'agy', slot.id, input),
  });
  const runId = app.core.createRun({ objective: goal }).id;
  const reviewRun = app.core.createRun({ objective: '只读研究门禁' }).id;
  let eventCursor = 0;
  const memory = createMemoryProvider ? createResearchMemory({ storageDir: join(workspace, '.pilot-memory'), project, workspace, app, history, log, limits,
    provider: createMemoryProvider(log) }) : { tick() {}, startup: () => '', close: () => null, command() { throw new Error('项目未启用记忆'); } };
  const commandPath = fileURLToPath(new URL('../../app-cli/src/research-command.mjs', import.meta.url));
  const cli = directory => `${commandPath} ${directory}`;
  const report = join(workspace, 'RESEARCH.md'), candidates = join(workspace, 'candidates');
  const gateReport = join(workspace, 'AUDIT.md');
  const roleAddress = role => dispatchSessionAddress(app.roles.who(bindings.get(role)).key);
  const mail = ({ id, to, from = dispatchSessionAddress(sender), ...rest }) =>
    app.core.insertMessage({ runId, id, to, from, ...rest });
  function summarize() {
    const { stdout, stderr = '' } = lastStatus;
    const info = app.status();
    const usage = app.usage();
    const pyramid = [['厂商', '角色', '回合', '响应', '响应/轮', '净输入', '输出', '等价 USD', '含缓存诊断'], ...usage.byVendor.map(row =>
      [row.vendor, row.role, row.turns, row.requests, row.responsesPerTurn?.toFixed(2), row.uncachedInput, row.output, row.equivalentUsd?.toFixed(6), row.rawTokens])];
    const view = `${project}  ${new Date().toISOString()}\n${stdout}${stderr}` +
      pyramid.map(row => row.map(value => value ?? '未知').join('\t')).join('\n') + '\n';
    writeFileSync(statusPath + '.tmp', view);
    renameSync(statusPath + '.tmp', statusPath);
    return { info, usage };
  }
  let lastStatus = { stdout: '' };
  let capture;
  function verifyTarget() {
    const finalStatus = git('status', '--porcelain=v1', '--untracked-files=all');
    const finalBase = git('rev-parse', 'HEAD');
    log('target.git-check', { clean: finalStatus === '', baseUnchanged: finalBase === base });
    if (finalStatus || finalBase !== base) {
      process.exitCode = 1;
      stop('Research target Git state changed');
    }
    return { finalStatus, finalBase };
  }
  async function refresh() {
    for (const { drain } of watchers.values()) drain();
    lastStatus = await runCli(['status', '--project', project], app.readPorts, { stderr: { isTTY: true } });
    const { info, usage } = summarize();
    const before = eventCursor;
    let settled = false;
    for (let rows; (rows = app.core.events.read(eventCursor)).length; eventCursor = rows.at(-1).sequence) {
      for (const row of rows) {
        log('orch.' + row.type, { sequence: row.sequence, id: row.objectId,
          status: row.status, reason: row.reason, task: row.taskId, dispatch: row.dispatchId, from: row.from, to: row.to });
        settled ||= row.type === 'turn.completed' || row.type === 'dispatch.settled';
      }
    }
    if (settled) verifyTarget();
    if (eventCursor !== before && !stopping) void memory.tick();
    const tasks = [runId, reviewRun].flatMap(id => app.core.listTasks({ runId: id })).map(task => ({ id: task.id, status: task.status,
      result: task.result, dispatch: app.core.getDispatchContext(task.id), card: app.oa.cards.show(task.id) }));
    capture = { info, usage, tasks, reminders: app.oa.history({ limit: 100 }), incidents: app.oa.incidents.list(),
      decisions: app.oa.list({ owner: 'user', all: true }), tabs, turns: { codex: turns.codex.size, agy: turns.agy.size } };
  }

  const authoring = join(workspace, 'cards');
  const auditAuthoring = join(workspace, 'audit-cards');
  const evidenceRoot = join(workspace, 'evidence');
  for (const directory of [authoring, auditAuthoring, evidenceRoot, candidates]) ensureDirectory(directory);
  const putFile = (path, data) => {
    const temporary = path + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    try { renameSync(temporary, path); }
    finally { rmSync(temporary, { force: true }); }
  };
  function openInbox(id, role, directory) {
    ensureDirectory(directory);
    watchers.get(id)?.watcher.close();
    inboxes.set(id, { role, directory });
    const working = new Set();
    const drain = () => {
      if (stopping || !existsSync(directory)) return;
      for (const name of readdirSync(directory)) {
        if (!/^[a-f0-9-]{36}\.request$/.test(name) || working.has(name)) continue;
        const request = join(directory, name), result = request.slice(0, -8) + '.result';
        if (existsSync(result)) continue;
        working.add(name);
        void Promise.resolve().then(async () => {
          if (inboxes.get(id)?.directory !== directory) throw new Error('Research RPC session has rotated');
          if (!regular(request, directory) || lstatSync(request).size > 262_144) throw new Error('Invalid command envelope');
          const args = JSON.parse(readFileSync(request, 'utf8'));
          if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error('Invalid command arguments');
          return rpc.execute(id, role, args);
        }).catch(error => { fault(error); return { stdout: '', stderr: safeError(error) + '\n', exitCode: 1 }; })
          .then(output => putFile(result, output)).catch(fault).finally(() => working.delete(name));
      }
    };
    watchers.set(id, { watcher: watch(directory, drain), drain });
    drain();
  }

  const workerInbox = id => join(workerRuntime, id, '.rpc');
  async function startWorker(task) {
    const { id, run_id: runId } = task;
    if (bindings.has(id)) return;
    if (used.codex + turns.codex.size >= limits.codex || Date.now() >= deadline) throw new Error('Codex pilot budget exhausted');
    const caller = await app.roles.start({ id, role: 'worker', runId }, { taskId: id });
    bindings.set(id, caller);
    log('role.ready', { role: 'worker', id, key: caller.key });
  }

  let passTimer, rotating;
  const rpc = researchRpc({ app, runId, reviewRun, project, workspace, target, base, authoring, auditAuthoring, evidenceRoot, report, candidates, gateReport,
    gateTaskId, bindings, inboxes, cli, log, safeError, snapshot, mail, roleAddress, startWorker, memory,
    workerCommands: id => `可用入口 ${cli(workerInbox(id))} · ${rpc.commands('worker').join('，')}`,
    shortStudy,
    onPass: () => finishGate('passed'), onReject: () => finishGate('rejected'),
    rotateLeader() {
      if (rotating) throw new Error('Leader 正在换会话');
      const { key } = bindings.get('leader');
      const current = app.sessions.resolveTarget(key, { openId: key.openId });
      if (current.kind !== 'live') throw new Error('Leader 会话不可用');
      const session = current.target.session;
      const address = dispatchSessionAddress(key);
      rotating = (async () => {
        while ((isTuiSession(session) ? session.nativeStatus().state : session.status().value.kind) !== 'idle' || app.core.getStructuredMailSends('run:' + runId)
          .some(send => send.session_id === address && send.binding)) await delay(50, undefined, { signal: lifetime.signal });
        if (stopping) return;
        await memory.tick();
        await openSenior('leader', '', true);
      })().catch(error => { if (!stopping) fault(error); }).finally(() => { rotating = undefined; });
      return { status: 'scheduled' };
    },
    recall: role => startupMemory.get(role) ?? '' });
  const startupMemory = new Map();
  function finishGate(verdict) {
    passTimer ??= setTimeout(() => stop('Auditor gate ' + verdict), limits.passGraceMs ?? 30_000).unref();
  }

  const node = process.execPath;
  function tab(role, command) {
    try { openTab(role, command); }
    catch (error) { log('herdr.error', { role, error: safeError(error) }); }
  }
  function openTab(role, command) {
    const output = execFileSync('/Users/sun/.local/bin/hc', ['run', '--bg', '--json', '--no-parent',
      '--cwd', workspace, '--name', project + '-' + role.toLowerCase(), '--label', `where=${project} / ${role}`, '--', ...command],
      { encoding: 'utf8', timeout: 7000 }).trim();
    const row = JSON.parse(output);
    const address = row.addr ?? row.address ?? row.id ?? row.terminal?.addr ?? row.terminal?.id;
    if (!address) throw new Error('hc did not return a tab address');
    tabs.push({ role, address });
    log('herdr.tab', { role, address });
  }
  async function openSenior(role, input = '', rotated = false) {
    const hosted = hosts[role];
    const direct = !hosted && codexRoles.includes(role);
    const dir = join(root, 'rpc-' + role + (rotated && !hosted ? '-' + randomUUID() : ''));
    ensureDirectory(dir);
    seniorDirectories.set(role, dir);
    const binding = { id: role, role, runId: role === 'auditor' ? reviewRun : runId };
    const injection = await memory.startup(binding);
    startupMemory.set(role, injection);
    const tools = `本试点终端桥接命令是 ${cli(dir)}，用法包括 ${rpc.commands(role).join('，')}。可多次调用工具并留在同一模型回合。仅用 worktree 外侧的制品目录，不操作目标仓文件、会话、进程或凭据。只读目标 ${target}，固定基线 ${base}；项目 ${workspace}。`;
    const opening = app.roles.start(binding, direct ? () => {
      const state = mkdtempSync(join(runtimeDir, `${role}-`));
      const policy = seniorSandbox(runtimeDir, workspace, role, dir);
      const native = codexRoleConfig(state, [state, ...policy.writePaths.slice(1)], policy.files, policy.denyRead, disabledMcpServers);
      writeFileSync(join(state, '.pilot-worker.json'), JSON.stringify({ deadline, turns: limits.codex - used.codex }), { flag: 'wx' });
      return app.cube.require('codex').session({ kind: 'available', via: 'executable', version, command: fileURLToPath(proxy) },
        { cwd: workspace, model: codexModel, effort: effort(role), nativePermissions: 'inherit', launchArgs: native.args,
          env: { TMPDIR: state, LOOM_WORKER_RUNTIME: state, LOOM_CODEX_PROFILE: native.profile, LOOM_CODEX_BACKEND: codex,
            LOOM_CODEX_EFFORT: effort(role) } });
    } : { cwd: workspace });
    const caller = await (hosted || direct ? opening : senior.bootstrap(role, opening, book));
    bindings.set(role, caller);
    if (!hosted || !rotated) openInbox(role, role, dir);
    if (role === 'auditor') app.core.bindRun({ runId: reviewRun, coordinatorOrcaSessionId: roleAddress(role) });
    log('role.ready', { role, key: caller.key });
    if (input) mail({ id: 'pilot-user-goal', to: `run:${runId}`, from: 'user', type: 'status', subject: '用户研究目标',
      body: tools + '\n' + (injection ? injection + '\n' : '') + input });
    if (rotated) mail({ id: 'pilot-leader-recall:' + caller.key.nativeId, to: `run:${runId}`, type: 'status', subject: 'Leader 换会话',
      body: [tools, injection, shortStudy && leaderInput.replaceAll(cli(join(root, 'rpc-leader')), () => cli(dir)),
        shortStudy ? '本阶段换会话已完成。查看已验收取证卡，接手综合卡和交审，无需再次换会话。' : '查阅当前项目状态，再接续工作。'].filter(Boolean).join('\n') });
    if (mode === 'start' && showTabs && !direct) {
      const label = role === 'leader' ? 'Leader' : 'Auditor';
      if (!hosted) tab(label, [node, fileURLToPath(new URL('../../pty-holder-mirror/src/loom-pty-mirror.mjs', import.meta.url)),
        'attach', senior.sessions.get(role), '--observe', '--runtime-dir', runtimeDir]);
      else {
        const home = join(scratch, 'view-' + role), path = join(home, 'thread.json');
        ensureDirectory(home);
        const args = codexTuiArgs(await hosted.ensure(), caller.key.nativeId);
        args.splice(-1, 0, '-c', `model_reasoning_effort=${JSON.stringify(effort(role))}`, '--disable', 'hooks', '--disable', 'plugins');
        putFile(path, args);
        if (!rotated) tab(label, [node, fileURLToPath(new URL('./research-tui.mjs', import.meta.url)), home, codex]);
      }
    }
    return caller;
  }
  const leaderInput = `【用户目标】${goal}

  ${shortStudy ? '只派一张取证卡和一张综合卡。取证卡验收后执行 role rotate self，继任 Leader 再派综合卡。' : '拆 2–3 张互补的真实研究卡，Worker 实做、你验收，不自己代写 Worker 取证。'}每张用大写卡号，先在 ${authoring}/<ID>.json 保存 JSON 卡面，然后对该 JSON 原样调用
  ${cli(join(root, 'rpc-leader'))} card start <ID> --json --path ${authoring}/<ID>.json --cwd ${target} --base ${base} --write-path ${evidenceRoot}/<ID> --spec "\$(cat ${authoring}/<ID>.json)"。
  Worker 只读目录和卡制品路径写进卡面。卡面字段 goal, permissions, commit, tests, red, green, acceptance, prerequisites 为非空字符串，lineBudget 为非负整数，artifacts 是独立卡目录下的绝对文件路径数组。prerequisites 明写用 ${commandPath} ${workerInbox('<ID>')} card check --json 首检，三行回执用同入口 card report <ID> --dispatch <从首检返回的派发ID> --receipt "三行回执"，使用 --json。Worker 的 cwd 是独立卡制品目录，目标用绝对路径。避免浏览任何凭据、联网、执行项目测试、旧 Loom、hc 或已有运行态。必要的日志和卡用静态文件引用。状态由邮件驱动，发卡后结束本轮等回执，不轮询。
  只核对三行回执和卡面指定的证据行，再 card accept <ID> --json。${shortStudy ? `综合 Worker 写简短结论，你只验收与原样发布至 ${report}。` : `把研究报告与 3–8 份独立候选任务交给综合 Worker 卡，验收后将声明的制品发布至 ${report} 与 ${candidates}/。`}报告内证据链接从报告所在目录解析，引用 evidence/<ID>/…；候选中的相同链接使用 ../evidence/<ID>/…。门禁 ${cli(join(root, 'rpc-leader'))} gate pack。需要项目授权人选择时使用 decision request '问题' ['章程内默认答案']。不要使用原生提问。研究范围保持只读，候选不施工。`;

  let heartbeat;
  try {
    holder = await terminal.serve(runtimeDir);
    log('app.start', { pid: process.pid, base, runtimeDir, runId, deadline, mode, permissionMode, used });
    await refresh();
    if (mode === 'start' && showTabs) tab('Status', [node, fileURLToPath(launchCommand), 'status', '--live']);
    if (hosts.leader && hosts.auditor && mode === 'start') await Promise.all(Object.values(hosts).map(host => host.ensure()));
    await openSenior('auditor');
    if (mode === 'boot-check') stop('native Auditor boot confirmed');
    else {
      await openSenior('leader', leaderInput);
      await refresh();
      heartbeat = setInterval(() => void refresh().catch(fault), limits.refreshMs ?? 1500);
    }
    await finished.promise;
  } catch (error) {
    fault(error);
    stop('startup or host failure');
    process.exitCode = 1;
  } finally {
    clearInterval(heartbeat);
    clearTimeout(wall);
    clearTimeout(passTimer);
    for (const [signal, handler] of signals) process.off(signal, handler);
    await rotating;
    for (const { watcher } of watchers.values()) watcher.close();
    try {
      await refresh();
        putFile(join(root, 'final.json'), { ...capture, base, originalStatus, ...verifyTarget(), permissionMode, used,
        memory: await memory.close(), started, ended: Date.now() });
    } catch (error) { fault(error); process.exitCode = 1; }
    await app.close();
    await Promise.all(Object.values(hosts).map(host => host.recycle()));
    history.close();
    senior?.client.disconnect();
    await holder?.shutdown();
    rmSync(scratch, { recursive: true, force: true });
  }

}
