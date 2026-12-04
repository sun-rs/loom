import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ackCurrent } from './orch-ack.mjs';
import { budgetStatus } from './budget.mjs';
import { createOrchestrator, dispatchSessionAddress } from '../../packages/orch/src/index.ts';
import { assert, check, log, join, delay, codexHost, preflight, cubeRuntimes,
  openHist, createCubeState, until, nativeTurns, nativeRecords, latestSeq, turnEnded, replayState, safeError } from './common.mjs';

const script = fileURLToPath(import.meta.url);
const [mode, baseArg, directoryArg, roundArg] = process.argv.slice(2);
const runtimeId = 'codex-hosted';
const address = nativeId => ({ runtime: runtimeId, nativeId });
const threadsFile = directory => join(directory, 'manifest.json');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const persistent = object => JSON.parse(JSON.stringify(object));
const save = (path, object) => writeFileSync(path, JSON.stringify(object, null, 2), { mode: 0o600 });
const bridgePids = () => execFileSync('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
  .map(row => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row))
  .filter(match => match && Number(match[2]) === process.pid && /\/codex-hosted\/src\/bridge\.ts(?:\s|$)/.test(match[3]))
  .map(match => Number(match[1]));

function startChild(args) {
  return spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
}
function phase(base, directory, round, part) {
  return once(startChild([part, base, directory, String(round)]), 'exit');
}
function messageEvents(db, id) {
  return db.events.read(0, 1000).filter(row => row.objectId === id);
}
function taskEvents(db, id) {
  return db.events.read(0, 1000).filter(row => row.taskId === id);
}
function eventFrom(db, id, type) {
  return messageEvents(db, id).find(row => row.type === type);
}
const final = completion => completion.evidence?.finalAnswer?.trim();

async function openSessions(host, cube, orch, ids) {
  const runtime = cube.require(runtimeId);
  const installation = await runtime.installation();
  const agents = {};
  for (const [role, thread] of Object.entries(ids)) {
    const before = new Set(bridgePids());
    const session = await runtime.session(installation, { cwd: host.cwd, resume: thread });
    const key = address(thread);
    const resolved = orch.sessions.resolveTarget(key);
    assert.equal(resolved.kind, 'live');
    const evidence = orch.sessions.bind(resolved.target);
    assert.ok(evidence);
    const added = bridgePids().filter(pid => !before.has(pid));
    assert.equal(added.length, 1, 'one dedicated OAR bridge per real session');
    agents[role] = { role, key, session, evidence, bridgePid: added[0] };
    log('orch.session', { role, nativeId: thread, openId: evidence.key.openId, hostPid: process.pid, bridgePid: added[0],
      durableQueue: session.capabilities.queue.durable });
  }
  return agents;
}
function verifyPath(db, id, expected) {
  const rows = messageEvents(db, id);
  for (const type of ['mail.queued', 'mail.accepted', 'mail.received', 'turn.started', 'turn.completed']) {
    assert.equal(rows.filter(row => row.type === type).length, 1, id + ' ' + type);
  }
  assert.equal(db.getMessageById(id).read, 1);
  assert.ok(rows.filter(row => row.type === 'mail.consumed').length <= 1);
  const end = rows.find(row => row.type === 'turn.completed');
  assert.equal(end.status, 'completed');
  if (expected !== undefined) assert.equal(final(end), expected);
  assert.equal(new Set(rows.filter(row => row.attemptId).map(row => row.attemptId)).size, 1);
  return end;
}
async function awaitMail(db, id, expected) {
  await until('structured mail completed ' + id, () =>
    eventFrom(db, id, 'turn.completed') && db.getMessageById(id)?.read === 1, 30000);
  return verifyPath(db, id, expected);
}
function countNative(turns, needle) {
  return turns.flatMap(turn => turn.items).filter(item => item.type === 'userMessage' &&
    (needle === undefined || item.content?.some(part => part.type === 'text' && part.text.includes(needle)))).length;
}
async function assertNativeCounts(host, coord, worker, task, ask, reply, delivery) {
  const [ownerTurns, workerTurns] = await Promise.all([nativeTurns(host, coord.key.nativeId), nativeTurns(host, worker.key.nativeId)]);
  const native = {
    dispatch: countNative(workerTurns, '"taskId":"' + task.id + '"'),
    ask: countNative(ownerTurns, '"messageId":"' + ask.id + '"'),
    reply: countNative(workerTurns, '"messageId":"' + reply.id + '"'),
    delivery: countNative(ownerTurns, '"messageId":"' + delivery.id + '"'),
  };
  assert.deepEqual(native, { dispatch: 1, ask: 1, reply: 1, delivery: 1 });
  return native;
}
async function carryTask({ host, orch, run, task, cardId, worker, coord, token, before }) {
  const { core: db, oa, coordinator } = orch;
  const started = performance.now();
  const dispatch = await until('dispatch ' + task.id, () => {
    const found = db.getDispatchContext(task.id);
    return found?.status === 'dispatched' && found;
  }, 15000);
  assert.equal(dispatch.assignee_handle, dispatchSessionAddress(worker.key));
  assert.equal(oa.cards.show(cardId).state, 'active');
  const finished = await turnEnded(worker.session, before);
  assert.equal(finished.body.native.turn.status, 'completed');
  const draft = nativeRecords(worker.session, 'item/completed', before).map(row => row.body.native.item);
  const askText = draft.findLast(item => item.type === 'agentMessage' && item.phase === 'final_answer')?.text.trim();
  assert.equal(askText, '只回复 READY-' + token);
  const ask = db.createQuestion({ runId: run.id, dispatchId: dispatch.id, askerHandle: dispatch.assignee_handle,
    consumerGeneration: dispatch.consumer_generation, question: askText }).message;
  log('orch.ask', { taskId: task.id, dispatchId: dispatch.id, ask: ask.id, nativeTurn: finished.body.native.turn.id });
  const askEnd = await awaitMail(db, ask.id, 'READY-' + token);
  const args = { runId: run.id, consumerGeneration: run.consumer_generation, messageId: ask.id, body: final(askEnd) };
  const replyResult = db.answerQuestion(args);
  assert.equal(db.answerQuestion(args).message.id, replyResult.message.id);
  assert.equal(replyResult.message.reply_to, ask.id);
  const replyEnd = await awaitMail(db, replyResult.message.id, 'SHIP-' + token);
  const artifact = final(replyEnd);
  const deliveryId = 'live-delivery-' + dispatch.id;
  const deliverySpec = { id: deliveryId, runId: run.id, from: 'dispatch:' + dispatch.id, to: 'run:' + run.id,
    subject: 'Worker delivery', body: artifact, type: 'worker_done', senderDispatchId: dispatch.id };
  const delivery = db.insertMessage(deliverySpec);
  assert.equal(db.insertMessage(deliverySpec).id, delivery.id);
  assert.equal(delivery.body, 'SHIP-' + token);
  await awaitMail(db, delivery.id);
  const report = { taskId: task.id, dispatchId: dispatch.id, callerEvidence: worker.evidence, outcome: 'succeeded', result: artifact };
  assert.deepEqual(db.settleWorkerReport(report), { action: 'settled', outcome: 'succeeded', duplicate: false });
  assert.deepEqual(db.settleWorkerReport(report), { action: 'settled', outcome: 'succeeded', duplicate: true });
  assert.equal(db.getTask(task.id).status, 'completed');
  assert.equal(db.getTask(task.id).result, artifact);
  assert.equal(oa.cards.show(cardId).state, 'review');
  assert.equal(taskEvents(db, task.id).filter(event => event.type === 'dispatch.settled' && event.status === 'completed').length, 1);
  const native = await assertNativeCounts(host, coord, worker, task, ask, replyResult.message, delivery);
  const evidence = { taskId: task.id, dispatchId: dispatch.id, ask: ask.id, reply: replyResult.message.id,
    delivery: delivery.id, final: artifact, replyFinalCursor: replyEnd.cursor, native,
    card: oa.cards.show(cardId).state, ms: Math.round(performance.now() - started) };
  log('orch.task-complete', evidence);
  return evidence;
}

async function fault({ orch, history, agent, coord, survivor, run, task, host, cardId, nativeStart }) {
  const { core: db, coordinator, oa } = orch;
  const state = createCubeState(history);
  await state.ready;
  const dispatch = db.getDispatchContext(task.id);
  let killed;
  try {
    assert.equal(dispatch.status, 'dispatched');
    assert.equal(dispatch.assignee_handle, dispatchSessionAddress(agent.key));
    assert.equal(dispatch.process_incarnation, agent.evidence.key.openId);
    assert.notEqual(agent.bridgePid, 26721);
    assert.ok(bridgePids().includes(agent.bridgePid));
    const backend = await host.health();
    assert.notEqual(agent.bridgePid, backend.backendPid);
    assert.notEqual(agent.bridgePid, backend.pid);
    const turn = nativeStart.body.native.turn;
    assert.equal(turn.status, 'inProgress');
    assert.ok(!nativeRecords(agent.session, 'turn/completed').some(record => record.body.native.turn.id === turn.id));
    killed = Date.now();
    process.kill(agent.bridgePid, 'SIGKILL');
    const row = await until('killed worker state', () => {
      const current = state.get(agent.key);
      return current?.openId === dispatch.process_incarnation && current.status === 'exited' && current;
    }, 15000);
    assert.match(row.lastError.reason, /SIGKILL/);
    log('orch.kill', { killedPid: agent.bridgePid, sharedBackendPid: backend.backendPid, state: row.status,
      turnId: turn.id, oldOpenId: dispatch.process_incarnation, stateOpenId: row.openId, dispatchId: dispatch.id,
      cursor: row.nativeFault.cursor, reason: row.lastError.reason, exitMs: Date.now() - killed });
    assert.equal((await host.health()).backendPid, backend.backendPid);
    await coordinator.tick(run.id);
    const failed = db.getDispatchContextById(dispatch.id);
    assert.equal(failed.status, 'failed');
    assert.equal(db.getTask(task.id).status, 'ready');
    assert.equal(oa.cards.show(cardId).state, 'open');
    const readyMs = Date.now() - killed;
    log('orch.fault-ready', { taskId: task.id, dispatchId: dispatch.id, readyMs });
    const seen = await ackCurrent(oa, row, dispatch, coord.key, survivor.key, killed);
    for (const item of seen) {
      const noticeRow = db.getMessageById(item.noticeId);
      assert.equal(noticeRow.to_handle, 'run:oa:' + dispatchSessionAddress(coord.key));
      const delivery = await awaitMail(db, item.noticeId);
      item.attemptId = delivery.attemptId;
      item.nativeWrites = countNative(await nativeTurns(host, coord.key.nativeId), '"messageId":"' + item.noticeId + '"');
      assert.equal(item.nativeWrites, 1);
    }
    assert.deepEqual(oa.incidents.list().map(item => item.kind).sort(), ['dispatch-failed', 'exited']);
    log('orch.incident-ack', { incidents: seen, dispatchStatus: failed.status, readyMs, ms: Date.now() - killed });
    return { dispatchId: dispatch.id, incidents: seen, killed, readyMs, ms: Date.now() - killed };
  } catch (error) {
    log('orch.fault-snapshot', { reason: safeError(error), killed, dispatchId: dispatch?.id,
      dispatchStatus: dispatch && db.getDispatchContextById(dispatch.id)?.status, taskStatus: db.getTask(task.id)?.status,
      incidents: oa.incidents.list().map(item => ({ id: item.id, kind: item.kind, subject: item.subject, state: item.state,
        evidence: item.evidence, tier: item.tier, notices: item.notices.map(notice => ({ ...notice,
          events: messageEvents(db, notice.id).map(event => event.type) })) })),
      todos: oa.list().items.map(item => ({ type: item.type, pausedReason: item.pausedReason })) });
    throw error;
  } finally { await state.close(); }
}

function snapshot(orch, run, meta) {
  const { core: db, oa } = orch;
  const events = db.events.read(0, 1000);
  assert.equal(new Set(events.map(event => event.eventId)).size, events.length);
  const data = { events, runId: run.id, tasks: meta.tasks.map(id => db.getTask(id)),
    cards: meta.cards.map(id => oa.cards.show(id)), todos: oa.list(), todoHistory: oa.history(),
    incidents: oa.incidents.list() };
  save(join(directoryArg, 'snapshot-' + mode + '.json'), data);
  return persistent(data);
}

async function checkFaultRestart({ host, orch, meta, run, agents }) {
  const { core: db, oa } = orch;
  const before = read(join(directoryArg, 'snapshot-phase2.json'));
  const deadline = Math.max(...meta.fault.incidents.map(incident => incident.confirmBy));
  await delay(Math.max(0, deadline + 1500 - Date.now()));
  const after = snapshot(orch, run, meta);
  assert.deepEqual(after, before);
  for (const incident of after.incidents) {
    assert.equal(incident.state, 'confirmed');
    assert.equal(incident.tier, 0);
    assert.equal(incident.notices.length, 1);
  }
  assert.equal(db.getDispatchContextById(meta.fault.dispatchId).status, 'failed');
  assert.equal(after.tasks[1].status, 'ready');
  assert.equal(after.cards[1].state, 'open');
  const [coord, survivor] = await Promise.all([
    nativeTurns(host, agents.coord.key.nativeId),
    nativeTurns(host, agents.workerA.key.nativeId),
  ]);
  const firstNotices = countNative(coord, '"messageId":"agent-reminders:incident:');
  const escalatedNativeWrites = countNative(survivor, '"messageId":"agent-reminders:incident:');
  assert.equal(firstNotices, 2);
  assert.equal(escalatedNativeWrites, 0);
  log('orch.fault-restarted', { oldHostPid: meta.faultHostPid, hostPid: process.pid, runId: run.id,
    cardStates: after.cards.map(card => card.state), taskStates: after.tasks.map(task => task.status),
    openTodos: after.todos.count, doneTodos: after.todoHistory.count, firstNotices, escalations: 0,
    escalatedNativeWrites, confirmationDeadline: deadline, checkedAt: Date.now() });
}

async function runPhase() {
  const round = Number(roundArg);
  const first = mode === 'phase1';
  const host = codexHost(baseArg, 'orch');
  const meta = read(threadsFile(directoryArg));
  const health = await host.health();
  assert.equal(health?.backendPid, meta.backendPid);
  assert.ok(budgetStatus().supervisors.includes(health.pid));
  const history = openHist(join(directoryArg, 'hist.sqlite'));
  const cube = cubeRuntimes({ codex: host, history });
  const state = createCubeState(history);
  await state.ready;
  const postFault = mode === 'phase3';
  let eligible = new Set(first ? [meta.threads.workerA] : postFault ? [] : [meta.threads.workerB]);
  const owner = address(meta.threads.coord);
  const errors = [];
  const onError = error => { const reason = safeError(error); errors.push(reason); log('orch.internal-error', { reason }); };
  const orch = createOrchestrator({
    cube, history, delivery: { db: join(directoryArg, 'orch.sqlite'), retryMs: 200,
      confirmMs: 12000, transportTimeoutMs: 13000, onError,
      scheduling: { maxConcurrent: 1, permitsWorker: (_, key) => eligible.has(key.nativeId),
        releaseWorker: async dispatch => { log('orch.release', { id: dispatch.id }); } } },
    oa: { directory: directoryArg, sender: owner, cards: { reviewMs: 300000 }, repeatMs: [],
      onError, resultMs: 300000, queueMs: 300000, workingMs: 300000,
      incidents: { ownerFor: () => owner, escalation: () => [address(meta.threads.workerA)], notifyDeliveryAfter: 30000, confirmAfter: 20000 } },
  });
  const { core: db, oa, coordinator } = orch;
  let agents;
  try {
    if (first) {
      const run = db.createRun({ objective: 'Cube Orch live ' + round, coordinatorHandle: dispatchSessionAddress(owner) });
      const spec = token => '只回复“只回复 READY-' + token + '”。收到回信后只回复 SHIP-' + token + '。不使用工具。';
      const one = db.createTask({ runId: run.id, spec: spec(round + 'A') });
      const secondSpec = round === 4 ? '请逐行从 1 数到 5000。不要使用工具。' : spec(round + 'B');
      const two = db.createTask({ runId: run.id, spec: secondSpec, deps: [one.id] });
      meta.runId = run.id;
      meta.tasks = [one.id, two.id];
      meta.cards = ['LIVE-' + round + '-A', 'LIVE-' + round + '-B'];
      meta.previousHostPid = process.pid;
      for (let i = 0; i < 2; i++) oa.cards.add({ id: meta.cards[i], taskId: meta.tasks[i], owner,
        title: 'Live task ' + (i + 1), taskPath: 'tasks/' + meta.cards[i] + '.md' });
      save(threadsFile(directoryArg), meta);
      agents = await openSessions(host, cube, orch, meta.threads);
      const before = latestSeq(agents.workerA.session);
      assert.equal(db.getTask(two.id).status, 'pending');
      await coordinator.tick(run.id);
      assert.equal(db.getDispatchContext(two.id), undefined);
      assert.equal(oa.cards.show(meta.cards[1]).state, 'open');
      assert.equal(nativeRecords(agents.workerB.session, 'turn/started').length, 0);
      meta.one = await carryTask({ host, orch, run, task: one, cardId: meta.cards[0], worker: agents.workerA,
        coord: agents.coord, token: round + 'A', before });
      assert.equal(db.getTask(two.id).status, 'ready');
      assert.equal(db.getDispatchContext(two.id), undefined);
      const todo = oa.add({ owner, subject: '核对任务卡 ' + meta.cards[0], delayMs: 300000 });
      assert.equal(oa.show(todo.id).status, 'open');
      meta.todo = todo.id;
      assert.equal(errors.length, 0);
      save(threadsFile(directoryArg), meta);
      snapshot(orch, run, meta);
      log('orch.restart-checkpoint', { round, oldHostPid: process.pid, runId: run.id, card: 'review', dependent: 'ready',
        backendPid: (await host.health()).backendPid });
    } else if (postFault) {
      assert.equal(round, 4);
      assert.notEqual(process.pid, meta.faultHostPid);
      const run = db.getRun(meta.runId);
      assert.ok(run);
      agents = await openSessions(host, cube, orch, { coord: meta.threads.coord, workerA: meta.threads.workerA });
      await checkFaultRestart({ host, orch, meta, run, agents });
      assert.deepEqual(errors, []);
    } else {
      const run = db.getRun(meta.runId);
      assert.ok(run);
      assert.notEqual(process.pid, meta.previousHostPid);
      assert.equal(db.getTask(meta.tasks[0]).status, 'completed');
      assert.equal(db.getTask(meta.tasks[1]).status, 'ready');
      assert.equal(oa.cards.show(meta.cards[0]).state, 'review');
      const checkpoint = read(join(directoryArg, 'snapshot-phase1.json'));
      assert.deepEqual(persistent(meta.tasks.map(id => db.getTask(id))), checkpoint.tasks);
      assert.deepEqual(persistent(meta.cards.map(id => oa.cards.show(id))), checkpoint.cards);
      assert.deepEqual(persistent(oa.list()), checkpoint.todos);
      agents = await openSessions(host, cube, orch, meta.threads);
      assert.equal(oa.show(meta.todo).status, 'open');
      assert.equal(oa.cards.close(meta.cards[0], 'accepted', owner).state, 'closed');
      assert.equal(oa.done(meta.todo, '任务卡验收').status, 'done');
      const two = db.getTask(meta.tasks[1]);
      const before = latestSeq(agents.workerB.session);
      await coordinator.tick(run.id);
      if (round === 4) {
        const nativeStart = await until('worker B native start before SIGKILL', () =>
          nativeRecords(agents.workerB.session, 'turn/started', before)[0]);
        eligible = new Set();
        meta.fault = await fault({ orch, history, host, agent: agents.workerB, coord: agents.coord,
          survivor: agents.workerA, run, task: two, cardId: meta.cards[1], nativeStart });
        meta.faultHostPid = process.pid;
        assert.deepEqual(errors, []);
        save(threadsFile(directoryArg), meta);
        snapshot(orch, run, meta);
        return;
      }
      meta.two = await carryTask({ host, orch, run, task: two, cardId: meta.cards[1], worker: agents.workerB,
        coord: agents.coord, token: round + 'B', before });
      assert.equal(oa.cards.close(meta.cards[1], 'accepted', owner).state, 'closed');
      assert.equal(await coordinator.tick(run.id), 'all-done');
      assert.equal(db.getTask(meta.tasks[0]).result, meta.one.final);
      assert.equal(db.getTask(meta.tasks[1]).result, meta.two.final);
      await until('OA consistent after review', () => oa.list().count === 0, 3000);
      const coordinatorTurns = await nativeTurns(host, owner.nativeId);
      const incidentNativeWrites = countNative(coordinatorTurns, '"messageId":"agent-reminders:incident:');
      const coordinatorNativeWrites = countNative(coordinatorTurns);
      const allIncidents = oa.incidents.list();
      for (const runTask of [meta.one, meta.two]) {
        for (const id of [runTask.ask, runTask.reply, runTask.delivery]) verifyPath(db, id);
      }
      assert.equal(errors.length, 0);
      const completed = snapshot(orch, run, meta);
      assert.deepEqual(completed.cards.map(card => [card.state, card.closeReason]), [['closed', 'accepted'], ['closed', 'accepted']]);
      save(threadsFile(directoryArg), meta);
      log('orch.completed', { round, runId: run.id, hostPid: process.pid, previousHostPid: meta.previousHostPid,
        backendPid: (await host.health()).backendPid, cards: meta.cards.map(id => oa.cards.show(id).state),
        openTodos: oa.list().count, doneTodos: oa.history().count, incidents: allIncidents.length, incidentNativeWrites,
        coordinatorNativeWrites, taskMs: [meta.one.ms, meta.two.ms] });
      assert.equal(allIncidents.length, 0, 'unexpected incidents during clean host restart');
      assert.equal(incidentNativeWrites, 0);
      assert.equal(coordinatorNativeWrites, 4);
    }
  } catch (error) {
    if (meta.runId && meta.tasks) snapshot(orch, db.getRun(meta.runId), meta);
    throw error;
  } finally {
    await orch.delivery.close();
    await Promise.all(Object.values(agents ?? {}).map(agent => agent.session.dispose().catch(() => {})));
    try {
      const sessions = await Promise.all(Object.values(agents ?? {}).map(agent => replayState(history, state, agent.key)));
      if (sessions.length) log('orch.hist-replay', { phase: mode, sessions });
    } finally {
      await state.close();
      history.close();
    }
  }
}

if (['phase1', 'phase2', 'phase3'].includes(mode)) {
  try { await runPhase(); }
  catch (error) { log('orch.phase-error', { phase: mode, round: Number(roundArg), reason: safeError(error), location: error.stack?.split('\n').filter(line => line.includes('orch.mjs')).slice(0, 3).map(line => line.trim()) }); process.exitCode = 1; }
} else {
  log('orch.budget-start', budgetStatus());
  const selected = { main: [1], fault: [4], all: [1, 4] }[mode];
  assert.ok(selected && baseArg);
  for (const round of selected) {
    const status = budgetStatus();
    if (status.blocked.some(row => row.runtime === 'codex')) {
      log('orch.budget-stop', status);
      process.exitCode = 1;
      break;
    }
    const directory = mkdtempSync(join(baseArg, 'orch-' + round + '-'));
    const base = mkdtempSync(join(baseArg, 'cx-'));
    const host = codexHost(base, 'orch');
    const outcome = await check('orch.round.' + round, async () => {
      try {
        const pre = await preflight(host);
        assert.ok(budgetStatus().supervisors.includes(pre.pid), 'budget missing in live supervisor');
        const threads = {};
        for (const role of ['coord', 'workerA', 'workerB']) {
          threads[role] = (await host.createThread({ name: 'Orch live 2 round ' + round + ' ' + role })).threadId;
        }
        save(threadsFile(directory), { threads, backendPid: pre.backendPid });
        log('orch.round-directory', { round, directory });
        const started = performance.now();
        const [first] = await phase(base, directory, round, 'phase1');
        assert.equal(first, 0, 'phase 1 failed');
        assert.equal(budgetStatus().blocked.filter(row => row.runtime === 'codex').length, 0);
        const [second] = await phase(base, directory, round, 'phase2');
        assert.equal(second, 0, 'phase 2 failed');
        assert.equal(budgetStatus().blocked.filter(row => row.runtime === 'codex').length, 0);
        if (round === 4) {
          const [third] = await phase(base, directory, round, 'phase3');
          assert.equal(third, 0, 'phase 3 failed');
        }
        return { endToEndMs: Math.round(performance.now() - started), scope: round === 4 ? 'kill' : 'main', directory };
      } finally {
        const health = await host.health().catch(() => null);
        log('orch.guard', { round, modelReroute: health?.modelReroute, rejected: health?.rejected });
        if (health && ![health.pid, health.backendPid].includes(26721)) {
          await host.recycle().catch(error => log('orch.recycle-error', { round, reason: safeError(error) }));
        }
        log('orch.budget-after-round', { round, ...budgetStatus() });
      }
    });
    if (!outcome) process.exitCode = 1;
    if (round === 4 && !outcome) break;
  }
}
