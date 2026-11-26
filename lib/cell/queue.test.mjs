import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { minute, pendingExport, projectFixture, start, virtualClock } from './test-support/scheduling.mjs';

const factory = pendingExport(import.meta.url, './queue.mjs', 'createScheduleQueue');
const reader = pendingExport(import.meta.url, './queue.mjs', 'readScheduleQueue');
const dispatched = { kind: 'dispatched' };
const reset = start + 30 * minute;
const card = (id, resetsAt = reset) => ({
  id, task: 'TASK-' + id, wave: 'wave-1', cli: 'codex', model: 'target-model', reason: 'quota-wait', resetsAt,
  request: { cwd: '/fixture/worktree', prompt: 'private startup text ' + id },
});
const publicEntry = ({ request, ...entry }) => entry;

async function harness(t, resume, onError = error => assert.fail(error)) {
  const { project } = projectFixture(t);
  const clock = virtualClock();
  const create = await factory();
  const open = () => {
    const queue = create(project, { ...clock, resume, onError });
    t.after(() => queue.close());
    return queue;
  };
  return { clock, project, open };
}

test('CLI quota exhaustion retains a public reason and reset time while arming only its deadline', async t => {
  const resumed = [];
  const { clock, project, open } = await harness(t, entry => { resumed.push(entry); return dispatched; });
  const queue = open();
  const entry = card('a');
  assert.deepEqual(await queue.enqueue(entry), publicEntry(entry));
  assert.deepEqual(queue.list(), [publicEntry(entry)]);
  assert.deepEqual((await reader())(project), [publicEntry(entry)]);
  assert.deepEqual(clock.delays, [reset - start]);
  await clock.advance(reset - 1);
  assert.deepEqual(resumed, []);
  await clock.advance(reset);
  assert.deepEqual(resumed, [entry]);
  assert.deepEqual(queue.list(), []);
  assert.equal(clock.pending(), 0);
  assert.deepEqual(clock.delays, [reset - start], 'no polling or retry timer after acknowledgement');
});

test('invariant persistence restored work resumes FIFO and completed IDs cannot dispatch again', async t => {
  const resumed = [];
  const { clock, project, open } = await harness(t, ({ id }) => { resumed.push(id); return dispatched; });
  const original = open();
  await original.enqueue(card('z'));
  await original.enqueue(card('a'));
  await original.enqueue(card('z'));
  assert.equal(clock.pending(), 1);
  await original.close();
  assert.equal(clock.pending(), 0);
  const restored = open();
  assert.deepEqual(restored.list().map(entry => entry.id), ['z', 'a']);
  await clock.advance(reset);
  assert.deepEqual(resumed, ['z', 'a']);
  await restored.close();
  const reopened = open();
  await reopened.enqueue(card('a'));
  await clock.advance(reset + minute);
  assert.deepEqual(resumed, ['z', 'a']);
  assert.deepEqual((await reader())(project), []);
});

test('unknown reset is dormant until explicit wake, and deferral rearms its next deadline', async t => {
  const calls = [];
  const { clock, open } = await harness(t, entry => {
    calls.push(entry.id);
    return calls.length === 1 ? { kind: 'deferred', reason: 'quota-wait', resetsAt: reset } : dispatched;
  });
  const queue = open();
  await queue.enqueue(card('unknown', null));
  await clock.advance(start + 10 * minute);
  assert.deepEqual(clock.delays, []);
  assert.deepEqual(calls, []);
  await queue.wake();
  assert.deepEqual(queue.list().map(entry => entry.resetsAt), [reset]);
  assert.deepEqual(clock.delays, [20 * minute]);
  await clock.advance(reset);
  assert.deepEqual(calls, ['unknown', 'unknown']);
  assert.deepEqual(queue.list(), []);
});

test('invariant retry a resume failure leaves work durable and stops timer churn', async t => {
  const errors = [];
  const failure = new Error('synthetic launch failure');
  let attempts = 0;
  const { clock, open } = await harness(t, () => {
    if (++attempts === 1) throw failure;
    return dispatched;
  }, error => errors.push(error));
  const queue = open();
  await queue.enqueue(card('retry'));
  await clock.advance(reset + 10 * minute);
  assert.deepEqual(errors, [failure]);
  assert.equal(attempts, 1);
  assert.equal(clock.pending(), 0);
  assert.deepEqual(queue.list(), [publicEntry(card('retry'))]);
  await queue.wake();
  assert.equal(attempts, 2);
  assert.deepEqual(queue.list(), []);
});

test('invariant persistence corrupt queue state is preserved for recovery', async t => {
  const { project } = projectFixture(t);
  const create = await factory();
  const runtime = join(project, '.project', 'loomd');
  mkdirSync(runtime);
  const path = join(runtime, 'schedule-queue.json');
  writeFileSync(path, '{"version":1,"invalid":true}');
  assert.throws(() => create(project, { ...virtualClock(), resume: () => dispatched }), /queue/i);
  assert.equal(readFileSync(path, 'utf8'), '{"version":1,"invalid":true}');
});
