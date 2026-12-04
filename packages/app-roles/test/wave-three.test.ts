import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Runtime, Session } from '@botiverse/oar';
import { AppServerHost, cubeRuntimes, isTuiSession, openHist } from '@loom/cube';
import { dispatchSessionAddress, type DispatchContextRow } from '@loom/orch';
import { createAppOrchestrator, loomIncidentOptions } from '@loom/app-roles/orchestrator';

const mockServer = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
const fakeTui = fileURLToPath(new URL('../../cube/test/fake-tui.ts', import.meta.url));
const holderService = new URL('../../pty-holder/dist/service.js', import.meta.url);

async function until<T>(t: TestContext, description: string, read: () => T | false | undefined): Promise<T> {
  const deadline = Date.now() + 7000;
  do {
    const value = read();
    if (value) return value;
    await delay(10, undefined, { signal: t.signal });
  } while (Date.now() < deadline);
  assert.fail(description);
}

async function openSession(runtime: Runtime, cwd: string, resume?: string) {
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  return runtime.session(installed, { cwd, resume });
}

test('public App composition drives dispatch, worker exit, host replay, memory, and card acceptance', { timeout: 30_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/orch-w3-'));
  const runtimeDir = join(cwd, 'h');
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { serve } from ${JSON.stringify(holderService.href)};
    const server = await serve(process.argv[1]);
    process.on('message', async () => { await server.shutdown(); process.exit(0); });
  `, runtimeDir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const holderExit = once(holder, 'exit');
  let closeApp: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await closeApp?.(); } finally {
      if (holder.connected) holder.send('stop');
      const force = setTimeout(() => holder.kill('SIGKILL'), 5000).unref();
      try { await holderExit; } finally { clearTimeout(force); rmSync(cwd, { recursive: true, force: true }); }
    }
  });
  assert.equal((await once(holder, 'message', { signal: AbortSignal.timeout(5000) }))[0].type, 'ready');
  const fixtureErrors: unknown[] = [];
  const released: string[] = [];
  const startCodex = () => new AppServerHost({ cwd, scope: 'w3', codexHome: join(cwd, 'codex'), stateDir: cwd,
    command: mockServer, env: { MOCK_AUTO_COMPLETE: 'yes', MOCK_FINAL_ANSWER: 'REMEMBER: Record the fixture review' } });
  let codex = startCodex();
  const coordinatorThread = (await codex.createThread({ name: 'coordinator' })).threadId;
  const workerThread = (await codex.createThread({ name: 'first worker' })).threadId;
  const owner = { runtime: 'codex-hosted', nativeId: coordinatorThread };
  const memoryActor = { sessionId: owner.nativeId, principal: 'fixture-owner', project: 'fixture', role: 'leader' } as const;
  const reportError = (error: unknown) => { fixtureErrors.push(error); };
  function start() {
    const history = openHist(join(cwd, 'hist.sqlite'));
    const cube = cubeRuntimes({ history, codex, tui: () => ({
      runtimeDir, agent: 'claude', executable: [process.execPath, fakeTui, 'claude'], claudeHome: join(cwd, 'claude'),
    }) });
    const { core, sessions, coordinator, oa, delivery, memory } = createAppOrchestrator({ cube, history, delivery: {
      db: join(cwd, 'orch.sqlite'), onError: reportError,
      scheduling: { maxConcurrent: 1, releaseWorker: async dispatch => { released.push(dispatch.id); } },
    }, oa: {
      directory: cwd, sender: owner, onError: reportError, cards: { reviewMs: 10 },
      incidents: loomIncidentOptions({ ownerFor: () => owner, peer: owner, super: owner }),
    }, memory: { storageDir: cwd, project: memoryActor.project, bindingFor: key =>
      key.runtime === owner.runtime && key.nativeId === owner.nativeId ? memoryActor : undefined } });
    assert.ok(core && sessions && coordinator && oa?.cards && oa.incidents && delivery && memory);
    const opened: Session[] = [];
    return {
      core, sessions, coordinator, oa, memory, cards: oa.cards, incidents: oa.incidents,
      async open(runtime: string, resume?: string) {
        const session = await openSession(cube.require(runtime), cwd, resume);
        opened.push(session);
        return session;
      },
      admit(runtime: string, session: Session) {
        const found = sessions.resolveTarget({ runtime, nativeId: session.id });
        assert.equal(found.kind, 'live');
        const caller = sessions.bind(found.target);
        assert.ok(caller);
        return caller;
      },
      async close() {
        await delivery.close();
        history.close();
        for (const session of opened) await session.dispose();
        await codex.recycle();
      },
    };
  }
  let app = start();
  closeApp = () => app.close();
  const completeMail = (id: string) => until(t, `no completed delivery for ${id}`, () =>
    app.core.events.read(0, 500).find(event => event.objectId === id && event.type === 'turn.completed'));
  const settle = (dispatch: DispatchContextRow, callerEvidence: unknown, result: string) => app.core.settleWorkerReport({
    taskId: dispatch.task_id, dispatchId: dispatch.id, callerEvidence, outcome: 'succeeded', result,
  });

  app.admit(owner.runtime, await app.open(owner.runtime, coordinatorThread));
  const headless = await app.open(owner.runtime, workerThread);
  const firstCaller = app.admit(owner.runtime, headless);
  const run = app.core.createRun({ objective: 'Run the review', coordinatorOrcaSessionId: dispatchSessionAddress(owner) });
  const first = app.core.createTask({ runId: run.id, spec: 'Inspect the manifest' });
  const second = app.core.createTask({ runId: run.id, spec: 'Execute review', deps: [first.id] });
  const consumer = { runId: run.id, consumerGeneration: run.consumer_generation };
  assert.equal(app.cards.add({ id: 'review', taskId: second.id, title: 'Review', taskPath: 'review.md', owner }).state, 'open');
  await app.coordinator.tick(run.id);
  const headlessDispatch = app.core.getDispatchContext(first.id)!;
  assert.equal(headlessDispatch.status, 'dispatched');
  const headlessInputId = JSON.parse(app.core.getWorkerDispatch(headlessDispatch.id)!.start_options).inputId as string;
  assert.equal(headlessDispatch.assignee_handle, dispatchSessionAddress({ runtime: owner.runtime, nativeId: headless.id }));
  assert.equal(app.core.getDispatchContext(second.id), undefined);
  const question = app.core.createQuestion({ ...consumer, dispatchId: headlessDispatch.id,
    askerHandle: headlessDispatch.assignee_handle, consumerGeneration: headlessDispatch.consumer_generation, question: 'Review the manifest?' });
  await completeMail(question.message.id);
  const answer = app.core.answerQuestion({ ...consumer, messageId: question.message.id, body: 'Proceed' });
  const answerProof = await completeMail(answer.message.id);
  assert.equal(app.core.getMessageById(answer.message.id)?.read, 1);
  assert.equal(app.core.answerQuestion({ ...consumer, messageId: question.message.id, body: 'Proceed' }).duplicate, true);
  const expired = app.core.createGate({ taskId: second.id, question: 'Abandoned decision', consumer });
  app.core.timeoutGate(expired.id);
  const gate = app.core.createGate({ taskId: second.id, question: 'Approve review?', consumer });
  assert.equal(settle(headlessDispatch, firstCaller, 'Manifest checked').action, 'settled');
  app.sessions.unbind(firstCaller);
  const tui = await app.open('tui');
  assert.ok(isTuiSession(tui));
  await until(t, 'TUI ready', () => tui.nativeStatus().state === 'idle');
  app.admit('tui', tui);
  await app.coordinator.tick(run.id);
  assert.equal(app.core.getDispatchContext(second.id), undefined);
  app.core.resolveGate(gate.id, 'Approved', consumer);
  await app.coordinator.tick(run.id);
  const lostDispatch = app.core.getDispatchContext(second.id)!;
  assert.equal(lostDispatch.status, 'dispatched');
  assert.equal(app.cards.show('review')?.state, 'active');
  const lostBinding = tui.nativeStatus().snapshot!.binding;
  assert.equal(lostDispatch.assignee_handle, dispatchSessionAddress({ runtime: 'tui', nativeId: tui.id }));
  assert.ok(lostBinding.pid > 1 && lostBinding.pid !== 26721);
  process.kill(lostBinding.pid, 'SIGTERM');

  const exited = await until(t, 'native exit notice reaches coordinator', () => app.incidents.list().find(row =>
    row.kind === 'exited' && row.evidence.openId === lostDispatch.process_incarnation && row.notices[0]?.receivedAt));
  const notice = { tier: 0, noticeId: exited.notices[0].id };
  assert.equal(app.incidents.ack(exited.id, { ...owner, nativeId: workerThread }, notice), false);
  assert.equal(app.incidents.ack(exited.id, owner, notice), true);
  const exitNoticeProof = await completeMail(notice.noticeId);
  const before = app.core.events.read(0, 500);
  await app.close();
  codex = startCodex();
  app = start();
  app.admit(owner.runtime, await app.open(owner.runtime, coordinatorThread));
  assert.equal(app.incidents.list().find(incident => incident.id === exited.id)?.state, 'confirmed');
  assert.deepEqual(app.core.events.read(0, 500), before);
  await app.coordinator.tick(run.id);
  assert.deepEqual(released, [lostDispatch.id]);
  assert.equal(app.core.getTask(second.id)?.status, 'ready');
  assert.equal(app.cards.show('review')?.state, 'open');

  const replacement = await app.open('tui');
  assert.ok(isTuiSession(replacement));
  await until(t, 'replacement TUI ready', () => replacement.nativeStatus().state === 'idle');
  const replacementCaller = app.admit('tui', replacement);
  await app.coordinator.tick(run.id);
  const dispatch = app.core.getDispatchContext(second.id)!;
  assert.notEqual(dispatch.id, lostDispatch.id);
  assert.equal(dispatch.status, 'dispatched');
  const replacementBinding = replacement.nativeStatus().snapshot!.binding;
  const result = app.core.insertMessage({ id: 'review-result', runId: run.id, from: `dispatch:${dispatch.id}`,
    to: `run:${run.id}`, senderDispatchId: dispatch.id, subject: 'Review result', body: 'Ready for acceptance' });
  const resultProof = await completeMail(result.id);
  assert.equal(resultProof.taskId, second.id);
  assert.ok(resultProof.openId);
  assert.ok(await app.memory.importHistory({ ...owner, openId: resultProof.openId }) > 0);
  assert.match((await app.memory.recall(memoryActor)).prompt, /Record the fixture review/);
  assert.equal(settle(dispatch, replacementCaller, result.body).action, 'settled');
  assert.equal(await app.coordinator.tick(run.id), 'all-done');
  assert.equal(app.cards.show('review')?.state, 'review');
  const review = await until(t, 'review SLA todo', () => app.oa.list().items.find(todo => todo.type === 'card-review'));
  assert.equal(app.cards.close('review', 'accepted', owner)?.state, 'closed');
  await until(t, 'review SLA closed', () => app.oa.show(review.id)?.status === 'done');
  assert.deepEqual(app.cards.list({ json: true }), { count: 0, ids: [] });
  assert.equal(app.incidents.list().filter(incident => incident.id === exited.id).length, 1);
  assert.equal(app.incidents.list().find(incident => incident.id === exited.id)?.notices.length, 1);

  const events = app.core.events.read(0, 500);
  assert.equal(new Set(events.map(event => event.eventId)).size, events.length);
  assert.equal(events.filter(event => event.objectId === notice.noticeId && event.type === 'mail.queued').length, 1);
  assert(events.some(event => event.type === 'dispatch.failed' && event.dispatchId === lostDispatch.id));
  const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8')) as {
    history: { items: { clientId?: string }[] }[];
  }[];
  const nativeIds = threads.flatMap(thread => thread.history.flatMap(turn => turn.items.flatMap(item => item.clientId ?? [])));
  for (const id of [headlessInputId, answerProof.attemptId, exitNoticeProof.attemptId, resultProof.attemptId]) {
    assert.ok(id);
    assert.equal(nativeIds.filter(clientId => clientId === id).length, 1, `headless write for ${id}`);
  }
  assert.equal(new Set(nativeIds).size, nativeIds.length);
  const receipts = new DatabaseSync(join(runtimeDir, 'write-receipts.sqlite'), { readOnly: true });
  try {
    const writes = receipts.prepare("SELECT stage FROM write_receipt WHERE session_id = ? AND outcome = 'full' ORDER BY stage");
    for (const binding of [lostBinding, replacementBinding]) {
      assert.deepEqual(writes.all(binding.address).map(row => row.stage), ['paste', 'submit']);
    }
  } finally { receipts.close(); }
  assert.deepEqual(fixtureErrors, []);
});
