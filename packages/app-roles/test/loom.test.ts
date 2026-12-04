import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cubeRuntimes, openHist, type CubeRegistry } from '@loom/cube';
import { dispatchSessionAddress } from '@loom/orch';
import { roleCore } from '@loom/app-roles';
import { createLoomApp, type Role, type RoleAction } from '@loom/app-roles/orchestrator';
import { scriptedSession } from '../../orch-delivery/test/scripted.ts';

const project = 'app-b';
const address = (nativeId: string) => ({ runtime: 'scripted', nativeId });
type Agent = ReturnType<typeof scriptedSession>;

test('authenticates four roles, fences takeovers, and reopens the same Orch and Hist databases', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-b-'));
  const due = Promise.withResolvers<string>();
  const errors: unknown[] = [];
  function boot() {
    const history = openHist(join(dir, 'hist.sqlite'));
    const cube = cubeRuntimes({ history });
    const listeners = new Set<Parameters<CubeRegistry['onSession']>[1]>();
    cube.onSession = (_, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const onError = (error: unknown) => { errors.push(error); };
    const app = createLoomApp({ project, cube, history, delivery: { db: join(dir, 'orch.sqlite'), onError },
      memory: { storageDir: dir }, oa: { directory: dir, sender: address('leader'), onError,
        onEvent: event => { if (event.type === 'due') due.resolve(event.id); } } });
    return { ...app, history, async open(agent: Agent) {
      const key = { ...address(agent.session.id), openId: agent.openId };
      const detach = await history.attach(agent.session, key);
      const releases = [...listeners].map(listener => listener(key, agent.session, undefined));
      return { ...agent.session, async dispose() {
        releases.forEach(release => release());
        detach();
        await agent.session.dispose();
      } };
    }, async shutdown() { try { await app.close(); } finally { history.close(); } } };
  }
  let app = boot();
  t.after(async () => {
    try { await app.shutdown(); assert.deepEqual(errors, []); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const run = app.core.createRun({ objective: 'Check role scope', coordinatorOrcaSessionId: dispatchSessionAddress(address('leader')) });
  const otherRun = app.core.createRun({ objective: 'Separate scope' });
  const task = app.core.createTask({ runId: run.id, spec: 'Verify a role input' });
  const mail = app.core.insertMessage({ runId: run.id, from: dispatchSessionAddress(address('super')), to: `run:${run.id}`,
    subject: 'Queued before launch', body: 'Follow the role startup' });

  const roster = [['super', 'decision'], ['auditor', 'review'], ['leader', 'dispatch'], ['worker', 'report']] as const;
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
  assert.deepEqual(app.roles.escalationOf(address('leader')), [address('auditor'), address('super')]);
  assert.deepEqual(app.roles.escalationOf(address('auditor')), [address('leader'), address('super')]);
  const todo = app.oa.add({ owner: address('leader'), subject: 'Verify the incident route', delayMs: 0 });
  assert.equal(await due.promise, todo.id);
  assert.deepEqual(app.oa.incidents.list().find(incident => incident.subject === todo.id)?.route,
    [address('leader'), address('auditor'), address('super'), 'user']);
  app.oa.done(todo.id, 'Verified');

  const leader = callers.get('leader'), worker = callers.get('worker')!;
  assert.throws(() => app.roles.dispatch(worker, run.id), /not authorized/);
  assert.throws(() => app.roles.dispatch(leader, otherRun.id), /not authorized/);
  await app.roles.dispatch(leader, run.id);
  const dispatch = app.core.getDispatchContext(task.id)!;
  assert.equal(dispatch.assignee_handle, dispatchSessionAddress(address('worker')));
  const scope = { project, runId: run.id, taskId: task.id, dispatchId: dispatch.id };
  for (const [role, allowed] of roster) {
    for (const [, action] of roster) assert.equal(app.roles.authorize(callers.get(role), action, scope), action === allowed);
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
  assert.equal(app.roles.who(renewedInPlace)?.generation, sameAddress.writes[0].inputId);
  await assert.rejects(app.roles.start({ id: 'fake', role: 'super' }, async () => scriptedSession('unobserved').session), /observation/);
  const refused = scriptedSession('refused', { before: () => ({ kind: 'rejected', code: 'busy', reason: 'fixture busy' }) });
  await assert.rejects(app.roles.start({ id: 'refused', role: 'super' }, () => app.open(refused)), /not accepted/);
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
  const forged: unknown = { key: renewedInPlace.key, generation: sameAddress.writes[0].inputId };
  assert.equal(app.roles.who(renewedInPlace), undefined);
  assert.equal(app.roles.who(forged), undefined);
  const action: RoleAction = 'report';
  assert.equal(app.roles.authorize(renewed, action, scope), false);
  assert.equal(await app.roles.stop('worker'), true);
  assert.equal(app.roles.who(renewed), undefined);
});
