import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AppServerHost, cubeRuntimes, openHist, type CubeRegistry } from '@loom/cube';
import { dispatchSessionAddress, sessionMailTaker } from '@loom/orch';
import { runCli } from '@loom/app-cli/cli';
import { roleCore } from '@loom/app-roles';
import { appP1Candidate, createLoomApp, type ProjectApproval, type Role, type RoleAction } from '@loom/app-roles/orchestrator';
import { scriptedSession } from '../../orch-delivery/test/scripted.ts';
import { researchRpc } from '../src/research-rpc.mjs';
import { createResearchMemory } from '../src/research-memory.mjs';
import { AppServerClient } from '../../codex-hosted/src/app-server-client.ts';
import { connectUnixWebSocket } from '../../codex-hosted/src/unix-websocket.ts';

const project = 'app-b';
const charterSha256 = 'a'.repeat(64);
const headless = { runtime: 'codex', mode: 'headless' } as const;
const approval: ProjectApproval = { project, charterSha256, candidate: appP1Candidate, runtimes: { leader: headless, auditor: headless } };
const currentCharterSha256 = () => charterSha256;
const address = (nativeId: string) => ({ runtime: 'codex', nativeId });
type Agent = ReturnType<typeof scriptedSession>;
const cardTemplate = (dir: string, goal = '验证证据') => JSON.stringify({
  goal, permissions: '只在临时工作树内施工', lineBudget: 0, commit: '不提交', tests: '首检',
  red: '不匹配时拒绝', green: '匹配时通过', acceptance: '核对原派发状态', prerequisites: '无',
  artifacts: [join(dir, 'evidence.log')],
});

test('hosted approval blocks structured delivery and closes its Decision from the native reply', { timeout: 12_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/loom-appr-'));
  const history = openHist(':memory:');
  const command = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
  const codexAuditorHost = new AppServerHost({ scope: 'approval', cwd, command, codexHome: join(cwd, 'home'), stateDir: cwd });
  const closed: string[] = [];
  const app = createLoomApp({ project, approval, currentCharterSha256, history, codexAuditorHost,
    delivery: { db: ':memory:' }, oa: { directory: cwd, sender: address('app'), cards: {},
      onEvent(event) { if (event.type === 'closed') closed.push(event.id); } } });
  const { id: runId } = app.core.createRun({ objective: 'Native approval replay' });
  t.after(async () => {
    try { await app.close(); await codexAuditorHost.recycle(); }
    finally { history.close(); rmSync(cwd, { recursive: true, force: true }); }
  });
  const caller = await app.roles.start({ id: 'auditor', role: 'auditor', runId }, { cwd });
  const target = app.sessions.resolveTarget(caller.key, { openId: caller.key.openId });
  assert.equal(target.kind, 'live');
  const threadId = caller.key.nativeId;
  const { socket } = await codexAuditorHost.ensure();
  const native = await connectUnixWebSocket(socket);
  t.after(() => native.close());
  const { entryPath } = JSON.parse(readFileSync(socket.replace(/\.sock$/, '.pid'), 'utf8'));
  const { client } = await AppServerClient.connect(entryPath);
  t.after(() => client.close());
  const pending = Promise.withResolvers<string>();
  const resumed = Promise.withResolvers<void>();
  native.read(text => {
    const message = JSON.parse(text);
    if (message.id === 2 && message.result) resumed.resolve();
    if (message.method === 'item/commandExecution/requestApproval') pending.resolve(message.id);
  });
  await native.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'test', version: '1' } } }));
  await native.send(JSON.stringify({ method: 'initialized' }));
  await native.send(JSON.stringify({ id: 2, method: 'thread/resume', params: { threadId } }));
  await resumed.promise;
  const { id } = await client.request('test/approval', { threadId });
  assert.equal(await pending.promise, id);
  const decision = () => app.oa!.list({ owner: 'user', all: true }).items[0];
  for (let attempt = 0; attempt < 100 && !decision(); attempt++) await delay(10);
  const summary = decision();
  const item = summary && app.oa!.show(summary.id);
  assert.ok(item, JSON.stringify(target.target.session.records().slice(-7)));
  assert.equal(item.stage, 'native-approval');
  assert.match(item.subject, /原生审批.*\/usr\/bin\/true/);
  const send = await target.target.session.prompt('Must stay outside the native thread');
  assert.equal(send.kind, 'rejected');
  assert.match(JSON.stringify(send), /approval_pending/);
  const { received } = await client.request('test/log', {});
  assert.ok(!(received as { method: string }[]).some(row => row.method === 'turn/start'));
  await native.send(JSON.stringify({ id, result: { decision: 'decline' } }));
  for (let attempt = 0; attempt < 100 && !closed.length; attempt++) await delay(10);
  assert.deepEqual(closed, [item.id]);
  assert.equal(app.oa!.show(item.id)?.status, 'done');
});

function fakeCube(history: ReturnType<typeof openHist>) {
  const cube = cubeRuntimes({ history });
  const listeners = new Set<Parameters<CubeRegistry['onSession']>[1]>();
  cube.onSession = (_, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  return { cube, async open(agent: Agent) {
    const key = { ...address(agent.session.id), openId: agent.openId };
    const detach = await history.attach(agent.session, key);
    const releases = [...listeners].map(listener => listener(key, agent.session, undefined));
    return { ...agent.session, async dispose() {
      releases.forEach(release => release());
      detach();
      await agent.session.dispose();
    } };
  } };
}

for (const [indent, newline] of [[0, '\n'], [2, '\n'], [4, '\n'], [2, '\r\n']] as const) test(
  `business delivery is once-only with card JSON (${indent} spaces, ${JSON.stringify(newline)})`, { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-business-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: dir, env: {}, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=fixture');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  const history = openHist(':memory:'), { cube, open } = fakeCube(history);
  const app = createLoomApp({ project, approval, currentCharterSha256, cube, history, delivery: { db: ':memory:' },
    oa: { directory: dir, sender: address('leader'), cards: {} }, workerCheckout: () => ({ cwd: dir, writePaths: [dir] }) });
  t.after(async () => { try { await app.close(); } finally { history.close(); rmSync(dir, { recursive: true, force: true }); } });
  const { id: runId } = app.core.createRun({ objective: '业务首投' });
  const auditRun = 'audit-mailbox';
  app.core.insertRunRow(auditRun, { objective: '审查', coordinatorHandle: dispatchSessionAddress(address('audit')) });
  const lead = scriptedSession('leader'), worker = scriptedSession('worker'), audit = scriptedSession('audit');
  const leader = await app.roles.start({ id: 'leader', role: 'leader', runId }, () => open(lead));
  const builder = await app.roles.start({ id: 'worker', role: 'worker', runId }, () => open(worker));
  await app.roles.start({ id: 'audit', role: 'auditor', runId: auditRun }, () => open(audit));
  await app.roles.dispatch(leader, runId);
  assert.deepEqual([lead.calls.length, audit.calls.length, worker.calls.length], [0, 0, 0]);
  assert.equal(app.usage().turns.length, 0);

  const notice = (id: string, runId: string, type: 'decision_gate' | 'escalation') =>
    app.core.insertMessage({ id, runId, from: 'service', to: `run:${runId}`, subject: id, body: '候选证据', type });
  const take = { runId: auditRun, mailboxHandle: `run:${auditRun}`, consumerGeneration: app.core.getRun(auditRun)!.consumer_generation,
    operationId: 'take', taker: sessionMailTaker(dispatchSessionAddress(address('audit'))) };
  notice('manually-taken', auditRun, 'decision_gate');
  assert.equal(app.core.takeMailboxDelivery(take)?.messages[0].id, 'manually-taken');
  assert.equal(app.core.takeMailboxDelivery(take)?.replayed, true);
  notice('gate', auditRun, 'decision_gate');
  notice('decision', runId, 'escalation');

  const turn = (agent: Agent, total: number) => {
    const write = agent.writes.at(-1)!;
    agent.start(write.inputId);
    agent.echo(write.inputId, write.input);
    agent.kernel.frame({ type: 'thread/tokenUsage/updated', native: { tokenUsage: { last: { inputTokens: 20, outputTokens: 5 } } },
      events: [{ kind: 'usage', usage: { tokens: { input: total * 20, output: total * 5 } } }] }, { spanId: write.inputId });
    agent.finish(write.inputId);
    return write.input;
  };
  const input = { id: 'INTEGRATION', path: join(dir, 'card.md'), cwd: dir, base: git('rev-parse', 'HEAD'),
    'write-path': [dir], spec: JSON.stringify({ ...JSON.parse(cardTemplate(dir)), event: 'integration' }, null, indent).replaceAll('\n', newline) };
  const card = app.cards(leader), workerCard = app.cards(builder);
  const start = (spec: string) => runCli(['card', 'start', input.id, '--cwd', dir, '--base', input.base, '--path', input.path,
    '--write-path', dir, '--spec', spec, '--json'], { card });
  for (const [spec, error] of [[input.spec.slice(0, -1), /需要 JSON 卡面/], [input.spec.replace('"integration"', '"unsupported"'), /event 仅支持 integration/]] as const) {
    const rejected = await start(spec);
    assert.equal(rejected.exitCode, 1);
    assert.match(String(rejected.stdout), error);
  }
  assert.equal(app.core.getTask(input.id), undefined);
  const { stdout, exitCode } = await start(input.spec);
  const { dispatchId, dispatchStatus } = JSON.parse(String(stdout));
  assert.deepEqual([exitCode, dispatchStatus], [0, 'dispatched']);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(turn(audit, 1), /\[loom-skill:gate-judgment\]/);
  const decision = turn(lead, 1);
  assert.deepEqual([...decision.matchAll(/\[loom-skill:([^\]]+)\]/g)].map(match => match[1]), ['needs-decision', 'escalation']);
  assert.deepEqual([...turn(worker, 1).matchAll(/\[loom-skill:([^\]]+)\]/g)].map(match => match[1]), ['worker-integration']);
  const count = () => app.usage().byRole.map(row => [row.role, row.turns, row.requests]);
  assert.deepEqual(count(), [['worker', 1, 1], ['leader', 1, 1], ['auditor', 1, 1]]);
  await workerCard('check', { id: input.id });
  const receipt = { id: input.id, dispatch: dispatchId, receipt: 'DONE INTEGRATION\n已汇总\nLeftovers & deviations: none' };
  await workerCard('report', receipt);
  await workerCard('report', receipt);
  await card('accept', { id: input.id });
  await card('start', input);
  notice('gate', auditRun, 'decision_gate');
  await app.roles.dispatch(leader, runId);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(count(), [['worker', 1, 1], ['leader', 1, 1], ['auditor', 1, 1]]);
  assert.deepEqual([lead.calls.length, audit.calls.length, worker.calls.length], [1, 1, 1]);

  for (const [role, agent] of [['leader', lead], ['auditor', audit], ['worker', worker]] as const) {
    assert.equal(agent.writes.filter(write => write.input.includes(roleCore(role))).length, 1);
  }
  notice('next-gate', auditRun, 'decision_gate');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(turn(audit, 2), /\[loom-skill:gate-judgment\]/);
  assert.equal(audit.writes.filter(write => write.input.includes(roleCore('auditor'))).length, 1);
  assert.deepEqual(count(), [['worker', 1, 1], ['leader', 1, 1], ['auditor', 2, 2]]);
  await app.roles.stop('audit');
  const reopened = scriptedSession('audit');
  await app.roles.start({ id: 'audit', role: 'auditor', runId: auditRun }, () => open(reopened));
  assert.equal(reopened.calls.length, 0);
  notice('gate-after-reopen', auditRun, 'decision_gate');
  await new Promise<void>(resolve => setImmediate(resolve));
  const resumedInput = turn(reopened, 1);
  assert.match(resumedInput, /\[loom-skill:gate-judgment\]/);
  assert.ok(!resumedInput.includes(roleCore('auditor')));
});

test('binds the single-project configuration before any role can open', async t => {
  const history = openHist(':memory:');
  const { cube } = fakeCube(history);
  const options = { project, history, cube, approval: { ...approval, runtimes: undefined }, currentCharterSha256, delivery: { db: ':memory:' } };
  assert.throws(() => createLoomApp({ ...options, project: 'another' }), /project approval/);
  assert.throws(() => createLoomApp({ ...options, currentCharterSha256: () => undefined }), /stale/);
  assert.throws(() => createLoomApp({ ...options, approval: { ...approval, charterSha256: 'b'.repeat(64) } }), /stale/);
  assert.throws(() => createLoomApp({ ...options, approval: { ...approval, candidate: { ...appP1Candidate, app: 'old' } } }), /different candidate/);
  for (const worker of [{ runtime: 'pi', mode: 'headless' }, { runtime: 'kimi', mode: 'unknown' },
    { runtime: 'claude', mode: 'headless' }, { runtime: 'agy', mode: 'headless' }]) {
    assert.throws(() => createLoomApp({ ...options, approval: { ...approval, runtimes: { worker } } as ProjectApproval }), /Unknown runtime capability/);
  }
  const app = createLoomApp(options);
  t.after(async () => { try { await app.close(); } finally { history.close(); } });
  assert.deepEqual(app.approved.roles, { leader: { runtime: 'claude', mode: 'tui' }, auditor: { runtime: 'claude', mode: 'tui' }, worker: headless });
  assert.deepEqual(app.approved.wip, { normal: 3, max: 5 });
  assert.equal(app.approved.authority, 'user');
  assert.deepEqual(app.approved.candidate, appP1Candidate);
  await assert.rejects(app.roles.start({ id: 'audit', role: 'auditor' }, async () => {
    assert.fail('Claude must not call a supplied opener');
  }), /approved startup path/);
  assert.deepEqual(app.roles.show(), []);
});

test('only the current Worker cold-start readiness triggers the first dispatch', { timeout: 4000 }, async t => {
  const history = openHist(':memory:');
  const { cube, open } = fakeCube(history);
  const app = createLoomApp({ project, approval, currentCharterSha256, cube, history, delivery: { db: ':memory:' } });
  t.after(async () => { await app.close(); history.close(); });
  const tick = t.mock.method(app.coordinator, 'tick');
  const run = app.core.createRun({ objective: 'Cold startup' });
  const leader = scriptedSession('lead', { complete: true });
  await app.roles.start({ id: 'lead', role: 'leader', runId: run.id }, () => open(leader));
  const task = app.core.createTask({ runId: run.id, spec: 'Dispatch on readiness' });
  const start = (agent: Agent) => app.roles.start({ id: 'worker', role: 'worker', runId: run.id }, () => open(agent));
  const old = scriptedSession('old-worker');
  old.start('old-native');
  await start(old);
  const first = Promise.withResolvers<void>();
  const worker = scriptedSession('cold-worker', { write: ({ input }) => { if (input.startsWith('[Orca task ')) first.resolve(); } });
  const startup = 'native-readiness';
  worker.start(startup);
  const current = await start(worker);
  assert.equal(worker.calls.length, 0);
  old.finish('old-native');
  worker.echo(startup, 'Ready: dispatch now');
  worker.frame([{ kind: 'text_delta', text: 'Ready: dispatch now' }]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(tick.mock.callCount(), 0);
  assert.equal(app.core.getDispatchContext(task.id), undefined);

  worker.finish(startup);
  worker.finish(startup);
  await first.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(tick.mock.callCount(), 1);
  assert.equal(app.core.getDispatchContext(task.id)?.process_incarnation, current.key.openId);
  assert.equal(worker.writes.filter(({ input }) => input.startsWith('[Orca task ')).length, 1);
});

test('status and CLI share the overdue user decision without a model write', async t => {
  const dir = mkdtempSync('/tmp/loom-app-oa-');
  const history = openHist(':memory:');
  const { cube, open } = fakeCube(history);
  const due = Promise.withResolvers<string>();
  const agent = scriptedSession('leader', { complete: true });
  const app = createLoomApp({ project, approval, currentCharterSha256, history, cube, delivery: { db: ':memory:' },
    oa: { directory: dir, sender: address('leader'), onEvent: event => { if (event.type === 'due') due.resolve(event.id); } } });
  t.after(async () => { await app.close(); history.close(); rmSync(dir, { recursive: true, force: true }); });
  const run = app.core.createRun({ objective: 'Decision' });
  await app.roles.start({ id: 'leader', role: 'leader', runId: run.id }, () => open(agent));
  assert.throws(() => app.oa!.add({ owner: 'user', type: 'decision', subject: '绕过 SLA', delayMs: 0 }), /app.decisions/);
  const item = app.decisions.request({ kind: 'authorization', question: '批准后续研究', defaultAnswer: '继续' });
  assert.equal(item.status, 'open');
  assert.ok(item.dueAt - Date.now() > 60_000);
  const clock = t.mock.method(Date, 'now', () => item.dueAt);
  assert.equal(await due.promise, item.id);
  clock.mock.restore();
  const incident = app.oa!.incidents!.list().find(row => row.subject === item.id)!;
  assert.deepEqual(incident.route, ['user']);
  assert.equal(app.oa!.incidents!.ack(incident.id, 'user', { tier: 0, noticeId: incident.notices[0].id }), false);
  assert.equal(agent.calls.length, 0);
  assert.equal(app.status, app.readPorts.status);
  const cli = async (...argv: string[]) => JSON.parse(String((await runCli([...argv, '--json'], app.readPorts)).stdout));
  assert.deepEqual((await cli('status')).decisions, app.status().decisions);
  assert.equal((await cli('status', '--section', 'decisions', '--id', item.id)).items[0].id, item.id);
  assert.equal((await cli('todo', 'list', '--owner', 'user')).items[0].owner, 'user');
  assert.equal((await cli('todo', 'show', item.id)).dueAt, item.dueAt);
  app.decisions.answer(item.id, '已裁决');
  const dueAt = Date.now() + 60_000;
  const reminders = Array.from({ length: 22 }, (_, index) => app.oa!.add({
    owner: 'user', subject: `普通提醒 ${index}`, dueAt,
  }));
  const decision = app.decisions.request({ kind: 'authorization', question: '审批窗口' });
  assert.deepEqual((await cli('status')).decisions, { count: 1, ids: [decision.id] });
  assert.deepEqual((await cli('status', '--section', 'decisions')).items.map(({ id }: { id: string }) => id), [decision.id]);
  assert.deepEqual((await cli('status', '--section', 'decisions', '--id', reminders[0].id)).items, []);
  assert.equal((await cli('todo', 'show', reminders[0].id)).id, reminders[0].id);
  app.oa!.done(decision.id, '已裁决');
  assert.deepEqual(app.status().decisions, { count: 0, ids: [] });
  assert.deepEqual((await cli('status', '--section', 'decisions', '--id', decision.id)).items, []);
});

test('native token evidence survives replay and retains unknowns by role', async t => {
  const dir = mkdtempSync('/tmp/loom-usage-');
  const history = openHist(join(dir, 'hist.sqlite'));
  const { cube, open } = fakeCube(history);
  const options = { project, approval, currentCharterSha256, history, cube, delivery: { db: join(dir, 'orch.sqlite') } };
  let app = createLoomApp(options);
  t.after(async () => { await app.close(); history.close(); rmSync(dir, { recursive: true, force: true }); });
  const run = app.core.createRun({ objective: 'Measure' });
  const workerAgent = scriptedSession('worker');
  const sample = (agent: Agent, spanId: string, input: number, output: number, lastInput = input, lastOutput = output) => {
    const tokens = { input, output, cacheRead: 20 };
    const native = { tokenUsage: { last: { inputTokens: lastInput, outputTokens: lastOutput } } };
    const event = { type: 'thread/tokenUsage/updated', native, events: [{ kind: 'usage', usage: { tokens } }] } as const;
    agent.kernel.frame(event, { spanId });
    agent.kernel.frame(event, { spanId });
  };
  for (const [role, input] of [['worker', 400], ['leader', 200], ['auditor', 100]] as const) {
    const agent = role === 'worker' ? workerAgent : scriptedSession(role);
    await app.roles.start({ id: role, role, runId: run.id }, () => open(agent), 'Measure a real business input');
    const id = agent.writes[0].inputId;
    agent.start(id, id);
    sample(agent, id, input, 10);
    agent.finish(id, id);
  }
  const report = app.usage({ project, run: run.id });
  assert.deepEqual(report.byRole.map(row => [row.role, row.requests, row.rawTokens, row.tokens.cacheWrite]),
    [['worker', 1, 410, null], ['leader', 1, 210, null], ['auditor', 1, 110, null]]);
  assert.equal(report.turns.every(turn => turn.source.tokenCursor && turn.source.requestCursor), true);
  assert.match(String((await runCli(['status', '--section', 'usage'], app.readPorts)).stdout), /410/);
  assert.throws(() => app.usage({ project: 'other' }), /项目不匹配/);
  workerAgent.start('unmetered');
  workerAgent.finish('unmetered');
  await delay(5);
  workerAgent.start('missing-baseline');
  sample(workerAgent, 'missing-baseline', 800, 50, 80, 10);
  workerAgent.finish('missing-baseline');
  const gap = app.usage({ run: run.id }).turns.find(turn => turn.turn === 'missing-baseline')!;
  assert.deepEqual([gap.coverageGap, gap.tokens.input, gap.tokens.output, gap.requests], [true, null, null, null]);
  assert.equal(app.usage({ since: gap.at }).byRole[0].coverageGap, true);
  await delay(5);
  workerAgent.start('recovered');
  sample(workerAgent, 'recovered', 855, 55, 55, 5);
  workerAgent.finish('recovered');
  const complete = app.usage({ run: run.id });
  const recovered = complete.turns.find(turn => turn.turn === 'recovered')!;
  const window = app.usage({ since: recovered.at }).byRole[0];
  assert.deepEqual([window.rawTokens, window.requests, window.coverageGap], [60, 1, false]);
  await app.close();
  app = createLoomApp(options);
  assert.deepEqual(app.usage({ run: run.id }), complete);
  const agent = scriptedSession('worker-new', { complete: true });
  await app.roles.start({ id: 'worker', role: 'worker', runId: run.id }, () => open(agent), 'Measure with missing evidence');
  const worker = app.usage({ run: run.id }).byRole[0];
  assert.deepEqual([worker.turns, worker.requests, worker.rawTokens], [5, null, null]);
});

test('authenticates the three approved roles, fences takeovers, and reopens the same Orch and Hist databases', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-b-'));
  const due = Promise.withResolvers<string>();
  const errors: unknown[] = [];
  function boot() {
    const history = openHist(join(dir, 'hist.sqlite'));
    const { cube, open } = fakeCube(history);
    const onError = (error: unknown) => { errors.push(error); };
    const app = createLoomApp({ project, approval, currentCharterSha256, cube, history, delivery: { db: join(dir, 'orch.sqlite'), onError },
      memory: { storageDir: dir }, oa: { directory: dir, sender: address('leader'), onError,
        onEvent: event => { if (event.type === 'due') due.resolve(event.id); } } });
    return { ...app, history, open, async shutdown() { try { await app.close(); } finally { history.close(); } } };
  }
  let app = boot();
  t.after(async () => {
    try { await app.shutdown(); assert.deepEqual(errors, []); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const run = app.core.createRun({ objective: 'Check role scope', coordinatorOrcaSessionId: dispatchSessionAddress(address('leader')) });
  const otherRun = app.core.createRun({ objective: 'Separate scope' });
  const task = app.core.createTask({ runId: run.id, spec: 'Verify a role input' });
  const mail = app.core.insertMessage({ runId: run.id, from: dispatchSessionAddress(address('auditor')), to: `run:${run.id}`,
    subject: 'Queued before launch', body: 'Follow the role startup' });

  const roster = [['auditor', 'review'], ['leader', 'dispatch'], ['worker', 'report']] as const;
  const agents = new Map<Role, Agent>();
  const callers = new Map<Role, Awaited<ReturnType<typeof app.roles.start>>>();
  for (const [role] of roster) {
    const agent = scriptedSession(role, { complete: true });
    agents.set(role, agent);
    callers.set(role, await app.roles.start({ id: role, role, runId: run.id }, () => app.open(agent), `start ${role}`));
    const binding = app.roles.who(callers.get(role));
    assert.equal(binding?.role, role);
    assert.equal(binding?.key.openId, agent.openId);
    assert.equal(agent.writes[0]?.inputId, binding?.generation);
    assert.equal(agent.writes[0]?.input, `${roleCore(role)}\n\nstart ${role}`);
  }
  assert.match(agents.get('leader')!.writes[1]?.input, /Queued before launch/);
  assert.ok(app.memory && app.oa?.incidents);
  assert.deepEqual(app.roles.escalationOf(address('leader')), [address('auditor')]);
  assert.deepEqual(app.roles.escalationOf(address('auditor')), [address('leader')]);
  const todo = app.oa.add({ owner: address('leader'), subject: 'Verify the incident route', delayMs: 0 });
  assert.equal(await due.promise, todo.id);
  assert.deepEqual(app.oa.incidents.list().find(incident => incident.subject === todo.id)?.route,
    [address('leader'), address('auditor'), 'user']);
  app.oa.done(todo.id, 'Verified');

  const leader = callers.get('leader'), worker = callers.get('worker')!;
  assert.throws(() => app.roles.dispatch(worker, run.id), /not authorized/);
  assert.throws(() => app.roles.dispatch(leader, otherRun.id), /not authorized/);
  await app.roles.dispatch(leader, run.id);
  const dispatch = app.core.getDispatchContext(task.id)!;
  assert.equal(dispatch.assignee_handle, dispatchSessionAddress(address('worker')));
  const scope = { project, runId: run.id, taskId: task.id, dispatchId: dispatch.id };
  for (const [role, allowed] of roster) {
    for (const action of ['decision', 'review', 'dispatch', 'report'] as const)
      assert.equal(app.roles.authorize(callers.get(role), action, scope), action === allowed);
    assert.equal(app.roles.authorize(callers.get(role), allowed, { ...scope, project: 'outside' }), false);
  }
  const fake = { ...worker, argv: ['--from', 'super'], env: { LOOM_ROLE: 'super' }, generation: app.roles.who(worker)?.generation };
  assert.equal(app.roles.who(fake), undefined);
  assert.equal(app.roles.authorize(fake, 'decision', scope), false);
  assert.equal(app.roles.authorize(worker, 'report', { ...scope, taskId: 'other' }), false);
  await assert.rejects(app.roles.stop('worker'), /active dispatch/);
  const report = { ...scope, outcome: 'succeeded' as const, result: 'verified', callerEvidence: worker };
  assert.throws(() => app.roles.report({ ...report, callerEvidence: callers.get('auditor') }), /not authorized/);
  assert.equal(app.roles.report(report).action, 'settled');

  let incumbent = leader;
  for (const hostFirst of [false, true]) {
    const successor = scriptedSession(hostFirst ? 'leader-host-first' : 'leader-role-first', { complete: true });
    const coordinatorOrcaSessionId = dispatchSessionAddress(address(successor.session.id));
    const generation = app.core.getRun(run.id)!.consumer_generation + 1;
    if (hostFirst) {
      app.core.bindRun({ runId: run.id, coordinatorOrcaSessionId });
      assert.equal(app.roles.who(incumbent), undefined);
      assert.ok(!app.roles.show().some(({ role }) => role === 'leader'));
      assert.throws(() => app.roles.dispatch(incumbent, run.id), /not authorized/);
    }
    const fresh = await app.roles.start({ id: 'leader', role: 'leader', runId: run.id }, () => app.open(successor));
    const bound = app.core.getRun(run.id)!;
    assert.equal(bound.coordinator_orca_session_id, coordinatorOrcaSessionId);
    assert.equal(bound.consumer_generation, generation);
    assert.throws(() => app.roles.dispatch(incumbent, run.id), /not authorized/);
    assert.equal(app.roles.authorize(fresh, 'dispatch', scope), true);
    incumbent = fresh;
  }
  const replaced = scriptedSession('worker-v2', { complete: true });
  let disconnect!: () => Promise<void>;
  const fresh = await app.roles.start({ id: 'worker', role: 'worker', runId: run.id }, async () => {
    const session = await app.open(replaced);
    disconnect = session.dispose;
    return session;
  });
  assert.equal(app.roles.who(worker), undefined);
  assert.equal(app.sessions.authenticateCaller(worker), undefined);
  assert.equal(app.roles.authorize(fresh, 'report', scope), false);
  await disconnect();
  const sameAddress = scriptedSession('worker-v2', { complete: true });
  const renewedInPlace = await app.roles.start({ id: 'worker', role: 'worker', runId: run.id }, () => app.open(sameAddress));
  assert.notEqual(renewedInPlace.key.openId, fresh.key.openId);
  assert.equal(app.roles.who(fresh), undefined);
  const renewedGeneration = app.roles.who(renewedInPlace)?.generation;
  assert.ok(renewedGeneration);
  assert.equal(sameAddress.calls.length, 0);
  await assert.rejects(app.roles.start({ id: 'fake', role: 'super' }, async () => assert.fail('unexpected open')), /not open/);
  await assert.rejects(app.roles.start({ id: 'fake', role: 'auditor' }, async () => scriptedSession('unobserved').session), /observation/);
  const refused = scriptedSession('refused', { before: () => ({ kind: 'rejected', code: 'busy', reason: 'fixture busy' }) });
  await assert.rejects(app.roles.start({ id: 'refused', role: 'auditor' }, () => app.open(refused), 'Business under refusal'), /not accepted/);
  assert.equal(refused.calls.length, 1);
  assert.equal(app.sessions.generation(address('refused'), refused.openId), 'needs-review');
  assert.equal(app.roles.show().length, roster.length);

  // Returning to the same address cannot reauthorize a caller from an earlier consumer generation.
  app.core.bindRun({ runId: run.id });
  app.core.bindRun({ runId: run.id, coordinatorOrcaSessionId: dispatchSessionAddress(incumbent!.key) });
  assert.throws(() => app.roles.dispatch(incumbent, run.id), /not authorized/);
  assert.equal(app.roles.who(incumbent), undefined);

  const events = app.core.events.read();
  assert.ok(events.some(event => event.objectId === mail.id && event.type === 'turn.completed'));
  await app.shutdown();
  app = boot();
  assert.deepEqual(app.core.events.read(), events);
  assert.equal(app.core.getDispatchContext(task.id)?.id, dispatch.id);
  assert.equal(app.core.getTask(task.id)?.result, 'verified');
  assert.equal(app.roles.show().length, 0);
  const reopened = scriptedSession('worker-v2', { complete: true });
  const renewed = await app.roles.start({ id: 'worker', role: 'worker', runId: run.id }, () => app.open(reopened));
  assert.notEqual(renewed.key.openId, renewedInPlace.key.openId);
  const forged: unknown = { key: renewedInPlace.key, generation: renewedGeneration };
  assert.equal(app.roles.who(renewedInPlace), undefined);
  assert.equal(app.roles.who(forged), undefined);
  const action: RoleAction = 'report';
  assert.equal(app.roles.authorize(renewed, action, scope), false);
  assert.equal(await app.roles.stop('worker'), true);
  assert.equal(app.roles.who(renewed), undefined);
});

test('runs the card CLI with a fake runtime and durable dispatches, checks, handoffs and receipts', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-c-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=fixture');
  git('-c', 'user.name=Card fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline', '--allow-empty');
  const base = git('rev-parse', 'HEAD');
  const errors: unknown[] = [];
  let writePaths: string[] = [];
  let effective = charterSha256;
  function boot() {
    const history = openHist(join(dir, 'hist.sqlite'));
    const { cube, open } = fakeCube(history);
    const onError = (error: unknown) => errors.push(error);
    const app = createLoomApp({ project, approval, currentCharterSha256: () => effective, cube, history, workerCheckout: () => ({ cwd: dir, writePaths }),
      delivery: { db: join(dir, 'orch.sqlite'), onError }, oa: { directory: dir, sender: address('lead'), cards: {}, onError } });
    return { ...app, open, async shutdown() { try { await app.close(); } finally { history.close(); } } };
  }
  let app = boot();
  t.after(async () => { try { await app.shutdown(); } finally { rmSync(dir, { recursive: true, force: true }); } });
  const run = app.core.createRun({ objective: 'Card fixture', coordinatorOrcaSessionId: dispatchSessionAddress(address('lead')) });
  const openLeader = () => app.roles.start({ id: 'lead', role: 'leader', runId: run.id },
    () => app.open(scriptedSession('lead', { complete: true })));
  let leader = await openLeader();
  const cli = async (actor: unknown, ...args: string[]) => {
    const output = await runCli(['card', ...args, '--json'], { card: app.cards(actor) });
    assert.equal(output.stderr, '');
    assert.ok(String(output.stdout).endsWith('\n'));
    const data = JSON.parse(String(output.stdout));
    assert.equal(output.exitCode, data.error ? 1 : 0, String(output.stdout));
    return data;
  };
  const start = (id: string, goal?: string) => ['start', id, '--spec', cardTemplate(dir, goal), '--path', join(dir, `${id}.md`),
    '--cwd', dir, '--base', base, '--write-path', dir];
  assert.equal((await cli(leader, ...start('CARD'))).state, 'open');
  let refusal = true;
  const agent = scriptedSession('builder', { complete: true, before: ({ input }) => {
    if (input.includes('"taskId":"UNCERTAIN"')) return { kind: 'rejected', code: 'runtime_refused', reason: 'submit unproven' };
    if (input.includes('"taskId":"LATE"') && refusal) {
      refusal = false;
      return { kind: 'rejected', code: 'busy', reason: 'zero write' };
    }
  } });
  const openWorker = (session = agent) => app.roles.start({ id: 'builder', role: 'worker', runId: run.id }, () => app.open(session));
  let worker = await openWorker();
  const [first, replay] = await Promise.all([cli(leader, ...start('CARD')), cli(leader, ...start('CARD'))]);
  const current = first.dispatchId ?? replay.dispatchId;
  assert.ok(current);
  assert.equal((await cli(leader, ...start('CARD'))).dispatchId, current);
  assert.equal(agent.calls.filter(call => call.input.includes('[Orca task')).length, 1);
  assert.match(agent.writes[0].input, /验证证据/);
  assert.ok(agent.writes[0].input.includes(roleCore('worker')));
  assert.ok((await cli(leader, ...start('CARD', 'different'))).error);
  assert.ok((await cli(leader, ...start('X'.repeat(100)))).error);
  assert.equal(app.core.getTask('X'.repeat(100)), undefined);
  assert.ok((await cli(leader, ...start('OTHER'), '--run', 'outside')).error);
  assert.ok((await cli(leader, ...start('WRONG-PROJECT'), '--project', 'outside')).error);
  assert.ok((await cli(worker, ...start('OTHER'))).error);
  assert.ok((await cli({ ...worker }, 'check')).error);
  assert.ok((await cli(leader, 'check', 'CARD')).error);

  const receipt = 'DONE CARD\n验证通过\nLeftovers & deviations: none';
  const report = (id: string, dispatch: string, body: string) => ['report', id, '--dispatch', dispatch, '--receipt', body];
  const send = (id: string) => app.mail(worker)('send', { id, target: 'lead', body: '首检通过' });
  await send(`${current}:card:check`);
  const unchecked = await cli(leader, 'show', 'CARD');
  assert.equal(unchecked.checked, false);
  assert.match((await cli(worker, ...report('CARD', current, receipt))).error.message, /须通过首检/);
  assert.deepEqual(await cli(leader, 'show', 'CARD'), unchecked);
  await assert.rejects(send(`loom:card-check:${JSON.stringify([current, worker.key.openId])}`), { code: 'invalid-arguments' });
  await app.shutdown();
  app = boot();
  leader = await openLeader();
  worker = await openWorker();
  assert.equal(app.core.getMessageById(`${current}:card:check`)?.type, 'status');
  assert.match((await cli(worker, 'check')).error.message, /BLOCKED/);
  assert.match((await cli(worker, ...report('CARD', current, receipt))).error.message, /须通过首检/);
  assert.deepEqual(await cli(leader, 'show', 'CARD'), unchecked);
  writePaths = [dir];
  git('-c', 'user.name=Card fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'wrong baseline', '--allow-empty');
  assert.match((await cli(worker, 'check')).error.message, /BLOCKED/);
  git('checkout', '-q', '--detach', base);
  assert.equal((await cli(worker, 'check')).checked, true);
  assert.equal((await cli(worker, 'check', 'CARD')).checked, true);
  writePaths = [];
  assert.match((await cli(worker, 'check')).error.message, /BLOCKED/);
  assert.deepEqual(await cli(leader, 'show', 'CARD'), unchecked);
  for (const outcome of ['DONE', 'FAILED']) {
    assert.match((await cli(worker, ...report('CARD', current, receipt.replace('DONE', outcome)))).error.message, /须通过首检/);
  }
  assert.deepEqual(await cli(leader, 'show', 'CARD'), unchecked);
  const blocked = 'BLOCKED CARD\n等待写入授权\nLeftovers & deviations: none';
  assert.equal((await cli(worker, ...report('CARD', current, blocked))).receipt, blocked);
  assert.equal(app.core.getTask('CARD')?.status, 'dispatched');
  writePaths = [dir];
  assert.match((await cli(worker, ...report('CARD', current, receipt))).error.message, /须通过首检/);
  assert.equal((await cli(worker, 'check')).checked, true);
  const handoff = ['handoff', '--dispatch', current, '--wip', '完成主体', '--passed', 'RED', '--pending', 'GREEN', '--path', join(dir, 'wip.md')];
  assert.deepEqual(await cli(worker, ...handoff), await cli(worker, ...handoff));
  assert.equal((await cli(leader, 'show', 'CARD')).handoff.pending, 'GREEN');
  assert.ok((await cli(worker, 'accept', 'CARD')).error);
  assert.ok((await cli(leader, 'accept', 'CARD')).error);
  assert.ok((await cli(worker, ...report('CARD', current, receipt + '\nextra'))).error);
  const settled = await cli(worker, ...report('CARD', current, receipt));
  assert.equal(settled.state, 'review');
  assert.equal(settled.receipt, receipt);
  assert.deepEqual(await cli(worker, ...report('CARD', current, receipt)), settled);
  assert.equal((await cli(leader, 'accept', 'CARD')).closeReason, 'accepted');
  assert.equal((await cli(leader, 'accept', 'CARD')).state, 'closed');
  const human = await runCli(['card', 'show', 'CARD'], { card: app.cards(leader) });
  assert.match(String(human.stdout), /验证通过\nLeftovers & deviations: none/);

  const stale = await cli(leader, ...start('LATE'));
  assert.equal(stale.dispatchStatus, 'failed');
  assert.equal((await cli(leader, ...start('LATE'))).dispatchId, stale.dispatchId);
  await app.roles.dispatch(leader, run.id);
  const fresh = await cli(leader, 'show', 'LATE');
  assert.notEqual(fresh.dispatchId, stale.dispatchId);
  assert.equal(fresh.dispatchStatus, 'dispatched');
  assert.ok((await cli(worker, 'check', 'LATE', '--dispatch', stale.dispatchId)).error);
  assert.ok((await cli(worker, ...report('LATE', stale.dispatchId, receipt.replace('CARD', 'LATE')))).error);
  assert.equal(app.core.getTask('LATE')?.status, 'dispatched');
  assert.equal((await cli(worker, 'check')).checked, true);
  const failed = report('LATE', fresh.dispatchId, receipt.replace('DONE CARD', 'FAILED LATE'));
  const verifiedWorker = worker;
  await app.shutdown();
  app = boot();
  leader = await openLeader();
  worker = await openWorker(scriptedSession('builder', { complete: true }));
  assert.notEqual(worker.key.openId, verifiedWorker.key.openId);
  assert.equal((await cli(leader, 'show', 'LATE')).checked, false);
  assert.ok((await cli(worker, ...failed)).error);
  assert.ok((await cli(verifiedWorker, ...failed)).error);
  assert.equal(app.core.getTask('LATE')?.status, 'dispatched');
  assert.equal(app.core.getDispatchContext('LATE')?.status, 'dispatched');
  await app.shutdown();
  app = boot();
  leader = await openLeader();
  worker = await openWorker();
  assert.equal((await cli(worker, ...failed)).taskStatus, 'failed');

  const unknown = await cli(leader, ...start('UNCERTAIN'));
  assert.equal(unknown.state, 'needs-verification');
  assert.deepEqual(await cli(leader, ...start('UNCERTAIN')), unknown);
  assert.equal(agent.calls.filter(call => call.input.includes('"taskId":"UNCERTAIN"')).length, 1);
  assert.equal((await cli(worker, 'check')).error.code, 'needs-verification');
  await app.shutdown();
  app = boot();
  assert.ok((await cli(leader, 'show', 'CARD')).error);
  leader = await openLeader();
  assert.deepEqual(await cli(leader, ...start('UNCERTAIN')), unknown);
  assert.equal((await cli(leader, 'show', 'CARD')).receipt, receipt);
  assert.equal((await cli(leader, 'show', 'CARD')).checked, true);
  assert.equal((await cli(leader, 'show', 'CARD')).closeReason, 'accepted');
  effective = 'b'.repeat(64);
  assert.match((await cli(leader, ...start('STALE'))).error.message, /当前角色会话/);
  assert.equal(app.core.getTask('STALE'), undefined);
  effective = charterSha256;
  assert.ok((await cli(leader, ...start('STALE'))).error);
  assert.deepEqual(errors, []);
});

test('freezes the card template and admits at most five open cards across Runs', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-wip-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=fixture');
  git('-c', 'user.name=Card fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline', '--allow-empty');
  const base = git('rev-parse', 'HEAD');
  const errors: unknown[] = [];
  const onError = (error: unknown) => errors.push(error);
  const history = openHist(join(dir, 'hist.sqlite'));
  const { cube, open } = fakeCube(history);
  const app = createLoomApp({ project, approval, currentCharterSha256, cube, history,
    workerCheckout: () => ({ cwd: dir, writePaths: [dir] }), delivery: { db: join(dir, 'orch.sqlite'), onError },
    oa: { directory: dir, sender: address('lead-review'), cards: {}, onError } });
  t.after(async () => {
    try { await app.close(); assert.deepEqual(errors, []); }
    finally { history.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  const store = app.oa!.cards!;
  const input = (id: string, spec = cardTemplate(dir)) => ({
    id, cwd: dir, path: join(dir, `${id}.md`), base, 'write-path': [dir], spec,
  });
  async function run(name: string, agent?: Agent) {
    const { id: runId } = app.core.createRun({ objective: name });
    const slot = `lead-${name}`;
    const leader = await app.roles.start({ id: slot, role: 'leader', runId }, () => open(scriptedSession(slot, { complete: true })));
    const worker = agent && await app.roles.start({ id: `worker-${name}`, role: 'worker', runId }, () => open(agent));
    return { runId, worker, cards: app.cards(leader) };
  }
  const reviewAgent = scriptedSession('worker-review', { complete: true });
  const review = await run('review', reviewAgent);
  const pending = await run('pending', scriptedSession('worker-pending', { complete: true, before: ({ input }) => {
    if (input.includes('[Orca task')) return { kind: 'rejected', code: 'runtime_refused', reason: 'submit unproven' };
  } }));
  const blocked = await run('blocked', scriptedSession('worker-blocked', { complete: true }));
  const queue = await run('queue');
  const queuedElsewhere = await run('queue-other');

  const reviewInput = input('REVIEW');
  const first = await review.cards('start', reviewInput);
  assert.equal(first.warning, undefined);
  const frozen = app.core.getTask('REVIEW')!.spec;
  assert.deepEqual(JSON.parse(frozen.split('\n', 1)[0]), {
    card: 1, cwd: dir, base, writePaths: [dir], taskPath: reviewInput.path,
    template: 1, project, runId: review.runId, owner: dispatchSessionAddress(address('lead-review')),
  });
  assert.ok(frozen.endsWith('\n' + reviewInput.spec));
  assert.equal(reviewAgent.writes.filter(write => write.input.includes(frozen)).length, 1);
  const sendReceipt = (id: string, dispatch: string, outcome: string) => ({
    id, dispatch, receipt: `${outcome} ${id}\n已记录\nLeftovers & deviations: none`,
  });
  await app.cards(review.worker)('check', { id: 'REVIEW' });
  const result = await app.cards(review.worker)('report', sendReceipt('REVIEW', first.dispatchId!, 'DONE'));
  assert.equal(result.state, 'review');
  assert.equal((await pending.cards('start', input('PENDING'))).state, 'needs-verification');
  const third = await blocked.cards('start', input('BLOCKED'));
  assert.match(third.warning ?? '', /3\/5/);
  const blockedReport = sendReceipt('BLOCKED', third.dispatchId!, 'BLOCKED');
  assert.equal((await app.cards(blocked.worker)('report', blockedReport)).receipt, blockedReport.receipt);

  const legacy = input('LEGACY', '冻结前的纯文本卡面');
  app.core.transaction(() => {
    const header = { card: 1, cwd: dir, base, writePaths: [dir], taskPath: legacy.path };
    app.core.createTask({ id: legacy.id, runId: queue.runId, spec: JSON.stringify(header) + '\n' + legacy.spec });
    store.add({ id: legacy.id, runId: queue.runId, title: legacy.id, taskPath: legacy.path, owner: address('lead-queue') });
  });
  for (const [id, spec, error] of [
    ['MISSING', '{}', /非空字段/],
    ['ESCAPE', JSON.stringify({ ...JSON.parse(cardTemplate(dir)), artifacts: [dir + '-outside/report.md'] }), /可写范围/],
  ] as const) {
    await assert.rejects(queue.cards('start', input(id, spec)), error);
    assert.equal(app.core.getTask(id), undefined);
    assert.equal(store.show(id), null);
  }
  const attempts = [queue.cards('start', input('FIFTH')), queuedElsewhere.cards('start', input('SIXTH'))];
  const [admitted, denied] = await Promise.allSettled(attempts);
  assert.equal(admitted.status, 'fulfilled');
  assert.match(admitted.status === 'fulfilled' ? admitted.value.warning ?? '' : '', /5\/5/);
  assert.equal(denied.status, 'rejected');
  assert.match(denied.status === 'rejected' ? denied.reason.message : '', /硬上限 5/);
  assert.equal(app.core.getTask('SIXTH'), undefined);
  assert.equal(store.show('SIXTH'), null);
  assert.equal((await queue.cards('start', legacy)).state, 'open');
  assert.equal((await queue.cards('start', input('FIFTH'))).state, 'open');
  await assert.rejects(review.cards('start', input('REVIEW', cardTemplate(dir, '改动卡面'))), /另一份任务/);
  assert.equal(app.core.getTask('REVIEW')!.spec, frozen);
  assert.equal(store.list({ json: true }).count, 5);
  assert.equal((await review.cards('accept', { id: 'REVIEW' })).state, 'closed');
  assert.equal(store.list({ json: true }).count, 4);
  assert.equal((await queuedElsewhere.cards('start', input('SIXTH'))).state, 'open');
  assert.equal((await review.cards('start', reviewInput)).state, 'closed');
  assert.equal(store.list({ json: true }).count, 5);
});

test('invariant [persistence|idempotency] same Run mail and one consumer per answer', { timeout: 8000 }, async t => {
  const dir = mkdtempSync('/tmp/loom-app-d-');
  const errors: unknown[] = [];
  const boot = () => {
    const history = openHist(join(dir, 'hist.sqlite'));
    const { cube, open } = fakeCube(history);
    const app = createLoomApp({ project, approval, currentCharterSha256, cube, history, delivery: { db: join(dir, 'orch.sqlite'), onError: error => errors.push(error) } });
    return { ...app, open, async shutdown() { try { await app.close(); } finally { history.close(); } } };
  };
  let app = boot();
  t.after(async () => { try { await app.shutdown(); assert.deepEqual(errors, []); } finally { rmSync(dir, { recursive: true, force: true }); } });
  const run = app.core.createRun({ objective: 'Mail fixture', coordinatorOrcaSessionId: dispatchSessionAddress(address('lead')) });
  const outside = app.core.createRun({ objective: 'Other Run' });
  const start = (role: 'leader' | 'worker', id: string, agent: Agent) =>
    app.roles.start({ id, role, runId: run.id }, () => app.open(agent));
  const lead = scriptedSession('lead', { complete: true, durable: true });
  const agent = scriptedSession('worker', { complete: true });
  const leader = await start('leader', 'lead-slot', lead);
  const worker = await start('worker', 'worker', agent);
  const peer = await start('worker', 'peer', scriptedSession('peer', { complete: true }));
  const task = app.core.createTask({ runId: run.id, spec: 'First card' });
  app.core.createTask({ runId: run.id, spec: 'Other card' });
  await app.roles.dispatch(leader, run.id);
  assert.ok(app.core.getDispatchContext(task.id));
  assert.ok(app.core.findActiveDispatchForAssignee(dispatchSessionAddress(address('peer'))));
  const cli = async (actor: unknown, verb: string, target: string, id: string, body: string, ...options: string[]) => {
    const output = await runCli([verb, target, body, '--id', id, ...options, '--json'], { mail: app.mail(actor) });
    const data = JSON.parse(String(output.stdout));
    assert.deepEqual(output, { stdout: JSON.stringify(data) + '\n', stderr: '', exitCode: data.error ? 1 : 0 });
    return data;
  };
  const seen = (id: string, type: string) => new Promise<void>(resolve => {
    const cleanup = app.core.events.subscribe(check);
    function check() {
      if (!app.core.events.read().some(event => event.objectId === id && event.type === type)) return;
      cleanup(); t.signal.removeEventListener('abort', cleanup); resolve();
    }
    t.signal.addEventListener('abort', cleanup, { once: true });
    check();
  });
  const send = (body = '原信') => cli(worker, 'send', 'lead-slot', 'sent', body);
  lead.start('busy');
  assert.equal((await send()).status, 'queued');
  await seen('sent', 'mail.accepted');
  assert.equal((await send()).status, 'accepted');
  const sent = lead.writes.find(write => write.input.includes('"messageId":"sent"'))!;
  lead.echo(sent.inputId, sent.input);
  await seen('sent', 'mail.received');
  assert.equal((await send()).status, 'consumed');
  lead.finish(sent.inputId);
  await seen('sent', 'turn.completed');
  lead.finish('busy');
  assert.equal((await send()).status, 'turn completed');
  assert.equal(lead.writes.filter(write => write.input.includes('"messageId":"sent"')).length, 1);
  assert.equal((await send('不同正文')).error.code, 'idempotency_conflict');
  assert.equal((await cli(worker, 'send', `run:${outside.id}`, 'outside', '不可投递')).error.code, 'mail_scope');
  app.core.insertMessage({ id: 'foreign', runId: outside.id, from: `run:${outside.id}`, to: `run:${outside.id}`, subject: '异 Run' });
  assert.equal((await cli(leader, 'reply', 'foreign', 'outside', '不可回复')).error.code, 'mail_scope');
  assert.equal((await cli(worker, 'ask', 'peer', 'other-card', '越权发问')).error.code, 'mail_scope');
  assert.equal((await cli({ ...worker }, 'send', 'lead-slot', 'forged', '未认证')).error.code, 'mail_scope');

  const ask = (...options: string[]) => cli(worker, 'ask', 'lead-slot', 'q', '请确认', ...options);
  const reply = (body = '已确认') => cli(leader, 'reply', 'q', 'answer', body);
  assert.equal((await ask('--wait-ms', '10')).wait.timedOut, true);
  assert.equal((await cli(peer, 'reply', 'q', 'wrong-answer', '越权答复')).error.code, 'mail_scope');
  const answered = await reply();
  assert.equal(answered.replyTo, 'q', JSON.stringify(answered));
  await seen('answer', 'turn.completed');
  const human = await runCli(['reply', 'q', '已确认', '--id', 'answer'], { mail: app.mail(leader) });
  assert.deepEqual(human, { stdout: '邮件 answer · turn completed\n', stderr: '', exitCode: 0 });
  assert.equal((await ask('--wait-ms', '100')).wait.deliveryStatus, 'consumed');
  assert.equal(agent.writes.filter(write => write.input.includes('"messageId":"answer"')).length, 1);
  assert.equal((await reply('不同答复')).error.code, 'answer_conflict');
  assert.equal((await cli(worker, 'ask', 'lead-slot', 'q', '不同问题')).error.code, 'idempotency_conflict');
  agent.start('busy');
  const waiting = cli(worker, 'ask', 'lead-slot', 'q2', '等待答复', '--wait-ms', '1000');
  await seen('q2', 'question.opened');
  assert.equal((await cli(leader, 'reply', 'q2', 'answer2', '等待者先取')).replyTo, 'q2');
  assert.equal((await waiting).wait.answer, '等待者先取');
  await seen('answer2', 'mail.consumed');
  agent.finish('busy');
  assert.equal((await cli(leader, 'reply', 'sent', 'ordinary', '普通回复')).replyTo, 'sent');
  await seen('ordinary', 'turn.completed');
  assert.equal(agent.writes.filter(write => write.input.includes('"messageId":"answer2"')).length, 0);
  const events = app.core.events.read();
  await app.shutdown();
  app = boot();
  assert.deepEqual(app.core.events.read(), events);
  const reopened = await start('leader', 'lead-slot', scriptedSession('lead', { complete: true }));
  assert.equal((await cli(reopened, 'reply', 'q', 'answer', '已确认')).status, 'turn completed');
  assert.equal(app.core.getMessageById('answer')?.reply_to, 'q');
});

function meteredRole(name: string, responses: (input: string) => number) {
  let input = 0, output = 0, cacheRead = 0;
  const role = scriptedSession(name, { write: ({ input: prompt, inputId }) => {
    setImmediate(() => {
      role.start(inputId);
      role.echo(inputId, prompt);
      for (let count = responses(prompt); count > 0; count--) {
        input += 20;
        cacheRead += 15;
        output += 5;
        role.kernel.frame({ type: 'thread/tokenUsage/updated',
          native: { tokenUsage: { last: { inputTokens: 20, outputTokens: 5 } } },
          events: [{ kind: 'usage', usage: { tokens: { input, output, cacheRead } } }] }, { spanId: inputId });
      }
      role.frame([{ kind: 'text_delta', phase: 'final_answer', messageId: inputId, text: 'Verified the signed fixture manifest.' }], inputId);
      role.finish(inputId);
    });
  } });
  return role;
}

for (const verdict of ['pass', 'reject']) test('app research RPC replays the full delivery chain · ' + verdict, { timeout: 8000 }, async t => {
  const workspace = realpathSync(mkdtempSync('/tmp/loom-replay-'));
  const target = join(workspace, 'target'), authoring = join(workspace, 'cards');
  const evidenceRoot = join(workspace, 'evidence'), candidates = join(workspace, 'candidates');
  const report = join(workspace, 'RESEARCH.md'), gateReport = join(workspace, 'AUDIT.md'), gateTaskId = 'REVIEW';
  for (const dir of [target, authoring, evidenceRoot, candidates]) mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: target, env: {}, encoding: 'utf8' }).trim();
  git('init', '-q', '--template=', '--initial-branch=fixture');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  const base = git('rev-parse', 'HEAD'), history = openHist(':memory:'), { cube, open } = fakeCube(history);
  const errors: unknown[] = [], superNotices: string[] = [], log: { event: string; evidence: unknown }[] = [];
  const app = createLoomApp({ project, approval, currentCharterSha256, history, cube,
    workerCheckout: actor => ({ cwd: target, writePaths: [join(evidenceRoot, actor.id)] }),
    delivery: { db: ':memory:', onError: error => errors.push(error) },
    oa: { directory: workspace, sender: address('app'), cards: {}, incidents: {} },
    usageProviders: { leader: { vendor: 'Fixture-A', rates: { input: 2, cacheRead: 0.1, output: 10 } },
      auditor: { vendor: 'Fixture-B' } },
    decisions: { autoResolveDefaults: verdict === 'reject' },
    notifySuper: intent => { superNotices.push(intent.id); },
  });
  t.after(async () => { try { await app.close(); } finally { history.close(); rmSync(workspace, { recursive: true, force: true }); } });
  const { id: runId } = app.core.createRun({ objective: 'Research the signed fixtures' });
  const { id: reviewRun } = app.core.createRun({ objective: 'Review the signed fixtures' });
  const leader = meteredRole('research-leader', input => input.includes('fixture-goal') ? 11 : input.includes('pilot-receipt:') ? 6 : 1);
  const auditor = meteredRole('research-auditor', () => 1);
  const bindings = new Map<string, Awaited<ReturnType<typeof app.roles.start>>>();
  const inboxes = new Map([['auditor', { directory: 'fixture-auditor-rpc' }]]);
  for (const [role, agent] of [['auditor', auditor], ['leader', leader]] as const) {
    bindings.set(role, await app.roles.start({ id: role, role, runId: role === 'auditor' ? reviewRun : runId }, () => open(agent)));
  }
  const roleAddress = (id: string) => dispatchSessionAddress(bindings.get(id)!.key);
  app.core.bindRun({ runId: reviewRun, coordinatorOrcaSessionId: roleAddress('auditor') });
  const mail = (input: Omit<Parameters<typeof app.core.insertMessage>[0], 'runId' | 'from'> & { runId?: string; from?: string }) =>
    app.core.insertMessage({ runId, from: 'fixture-app', ...input });
  const snapshot = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
  const record = (event: string, evidence: unknown) => log.push({ event, evidence });
  const source = { kind: 'delivery', id: 'fixture-goal' };
  const extracts: unknown[] = [];
  const memory = createResearchMemory({ workspace, storageDir: join(workspace, 'memory'), project, app, history, log: record,
    limits: { memoryTokens: 12_000, memoryCalls: 5 }, provider: { model: 'fixture', async extract(request: unknown) {
      extracts.push(request);
      return { proposals: [
        { id: 'manifest-fixture', action: 'add', scope: 'project', source, title: 'Signed fixture manifests',
          body: 'Why: Signed manifests preserve fixture evidence.\nHow to apply: Verify the signed manifest before each review.' },
        { id: 'digest-fixture', action: 'add', scope: 'project', source, title: 'Record fixture digests',
          body: 'Why: Digests preserve receipts.\nHow to apply: Record the fixture digest in the review report.' },
      ] };
    } },
  });
  let passed = 0;
  const rpc = researchRpc({ app, runId, reviewRun, workspace, target, base, authoring, auditAuthoring: authoring, evidenceRoot, report, candidates, gateReport, gateTaskId,
    bindings, inboxes, cli: (directory: string) => directory, log: record, safeError: String, snapshot, mail, roleAddress, memory,
    async startWorker(task: { id: string; run_id: string }) {
      const worker = scriptedSession(task.id, { complete: true });
      bindings.set(task.id, await app.roles.start({ id: task.id, role: 'worker', runId: task.run_id }, () => open(worker)));
    },
    onPass() { passed++; },
  });
  const tested = new Map<string, Set<string>>(), id = 'CARD-1';
  const invoke = async (role: 'leader' | 'auditor' | 'worker', ...args: string[]) => {
    const output = await rpc.execute(role === 'worker' ? (args[2] ?? id) : role, role, args);
    assert.equal(output.exitCode, 0, String(output.stdout || output.stderr));
    const commands = tested.get(role) ?? new Set();
    commands.add(args[0] === 'status' ? 'status' : args.slice(0, 2).join(' '));
    tested.set(role, commands);
    return JSON.parse(String(output.stdout));
  };
  const delivered = async (messageId: string) => {
    for (let i = 0; i < 100; i++) {
      const events = app.core.events.read(0, 500).filter(event => event.objectId === messageId);
      if (events.some(event => event.type === 'turn.completed')) {
        assert.ok(events.some(event => event.type === 'mail.received'), messageId);
        return;
      }
      await delay(10);
    }
    assert.fail('Missing completed delivery ' + messageId);
  };
  mail({ id: source.id, from: 'user', to: 'run:' + runId, subject: 'Research objective',
    body: 'Verify the signed manifest and record the fixture digest.', type: 'status' });
  await delivered(source.id);
  const usage = app.usage();
  const first = usage.turns.find(turn => turn.role === 'leader')!;
  assert.deepEqual([first.vendor, first.uncachedInput, first.output, first.equivalentUsd],
    ['Fixture-A', 55, 55, (55 * 2 + 165 * 0.1 + 55 * 10) / 1_000_000]);
  assert.equal(first.warning?.purpose, 'first-dispatch');
  assert.match((await runCli(['status'], app.readPorts, { stderr: { isTTY: true } })).stderr, /\x1b\[33m.*首派前/);
  await memory.tick();
  const out = join(evidenceRoot, id), face = join(authoring, id + '.json');
  const spec = JSON.stringify({ ...JSON.parse(cardTemplate(out)), prerequisites: '通过首检' });
  writeFileSync(face, spec);
  const card = await invoke('leader', 'card', 'start', id, '--cwd', target, '--base', base, '--path', face, '--write-path', out, '--spec', spec, '--json');
  for (let i = 0; i < 100 && app.core.getDispatchContext(id)?.status === 'pending'; i++) {
    await app.coordinator.tick(runId, id);
    await delay(5);
  }
  assert.equal(app.core.getDispatchContext(id)?.status, 'dispatched');
  assert.equal((await invoke('worker', 'card', 'check', id, '--json')).checked, true);
  await invoke('worker', 'card', 'show', id, '--json');
  writeFileSync(join(out, 'evidence.log'), 'Signed fixture checked.');
  const receipt = 'DONE CARD-1\nSigned fixture checked.\nLeftovers & deviations: none';
  const done = await invoke('worker', 'card', 'report', id, '--dispatch', card.dispatchId, '--receipt', receipt, '--json');
  assert.equal(done.state, 'review');
  await delivered('pilot-receipt:' + card.dispatchId + ':' + snapshot(receipt).slice(0, 12));
  assert.ok(app.usage().turns.some(turn => turn.warning?.purpose === 'review' && turn.requests === 6));
  assert.equal((await invoke('leader', 'card', 'show', id, '--json')).receipt, receipt);
  await invoke('leader', 'card', 'accept', id, '--json');
  for (const role of ['leader', 'worker', 'auditor'] as const) await invoke(role, 'status', '--json');
  assert.throws(() => rpc.execute(id, 'worker', ['gate', 'pack']), /权限/);
  assert.throws(() => rpc.execute('leader', 'leader', ['mem', 'approve', 'foreign']), /权限/);
  writeFileSync(report, '[证据](evidence/CARD-1/evidence.log)\n');
  for (const name of ['A', 'B', 'C']) writeFileSync(join(candidates, name + '.md'), '[证据](../evidence/CARD-1/evidence.log)\n');
  const gate = await invoke('leader', 'gate', 'pack');
  assert.equal((await invoke('leader', 'gate', 'pack')).id, gate.id);
  await delivered(gate.id);
  assert.equal(auditor.writes.filter(write => write.input.includes(gate.id)).length, 1);
  assert.match(auditor.writes[0].input, /gate-judgment/);
  assert.match(auditor.writes[0].input, /mem list/);
  writeFileSync(gateReport, 'Fixture review complete.');
  await assert.rejects(rpc.execute('auditor', 'auditor', ['gate', 'pass', gate.id]), /审计 Worker 卡全部验收/);
  const auditId = 'AUDIT-1', auditOut = join(evidenceRoot, auditId), auditFace = join(authoring, auditId + '.json');
  const auditSpec = JSON.stringify({ ...JSON.parse(cardTemplate(auditOut)), prerequisites: '通过首检' });
  writeFileSync(auditFace, auditSpec);
  const auditCard = await invoke('auditor', 'card', 'start', auditId, '--cwd', target, '--base', base, '--path', auditFace,
    '--write-path', auditOut, '--spec', auditSpec, '--json');
  await invoke('worker', 'card', 'check', auditId, '--json');
  writeFileSync(join(auditOut, 'evidence.log'), 'Independently verified.');
  await invoke('worker', 'card', 'report', auditId, '--dispatch', auditCard.dispatchId, '--receipt',
    `DONE ${auditId}\nIndependent evidence checked.\nLeftovers & deviations: none`, '--json');
  await invoke('auditor', 'card', 'show', auditId, '--json');
  await invoke('auditor', 'card', 'accept', auditId, '--json');
  assert.equal((await invoke('auditor', 'gate', verdict, gate.id)).status, verdict);
  await delivered('pilot-gate-result:' + gate.id);
  await memory.tick();
  assert.ok(extracts.length >= 2, JSON.stringify(log));
  assert.equal(passed, verdict === 'pass' ? 1 : 0);
  assert.equal(app.core.getGate(gate.id)?.status, 'resolved');
  for (const role of ['leader', 'auditor'] as const) {
    const memoryItem = (await invoke(role, 'mem', 'write', 'Fixture convention', 'Always retain the fixture receipt.', report)).item;
    assert.equal((await invoke(role, 'mem', 'show', memoryItem.id)).item.id, memoryItem.id);
    assert.ok((await invoke(role, 'mem', 'search', 'Fixture')).rows.length);
    await invoke(role, 'mem', 'index');
  }
  const proposals = (await invoke('auditor', 'mem', 'list')).proposals;
  assert.deepEqual(proposals.map((proposal: { id: string }) => proposal.id).sort(), ['digest-fixture', 'manifest-fixture']);
  await invoke('auditor', 'mem', 'approve', 'manifest-fixture');
  await invoke('auditor', 'mem', 'reject', 'digest-fixture', 'Duplicate');
  assert.match(JSON.stringify(await invoke('leader', 'mem', 'search', 'Signed fixture')), /Signed fixture manifests/);
  assert.match(await memory.startup({ id: 'fresh-leader', role: 'leader' }), /Signed fixture manifests/);
  const decision = await invoke('leader', 'decision', 'request', 'Review another part?', 'No');
  assert.equal(decision.state, verdict === 'pass' ? 'open' : 'done');
  assert.equal(log.filter(row => row.event === 'user.proxy').length, verdict === 'pass' ? 0 : 1);
  assert.deepEqual(superNotices, []);
  assert.deepEqual(app.oa!.incidents!.list(), []);
  assert.deepEqual(errors, []);
  for (const role of ['leader', 'auditor', 'worker'] as const) {
    const otherGate = verdict === 'pass' ? 'gate reject' : 'gate pass';
    assert.deepEqual([...tested.get(role)!].sort(), rpc.commands(role).filter((command: string) => command !== otherGate).sort());
  }
  await memory.close();
});

test('OA sends business timeouts to Leader then Auditor, and stalled delivery or Worker exit to operations', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-routes-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: dir, env: {}, encoding: 'utf8' }).trim();
  git('init', '-q', '--template=', '--initial-branch=fixture');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  const history = openHist(':memory:'), { cube, open } = fakeCube(history);
  const superNotices: string[] = [], userNotices: string[] = [];
  const app = createLoomApp({ project, approval, currentCharterSha256, history, cube, delivery: { db: ':memory:' },
    oa: { directory: dir, sender: address('app'), cards: { reviewMs: 10 }, incidents: {
      notifyDeliveryAfter: 100, confirmAfter: 30, finalNotifier: intent => { userNotices.push(intent.id); },
    } },
    businessAuditor: 'auditor',
    workerCheckout: () => ({ cwd: dir, writePaths: [dir] }),
    notifySuper: intent => { superNotices.push(intent.id); },
  });
  t.after(async () => { try { await app.close(); } finally { history.close(); rmSync(dir, { recursive: true, force: true }); } });
  const { id: runId } = app.core.createRun({ objective: 'Incident fixture' });
  const { id: auditRunId } = app.core.createRun({ objective: 'Independent audit fixture' });
  const leader = meteredRole('leader-route', () => 6);
  const auditor = meteredRole('auditor-route', () => 6);
  const observer = meteredRole('observer-route', () => 6);
  const worker = scriptedSession('worker-route', { complete: true });
  const lead = await app.roles.start({ id: 'leader', role: 'leader', runId }, () => open(leader));
  await app.roles.start({ id: 'observer', role: 'auditor', runId }, () => open(observer));
  const review = await app.roles.start({ id: 'auditor', role: 'auditor', runId: auditRunId }, () => open(auditor));
  const builder = await app.roles.start({ id: 'worker', role: 'worker', runId }, () => open(worker));
  const id = 'STALLED-CARD', card = app.cards(lead), report = app.cards(builder);
  const issued = await card('start', { id, cwd: dir, base: git('rev-parse', 'HEAD'), path: join(dir, 'card.json'),
    'write-path': [dir], spec: cardTemplate(dir) });
  const dispatch = issued.dispatchId!;
  assert.ok((await report('check', { id })).checked);
  const done = await report('report', { id, dispatch, receipt: 'DONE STALLED-CARD\nEvidence verified.\nLeftovers & deviations: none' });
  assert.equal(done.state, 'review');

  const until = async (condition: () => boolean, context: string) => {
    for (let attempts = 0; attempts < 100; attempts++) {
      if (condition()) return;
      await delay(10);
    }
    assert.fail(context);
  };
  const oa = app.oa!;
  await until(() => userNotices.length === 1, 'business timeout did not reach the user');
  const reviewIncident = oa.incidents!.list().find(item => item.kind === 'todo-overdue')!;
  assert.equal(oa.show(reviewIncident.subject)?.type, 'card-review');
  assert.deepEqual(reviewIncident.route, [address(lead.key.nativeId), address(review.key.nativeId), 'user']);
  assert.equal(leader.writes.length, 1);
  assert.equal(auditor.writes.length, 1);
  assert.equal(observer.writes.length, 0);
  assert.equal(superNotices.length, 0);
  await card('accept', { id });
  const deliveryId = 'stalled-receipt';
  const attempt = { eventId: 'fixture-mail-queued', type: 'mail.queued', objectId: deliveryId, runId, at: Date.now(),
    attemptId: 'fixture-attempt', openId: lead.key.openId, from: address(builder.key.nativeId), to: address(lead.key.nativeId),
    dispatchId: dispatch, taskId: id } as const;
  app.core.transaction(() => {
    app.core.events.append(attempt);
    app.core.events.append({ ...attempt, eventId: 'fixture-mail-stalled', type: 'mail.stalled', reason: 'safe retry exhausted' });
  });
  await until(() => superNotices.length === 1, 'delivery fault was not routed to operations');
  worker.kernel.processExited(1, 'fixture Worker exited');
  await until(() => superNotices.length === 2 && userNotices.length === 3, 'exit or delivery fallback was not routed');
  const faults = oa.incidents!.list().filter(item => item.kind !== 'todo-overdue');
  assert.deepEqual(faults.map(item => item.kind).sort(), ['delivery-failed', 'exited']);
  for (const incident of faults) for (const notice of incident.notices.filter(notice => typeof notice.recipient !== 'string')) {
    assert.equal(app.core.getMessageById(notice.id)?.delivery_contract, 'audit_only');
  }
  assert.deepEqual([leader.writes.length, auditor.writes.length, worker.writes.length], [1, 1, 1]);
  assert.deepEqual(new Set(superNotices).size, 2);
  assert.equal(app.usage().turns.filter(turn => turn.warning?.purpose === 'incident').length, 2);
});
