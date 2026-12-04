import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSessionRoster, runBoundToCoordinator, type CubeSession, type SessionKey } from '@loom/orch-session';
import { AppServerHost, cubeRuntimes, openHist, type CubeRegistry } from '@loom/cube';

type Observe = Parameters<CubeRegistry['onSession']>[1];
const address = { runtime: 'codex-hosted', nativeId: 'main' };
const key = { ...address, openId: 'open-1' };

function fakeCube() {
  const listeners = new Set<Observe>();
  const history = {} as Parameters<CubeRegistry['onSession']>[0];
  const cube: Pick<CubeRegistry, 'onSession'> = { onSession(writer, listener) {
    assert.equal(writer, history);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } };
  return { cube, history, open(key: SessionKey, cursor?: number, durable = true) {
    let status: ReturnType<CubeSession['status']>['value'] = { kind: 'idle' };
    const session = { id: key.nativeId, capabilities: { queue: { durable } }, status: () => ({ value: status }) } as CubeSession;
    const release = [...listeners].map(listener => listener(key, session, cursor));
    return { session, release: () => { for (const dispose of release) dispose(); },
      status: (value: typeof status) => { status = value; } };
  } };
}

function current(roster: ReturnType<typeof createSessionRoster>, key: SessionKey) {
  const found = roster.resolveTarget(key, { openId: key.openId });
  assert.equal(found.kind, 'live');
  return found.target;
}

test('release and explicit unbind revoke caller and writer authority', () => {
  const host = fakeCube();
  const roster = createSessionRoster(host.cube, host.history, () => true);
  const session = host.open(key);
  const target = current(roster, key);
  assert.equal(roster.isWritable(target), false);
  const first = roster.bind(target)!;
  assert.deepEqual(roster.writer(target), { key, channel: 'durable' });
  assert.equal(roster.authenticateCaller({ ...first }), undefined);
  assert.equal(roster.authenticateCaller(first), first);
  roster.unbind(first);
  const caller = roster.bind(target)!;
  roster.unbind(first);
  assert.equal(roster.authenticateCaller(caller), caller);
  session.release();
  session.release();
  assert.deepEqual(roster.candidates(), []);
  assert.equal(roster.isWritable(target), false);
  assert.equal(roster.authenticateCaller(caller), undefined);
  assert.equal(roster.resolveTarget(address).kind, 'absent');
  assert.equal(roster.generation(address, key.openId), 'needs-review');
});

test('clones and the same native id in a different runtime need their own binding', () => {
  const host = fakeCube();
  const roster = createSessionRoster(host.cube, host.history, () => true);
  host.open(key);
  const caller = roster.bind(current(roster, key))!;
  const clone = { ...key, nativeId: 'clone', openId: 'clone-open' };
  const other = { ...key, runtime: 'tui', openId: 'other-open' };
  host.open(clone);
  host.open(other);
  assert.deepEqual(roster.candidates().map(target => target.key), [key]);
  const run = { coordinator_address: address, coordinator_address_generation: 2, consumer_generation: 2 };
  assert.equal(runBoundToCoordinator(run, caller.key), true);
  for (const fork of [clone, other]) {
    assert.equal(runBoundToCoordinator(run, roster.bind(current(roster, fork))!.key), false);
  }
  assert.equal(runBoundToCoordinator({ ...run, consumer_generation: 3 }, caller.key), false);
});

test('reopening fences old handles, and a late release only detaches its own open', () => {
  const host = fakeCube();
  const roster = createSessionRoster(host.cube, host.history, () => true);
  const original = host.open(key);
  const target = current(roster, key);
  const oldCaller = roster.bind(target)!;
  const next = { ...key, openId: 'open-2' };
  const reopened = host.open(next, 7);
  assert.equal(roster.resolveTarget(address, { openId: key.openId }).kind, 'needs-review');
  assert.equal(roster.resolveTarget(address, {}).kind, 'needs-review');
  assert.equal(roster.generation(address, undefined), 'needs-review');
  assert.equal(roster.generation(address, next.openId), 'current');
  assert.equal(roster.bind(target), undefined);
  assert.equal(roster.authenticateCaller(oldCaller), undefined);
  assert.equal(roster.isWritable(target), false);
  original.release();
  const fresh = current(roster, next);
  assert.equal(fresh.cursor, 7);
  assert.equal(roster.isWritable(fresh), false);
  roster.bind(fresh);
  reopened.release();
  assert.equal(roster.resolveTarget(address).kind, 'absent');
});

test('invariant [persistence] roster restart resumes at the Cube cursor with a fresh authority', { timeout: 15_000 }, async t => {
  const cwd = await realpath(await mkdtemp('/tmp/orch-session-'));
  const command = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
  const codex = new AppServerHost({ cwd, scope: 'orch-session', codexHome: join(cwd, 'codex'), stateDir: cwd, command });
  t.after(async () => { try { await codex.recycle(); } finally { await rm(cwd, { recursive: true, force: true }); } });
  const path = join(cwd, 'hist.sqlite');
  const resume = (await codex.createThread({ name: 'Roster restart' })).threadId;
  const address = { runtime: 'codex-hosted', nativeId: resume };

  async function start() {
    const history = openHist(path);
    t.after(() => history.close());
    const cube = cubeRuntimes({ history, codex });
    const roster = createSessionRoster(cube, history, () => true);
    const runtime = cube.require(address.runtime);
    const installation = await runtime.installation?.();
    assert.equal(installation?.kind, 'available');
    const session = await runtime.session(installation, { cwd, resume });
    const found = roster.resolveTarget(address);
    assert.equal(found.kind, 'live');
    return { history, roster, session, target: found.target };
  }

  const before = await start();
  const old = before.roster.bind(before.target)!;
  await before.session.dispose();
  assert.equal(before.roster.authenticateCaller(old), undefined);
  assert.equal(before.roster.resolveTarget(address).kind, 'absent');
  const cursor = before.history.sessions()[0].lastCursor;
  assert.ok(cursor > 0);
  before.roster.close();
  before.history.close();

  const after = await start();
  assert.equal(after.target.cursor, cursor);
  assert.notEqual(after.target.key.openId, old.key.openId);
  assert.equal(after.roster.generation(address, old.key.openId), 'needs-review');
  assert.equal(after.roster.authenticateCaller(old), undefined);
  assert.equal(after.roster.isWritable(after.target), false);
  const caller = after.roster.bind(after.target)!;
  assert.equal(after.roster.authenticateCaller(caller), caller);
  after.roster.close();
  assert.equal(after.roster.authenticateCaller(caller), undefined);
  await after.session.dispose();
});

test('candidates require status, capability and channel availability', () => {
  const host = fakeCube();
  let available = true;
  const roster = createSessionRoster(host.cube, host.history, () => available);
  const running = { kind: 'running', sinceSeq: 1, phase: 'thinking', lastEventAt: 1 } as const;
  const durable = host.open(key);
  const promptKey = { ...key, nativeId: 'prompt' };
  const prompt = host.open(promptKey, undefined, false);
  const tuiKey = { ...key, runtime: 'tui' };
  const tui = host.open(tuiKey);
  const [d, p, t] = [key, promptKey, tuiKey].map(key => current(roster, key));
  for (const target of [d, p, t]) roster.bind(target);
  assert.deepEqual([d, p, t].map(target => roster.writer(target)?.channel), ['durable', 'prompt', 'tui']);
  for (const session of [durable, prompt, tui]) session.status(running);
  assert.deepEqual(roster.candidates(), [d]);
  durable.status({ kind: 'idle', pendingPrompt: { inputId: 'prior', sinceSeq: 1 } });
  assert.deepEqual(roster.candidates(), []);
  durable.status({ kind: 'idle', released: true });
  prompt.status({ kind: 'idle' });
  available = false;
  assert.deepEqual(roster.candidates(), []);
  available = true;
  assert.deepEqual(roster.candidates(), [p]);
});
