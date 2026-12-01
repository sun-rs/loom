import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLifecycle } from '../index.mjs';
import { runAcceptance } from '../scripts/live-accept.mjs';
import { fakePorts } from './fakes.mjs';

const args = ['--roster', '/fixture/roster.json'];
const candidateId = 'a'.repeat(64);

test('live script read-only path lists plans and scope before using injected ports', async () => {
  const events = [];
  const snapshot = [{ address: 'oar:host', cli: 'codex', sessionId: 'native' }];
  const load = async () => {
    assert.equal(events[0].step, 'scope');
    return { state: { snapshot: () => snapshot }, lifecycle: {
      query: () => ({ items: [{ project: 'fixture', role: 'worker', id: 'w', status: 'live', cardId: 'card',
        session: { oarId: 'host', cli: 'codex', sessionId: 'native' } }], nextOffset: null }),
      reclaimIdle: (...parameters) => { assert.deepEqual(parameters, []); return []; },
      decideResume: () => ({ action: 'resume' }), recoveryPlan: () => [],
    }, orphan: { list: () => ({ candidates: [{ id: candidateId, kind: 'process' }] }),
      reclaim: () => assert.fail('unexpected mutation') }, dispose: () => { events.push({ step: 'dispose' }); } };
  };
  await runAcceptance(args, { load, write: x => events.push(x) });
  assert.equal(events[1].items[0].result, 'native-id-observed');
  assert.deepEqual(events.map(x => x.step), ['scope', 'reconcile', 'idle-dry-run', 'resume-decision', 'orphan-plan', 'recovery-plan', 'dispose']);
});

test('live script requires each confirmation and never selects a process for directory deletion', async () => {
  const blocked = { write: () => {}, load: () => assert.fail('load before checking permissions') };
  await assert.rejects(runAcceptance([...args, '--exercise-session', '--scratch', '/fixture/scratch'], blocked),
    { code: 'scope-or-confirmation-required' });
  await assert.rejects(runAcceptance([...args, '--reclaim-directory', candidateId], blocked),
    { code: 'scope-or-confirmation-required' });
  const flags = [...args, '--scratch', '/fixture', '--orphan-provider', '/fixture/provider.mjs', '--reclaim-directory', candidateId,
    '--confirm-directory', 'DELETE-SELECTED-FIXTURE'];
  let kind = 'process';
  const written = [];
  const load = () => ({ state: { snapshot: () => [] }, lifecycle: {
    query: () => ({ items: [], nextOffset: null }), reclaimIdle: () => [], recoveryPlan: () => [],
  }, orphan: { list: () => ({ candidates: [{ id: candidateId, kind }] }), reclaim(ids, options) {
    assert.deepEqual(ids, [candidateId]);
    assert.deepEqual(options, { execute: true });
    assert.equal(written.at(-1).step, 'confirmed-directory');
    return [{ action: 'reclaimed' }];
  } }, dispose() {} });
  const io = { load, write: x => written.push(x) };
  await assert.rejects(runAcceptance(flags, io), { code: 'directory-selection-unproven' });
  kind = 'directory';
  await runAcceptance(flags, io);
  assert.equal(written.at(-1).step, 'directory-result');
});

test('live exercise checks idle delivery, native-ID continuation, rotation and restart order', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'live-accept-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reports = [];
  const inspect = fakePorts();
  const exercise = fakePorts();
  const close = exercise.session.close;
  exercise.session.close = async (record, options) => ({ ...await close(record, options), mode: options.mode, forced: false });
  exercise.session.checkClosed = async () => ({ ok: true, remainingPids: [] });
  const load = (_, options) => {
    const ports = options?.exercise ? exercise : inspect;
    const lifecycle = createLifecycle({ ...ports, rosterPath: join(dir, options?.exercise ? 'canary.json' : 'existing.json') });
    return { ...ports, lifecycle, scratch: dir,
      reminderDeliveries: () => ports.log.filter(x => x[0] === 'reminder').map(x => ({ target: x[1].owner })),
      dispose: lifecycle.dispose };
  };
  await runAcceptance([...args, '--exercise-session', '--scratch', dir, '--confirm', 'CLOSE-OWNED-CANARY'],
    { load, write: x => reports.push(x) });
  assert.deepEqual(inspect.log, []);
  assert.deepEqual(exercise.log.filter(x => x[0] !== 'verify').map(x => x[0]),
    ['open', 'close', 'reminder', 'resume', 'open', 'close', 'close']);
  const closes = reports.filter(x => x.step === 'canary-close');
  assert.equal(closes.length, 3);
  assert.ok(closes.every(x => x.mode === 'graceful' && !x.forced && x.remainingPids === 0 && x.independentlyVerified));
  assert.equal(reports.find(x => x.step === 'canary-idle').deliveries, 1);
  assert.equal(reports.find(x => x.step === 'canary-resume').sameNativeId, true);
  assert.equal(reports.find(x => x.step === 'canary-rotation').newNativeId, true);
  assert.deepEqual(reports.find(x => x.step === 'canary-recovery').roles, [['super'], ['leader', 'auditor'], ['worker']]);
});
