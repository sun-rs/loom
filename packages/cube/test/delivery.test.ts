import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { defaultRuntimes } from '@botiverse/oar';
import { awaitIdle } from '@botiverse/oar/observe';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { openHist } from '@loom/cube-hist';
import { AppServerHost, cubeRuntimes } from '../src/index.ts';

const host = (cwd: string) => new AppServerHost({ cwd, project: 'lost-ack', codexHome: join(cwd, 'codex'), stateDir: cwd,
  command: fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url)),
  env: { MOCK_AUTO_COMPLETE: 'yes' } });
const [phase, agent, cwd, resume, inputId, nextId] = process.argv.slice(2);
if (phase) {
  const codex = agent === 'codex-hosted' ? host(cwd) : undefined;
  if (!codex) defaultRuntimes.list = () => [scriptedRuntime({ id: agent,
    turn: ({ input }) => { appendFileSync(join(cwd, 'native.log'), input + '\n'); } })];
  const runtime = cubeRuntimes({ codex }).require(agent);
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  const session = await runtime.session(installed, { cwd, resume });
  const sent = await session.deliver('original', { inputId, when: 'when_idle' });
  assert.equal(sent.landed, 'prompted');
  await awaitIdle(session);
  if (phase === 'first') process.exit(0); // The business confirmation is never saved.
  assert.deepEqual(await session.prompt('original', { inputId }), sent.result);
  const [next, repeated] = await Promise.all([
    session.deliver('next', { inputId: nextId, when: 'when_idle' }),
    session.prompt('next', { inputId: nextId }),
  ]);
  assert.equal(next.landed, 'prompted');
  assert.deepEqual(next.result, repeated);
  await awaitIdle(session);
  await session.dispose();
} else for (const runtime of ['opencode', 'kimi', 'codex-hosted']) test(`${runtime} recovery executes each input only once`, { timeout: 20000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-delivery-'));
  const codex = runtime === 'codex-hosted' ? host(cwd) : undefined;
  t.after(async () => { await codex?.recycle(); rmSync(cwd, { recursive: true, force: true }); });
  const resume = codex ? (await codex.createThread({ name: 'Lost business confirmation' })).threadId : randomUUID();
  const [inputId, nextId] = [randomUUID(), randomUUID()];
  const env = { ...process.env, HOME: cwd, XDG_STATE_HOME: runtime === 'kimi' ? undefined : join(cwd, 'state'),
    CUBE_HIST_PATH: codex ? join(cwd, 'override', 'history.sqlite') : undefined };
  for (const phase of ['first', 'retry']) {
    await promisify(execFile)(process.execPath, [import.meta.filename, phase, runtime, cwd, resume, inputId, nextId], { timeout: 9000, env });
  }
  if (codex) {
    const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'));
    const turns: { status: string; items: { clientId: string }[] }[] = threads.find((thread: { id: string }) => thread.id === resume).history;
    assert.deepEqual(turns.filter(turn => turn.status === 'completed').map(turn => turn.items[0].clientId), [inputId, nextId]);
  } else {
    assert.equal(readFileSync(join(cwd, 'native.log'), 'utf8'), 'original\nnext\n');
  }
  const state = runtime === 'kimi' ? join(cwd, '.local', 'state') : join(cwd, 'state');
  assert.equal(readFileSync(env.CUBE_HIST_PATH ?? join(state, 'cube', 'hist.sqlite')).subarray(0, 15).toString(), 'SQLite format 3');
});

if (!phase) test('opt-in delivery binds and unbinds the registry Session with shared Hist', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-mail-host-'));
  const codex = host(cwd);
  const history = openHist(join(cwd, 'hist.sqlite'));
  assert.equal(cubeRuntimes({ history: false }).delivery, undefined);
  assert.throws(() => cubeRuntimes({ history: false, delivery: { directory: cwd } }), /requires history/);
  const registry = cubeRuntimes({ codex, history, delivery: { directory: cwd } });
  const delivery = registry.delivery!;
  t.after(async () => {
    await delivery.close();
    history.close();
    await codex.recycle();
    rmSync(cwd, { recursive: true, force: true });
  });
  const runtime = registry.require('codex-hosted');
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  const { threadId } = await codex.createThread({ name: 'Cube delivery' });
  const to = { runtime: runtime.id, nativeId: threadId };
  const from = { runtime: 'scripted', nativeId: 'A' };
  delivery.send({ id: 'first', from, to, text: 'One native write' });
  assert.equal(delivery.query({ id: 'first' })[0].status, 'queued');
  const session = await runtime.session(installed, { cwd, resume: threadId });
  try {
    while (!delivery.query({ id: 'first', status: 'completed' }).length) await delay(10, undefined, { signal: t.signal });
  } finally { await session.dispose(); }
  const attempt = delivery.query({ id: 'first' })[0].attempts[0];
  const threads = JSON.parse(readFileSync(join(cwd, 'codex/mock-rollouts.json'), 'utf8'));
  const thread = threads.find((row: { id: string }) => row.id === threadId);
  assert.equal(thread.history.length, 1);
  assert.equal(thread.history[0].items[0].clientId, attempt.inputId);
  assert.ok([...history.read({ key: to })].some(row => row.key.openId === attempt.baseline.openId));
  delivery.send({ id: 'offline', from, to, text: 'Queued after dispose' });
  await delay(30, undefined, { signal: t.signal });
  assert.deepEqual(delivery.query({ id: 'offline' })[0].attempts, []);
});
