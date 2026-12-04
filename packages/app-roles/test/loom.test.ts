import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cubeRuntimes, openHist, type CubeRegistry } from '@loom/cube';
import { dispatchSessionAddress } from '@loom/orch';
import { runCli } from '@loom/app-cli/cli';
import { roleCore } from '@loom/app-roles';
import { createLoomApp, type Role, type RoleAction } from '@loom/app-roles/orchestrator';
import { scriptedSession } from '../../orch-delivery/test/scripted.ts';

const project = 'app-b';
const address = (nativeId: string) => ({ runtime: 'scripted', nativeId });
type Agent = ReturnType<typeof scriptedSession>;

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

test('authenticates four roles, fences takeovers, and reopens the same Orch and Hist databases', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-b-'));
  const due = Promise.withResolvers<string>();
  const errors: unknown[] = [];
  function boot() {
    const history = openHist(join(dir, 'hist.sqlite'));
    const { cube, open } = fakeCube(history);
    const onError = (error: unknown) => { errors.push(error); };
    const app = createLoomApp({ project, cube, history, delivery: { db: join(dir, 'orch.sqlite'), onError },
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
  assert.equal(app.roles.show().length, roster.length);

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

test('runs the card CLI with a fake runtime and durable dispatches, checks, handoffs and receipts', { timeout: 8000 }, async t => {
  const dir = realpathSync(mkdtempSync('/tmp/loom-app-c-'));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=fixture');
  git('-c', 'user.name=Card fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline', '--allow-empty');
  const base = git('rev-parse', 'HEAD');
  const errors: unknown[] = [];
  let writePaths: string[] = [];
  function boot() {
    const history = openHist(join(dir, 'hist.sqlite'));
    const { cube, open } = fakeCube(history);
    const onError = (error: unknown) => errors.push(error);
    const app = createLoomApp({ project, cube, history, workerCheckout: () => ({ cwd: dir, writePaths }),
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
  const start = (id: string, spec = '验证证据') => ['start', id, '--spec', spec, '--path', join(dir, `${id}.md`),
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
  const worker = await app.roles.start({ id: 'builder', role: 'worker', runId: run.id }, () => app.open(agent));
  const [first, replay] = await Promise.all([cli(leader, ...start('CARD')), cli(leader, ...start('CARD'))]);
  const current = first.dispatchId ?? replay.dispatchId;
  assert.ok(current);
  assert.equal((await cli(leader, ...start('CARD'))).dispatchId, current);
  assert.equal(agent.calls.filter(call => call.input.includes('[Orca task')).length, 1);
  assert.match(agent.writes[1].input, /验证证据/);
  assert.ok((await cli(leader, ...start('CARD', 'different'))).error);
  assert.ok((await cli(leader, ...start('X'.repeat(100)))).error);
  assert.equal(app.core.getTask('X'.repeat(100)), undefined);
  assert.ok((await cli(leader, ...start('OTHER'), '--run', 'outside')).error);
  assert.ok((await cli(worker, ...start('OTHER'))).error);
  assert.ok((await cli({ ...worker }, 'check')).error);
  assert.ok((await cli(leader, 'check', 'CARD')).error);

  const receipt = 'DONE CARD\n验证通过\nLeftovers & deviations: none';
  const report = (id: string, dispatch: string, body: string) => ['report', id, '--dispatch', dispatch, '--receipt', body];
  assert.ok((await cli(worker, ...report('CARD', current, receipt))).error);
  assert.match((await cli(worker, 'check')).error.message, /BLOCKED/);
  const blocked = 'BLOCKED CARD\n等待写入授权\nLeftovers & deviations: none';
  assert.equal((await cli(worker, ...report('CARD', current, blocked))).receipt, blocked);
  assert.equal(app.core.getTask('CARD')?.status, 'dispatched');
  writePaths = [dir];
  git('-c', 'user.name=Card fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'wrong baseline', '--allow-empty');
  assert.match((await cli(worker, 'check')).error.message, /BLOCKED/);
  git('checkout', '-q', '--detach', base);
  assert.equal((await cli(worker, 'check')).checked, true);
  assert.equal((await cli(worker, 'check', 'CARD')).checked, true);
  const handoff = ['handoff', '--dispatch', current, '--wip', '完成主体', '--passed', 'RED', '--pending', 'GREEN', '--path', join(dir, 'wip.md')];
  assert.deepEqual(await cli(worker, ...handoff), await cli(worker, ...handoff));
  assert.equal((await cli(leader, 'show', 'CARD')).handoff.pending, 'GREEN');
  assert.ok((await cli(worker, 'accept', 'CARD')).error);
  assert.ok((await cli(leader, 'accept', 'CARD')).error);
  assert.ok((await cli(worker, ...report('CARD', current, receipt + '\nextra'))).error);
  assert.equal((await cli(worker, ...report('CARD', current, receipt))).state, 'review');
  assert.equal((await cli(worker, ...report('CARD', current, receipt))).receipt, receipt);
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
  assert.equal((await cli(worker, ...report('LATE', fresh.dispatchId, receipt.replace('DONE CARD', 'FAILED LATE')))).taskStatus, 'failed');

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
  assert.equal((await cli(leader, 'show', 'CARD')).closeReason, 'accepted');
  assert.deepEqual(errors, []);
});
