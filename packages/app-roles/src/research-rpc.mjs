import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { runCli } from '@loom/app-cli/cli';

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


function artifacts(directory, paths, requireAll = false) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name), stat = lstatSync(path);
    if (stat.isDirectory() && paths.some(file => under(file, path))) artifacts(path, paths);
    else if (!stat.isFile() || stat.nlink !== 1 || !paths.includes(path))
      throw new Error('卡目录包含未声明或非普通制品：' + path);
  }
  if (requireAll && !paths.every(path => regular(path, directory))) throw new Error('DONE 缺少卡面声明制品');
}

const good = (id, data) => ({ stdout: JSON.stringify({ id, ...data }, null, 2) + '\n', stderr: '', exitCode: 0 });

export { regular, ensureDirectory };

export function researchRpc({ app, runId, reviewRun, workspace, target, base, authoring, auditAuthoring, evidenceRoot, report, candidates, gateReport,
  gateTaskId, bindings, inboxes, cli, log, safeError, snapshot, mail, roleAddress, startWorker, memory,
  shortStudy, onPass = () => {}, onReject = () => {}, recall = () => '', workerCommands = () => '', rotateLeader }) {
  const candidatesReady = () => {
    const files = readdirSync(candidates).filter(name => name.endsWith('.md')).map(name => join(candidates, name));
    if (files.length < 3 || files.length > 8 || !files.every(path => regular(path, candidates))) throw new Error('门禁需要 3–8 个独立候选任务 Markdown 文件');
    return files;
  };
  async function card(actor, caller, args) {
    const { id, role } = actor;
    const cardRun = actor.runId;
    const cards = app.cards(caller);
    return runCli(args, { ...app.readPorts, card: async (verb, input) => {
      let directory;
      try {
        if (verb === 'start') {
          if (!/^[A-Z0-9][A-Z0-9-]{1,50}$/.test(input.id ?? '')) throw new Error('卡号须为大写字母、数字和连字符');
          const review = role === 'auditor' && app.core.listGates({ taskId: gateTaskId, status: 'pending' })[0];
          if (role === 'auditor' && (cardRun !== reviewRun || !review))
            throw new Error('审计卡需要当前待裁决的门禁');
          directory = join(evidenceRoot, input.id);
          if (input.cwd !== target || input.base !== base || input['write-path']?.length !== 1 || input['write-path'][0] !== directory ||
            !regular(input.path, role === 'auditor' ? auditAuthoring : authoring) ||
            basename(input.path) !== input.id + '.json' || readFileSync(input.path, 'utf8').trim() !== input.spec?.trim())
            throw new Error('卡面、固定基线、目标或制品目录与项目章程不符');
          ensureDirectory(directory);
          const spec = JSON.parse(input.spec);
          if (spec.artifacts.some(path => !under(path, directory) || path.split('/').at(-1).startsWith('.')))
            throw new Error('Worker 制品必须在独立卡目录内');
          if (!spec.prerequisites.includes('首检')) throw new Error('卡面需列明首检前置条件');
          artifacts(directory, spec.artifacts);
          for (const file of spec.artifacts) ensureDirectory(resolve(file, '..'));
          const commands = workerCommands(input.id);
          if (review) spec.auditGateId = review.id;
          if (commands) spec.prerequisites += '\n' + commands;
          if (review || commands) input.spec = JSON.stringify(spec);
        }
        if (verb === 'report' && input.receipt?.startsWith('DONE ')) {
          const { id: taskId } = await cards('show', input);
          const spec = app.core.getTask(taskId).spec;
          artifacts(join(evidenceRoot, taskId), JSON.parse(spec.slice(spec.indexOf('\n') + 1)).artifacts, true);
        }
        const result = await cards(verb, input);
        if (verb === 'start' && result.taskStatus === 'ready' && !bindings.has(result.id)) {
          await startWorker(app.core.getTask(result.id), directory);
          // roles.start also ticks after idle observation. The explicit tick
          // returns the first durable claim when startup and the composer race.
          await app.coordinator.tick(cardRun, result.id);
          const dispatched = await cards('show', input);
          log('card.start', { id: dispatched.id, actor: id, state: dispatched.state, dispatch: dispatched.dispatchId });
          return dispatched;
        }
        if (verb === 'report' && result.receipt) {
          mail({ id: 'pilot-receipt:' + result.dispatchId + ':' + snapshot(result.receipt).slice(0, 12), runId: cardRun,
            from: roleAddress(id), to: `run:${cardRun}`, subject: `Worker ${result.id} 回执`, type: 'status',
            body: `${result.receipt}\n通过卡面入口查询证据后验收或处理遗留项。`, senderDispatchId: result.dispatchId });
        }
        if (['start', 'check', 'report', 'accept'].includes(verb)) log('card.' + verb,
          { id: result.id, actor: id, state: result.state, checked: result.checked, dispatch: result.dispatchId });
        return result;
      } catch (error) { log('card.rejected', { verb, actor: id, id: input.id, error: safeError(error) }); throw error; }
    } }, undefined, { role });
  }

  async function gate(action, args) {
    const taskId = gateTaskId;
    if (action === 'pack') {
      if (args.length) throw new Error('gate pack 不带参数');
      const tasks = app.core.listTasks({ runId }).filter(task => task.id !== taskId);
      if (!tasks.length || tasks.some(task => app.oa.cards.show(task.id)?.closeReason !== 'accepted')) throw new Error('所有研究卡验收后方可交门禁');
      if (!regular(report, workspace)) throw new Error('需要 RESEARCH.md');
      const files = shortStudy ? [report] : [report, ...candidatesReady()];
      const pack = files.map(path => ({ path, sha256: snapshot(readFileSync(path)) }));
      const review = app.core.transaction(() => {
        if (!app.core.getTask(taskId)) app.core.createTask({ id: taskId, runId, spec: 'Auditor independently reviews research deliverables' });
        const current = app.core.listGates({ taskId, status: 'pending' })[0];
        if (current) return current;
        const review = app.core.createGate({ taskId, question: '验收只读研究', options: ['pass', 'reject'] });
        const auditor = app.roles.who(bindings.get('auditor'));
        if (!auditor) throw new Error('Auditor 尚未就绪');
        const todo = app.oa.add({ owner: auditor.key, type: 'phase-complete',
          subject: '独立核验研究制品', delayMs: 180_000, dedupeKey: review.id });
        const body = { gate: review.id, todo: todo.id, pack, tasks: tasks.map(({ id }) => id),
          receipts: tasks.map(({ id, result }) => ({ id, result })) };
        mail({ id: review.id, runId: reviewRun, from: roleAddress('leader'), to: 'run:' + reviewRun,
          type: 'decision_gate', subject: '只读研究独立门禁', body: [recall('auditor'), JSON.stringify(body)].filter(Boolean).join('\n') +
            `\n业务卡回执已随包附上。Auditor 的 card 命令只访问独立审计 Run。独立取证由审计 Worker 完成。先把 JSON 卡面写到 ${auditAuthoring}/<ID>.json，再调用 card start <ID> --json --path <卡面路径> --cwd ${target} --base ${base} --write-path ${evidenceRoot}/<ID> --spec <卡面原文>。` +
            '\n卡面字段 goal、permissions、commit、tests、red、green、acceptance、prerequisites 为非空字符串，prerequisites 写明首检。lineBudget 为非负整数，artifacts 列出卡目录内的绝对制品路径。等待并验收 Worker 三行回执。' +
            `\n在 ${gateReport} 写判断与证据。用 ${cli(inboxes.get('auditor').directory)} gate pass|reject ${review.id}。可用命令 ${commands('auditor').join('，')}。`,
          payload: JSON.stringify(body) });
        return review;
      });
      return good(review.id, { status: review.status });
    }
    const [gateId] = args, review = app.core.getGate(gateId);
    if (args.length !== 1 || review?.task_id !== taskId || !regular(gateReport, workspace)) throw new Error('需要本阶段门禁 ID 和 AUDIT.md');
    if (action === 'pass') {
      const auditTasks = app.core.listTasks({ runId: reviewRun }).filter(task =>
        JSON.parse(task.spec.slice(task.spec.indexOf('\n') + 1)).auditGateId === gateId);
      if (!auditTasks.length || auditTasks.some(task => app.oa.cards.show(task.id)?.closeReason !== 'accepted'))
        throw new Error('审计 Worker 卡全部验收后方可通过门禁');
    }
    const { pack, todo } = JSON.parse(app.core.getMessageById(gateId).payload);
    if (pack.some(({ path, sha256 }) => !regular(path, workspace) || snapshot(readFileSync(path)) !== sha256)) throw new Error('交审制品已发生变化');
    app.core.transaction(() => {
      app.core.resolveGate(gateId, `${action} ${gateReport} sha256=${snapshot(readFileSync(gateReport))}`);
      app.oa.done(todo, action);
      if (action === 'pass') app.core.updateTaskStatus(taskId, 'completed', gateReport);
      mail({ id: 'pilot-gate-result:' + gateId, to: `run:${runId}`, from: roleAddress('auditor'),
        type: 'status', subject: 'Auditor 门禁结果', body: `${action} ${gateReport}`,
        ...(action === 'reject' ? { payload: JSON.stringify({ event: 'reject' }) } : {}) });
    });
    log('gate.' + action, { gateId });
    if (review.status === 'pending') {
      if (action === 'pass') onPass();
      else if (shortStudy) onReject();
    }
    return good(gateId, { status: action });
  }


  const routes = new Map();
  function register(roles, commands, handle) {
    for (const command of commands.split(',')) routes.set(command, { roles: roles.split(','), handle });
  }
  register('leader,auditor,worker', 'status', (_actor, _caller, args) => runCli(args, app.readPorts));
  register('leader,auditor,worker', 'card show', card);
  register('leader,auditor', 'card start,card accept', card);
  register('worker', 'card check,card report', card);
  register('leader', 'gate pack', (_actor, _caller, [, action, ...args]) => gate(action, args));
  register('auditor', 'gate pass,gate reject', (_actor, _caller, [, action, ...args]) => gate(action, args));
  register('leader,auditor', 'mem search,mem show,mem index,mem write', mem);
  register('auditor', 'mem list,mem approve,mem reject', mem);
  if (rotateLeader) register('leader', 'role rotate', async (_actor, _caller, [, , ...args]) => {
    if (args.length !== 1 || args[0] !== 'self') throw new Error('使用 role rotate self 更换当前 Leader 会话');
    return good('leader', rotateLeader());
  });
  register('leader', 'decision request', (_actor, _caller, [_group, _action, question, fallback, ...extra]) => {
    if (extra.length) throw new Error('decision request 只接受问题和可选的默认答案');
    const item = app.decisions.request({ kind: 'authorization', question, defaultAnswer: fallback });
    if (item.status === 'done') {
      mail({ id: 'pilot-answer:' + item.id, to: `run:${runId}`, type: 'status', subject: '用户授权的默认决定',
        body: item.reason, payload: JSON.stringify({ event: 'decision' }) });
      log('user.proxy', { id: item.id, resolution: item.reason });
    }
    return good(item.id, { state: item.status });
  });

  async function mem(actor, _caller, [, action, ...args]) {
    return good('memory', await memory.command(actor, action, args));
  }

  const commands = role => [...routes.keys()].filter(command => routes.get(command).roles.includes(role));
  return {
    commands,
    execute(id, role, args) {
      const caller = bindings.get(id), actor = app.roles.who(caller);
      if (!actor || actor.role !== role) throw new Error('角色尚未绑定或已退出');
      const route = routes.get(args[0] === 'status' ? 'status' : args.slice(0, 2).join(' '));
      if (!route?.roles.includes(actor.role)) throw new Error('角色无此命令权限');
      return route.handle(actor, caller, args);
    },
  };
}
