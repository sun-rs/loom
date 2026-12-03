import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, readFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { RequestBody, Runtime } from '@botiverse/oar';
import { AppServerHost } from 'agent-codex-host';
import { isTuiSession } from 'agent-tui-runtime';
import { cubeRuntimes, upstreamVersions } from '../src/index.ts';

const service = new URL('../../pty-holder/dist/service.js', import.meta.url);
const fixture = fileURLToPath(new URL('./fake-tui.ts', import.meta.url));
const codexFixture = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));

async function until(check: () => boolean, message: string) {
  const expires = Date.now() + 5000;
  while (!check() && Date.now() < expires) await delay(20);
  assert.ok(check(), message);
}

async function available(runtime: Runtime) {
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  return installation;
}

function promptInputId(body: RequestBody) {
  assert.ok(body.kind === 'prompt' && body.inputId);
  return body.inputId;
}

async function setup(t: TestContext) {
  const cwd = await realpath(await mkdtemp('/tmp/cube-'));
  const codex = new AppServerHost({ project: 'cube', cwd, codexHome: join(cwd, 'coder'),
    stateDir: cwd, command: codexFixture });
  t.after(async () => { await codex.recycle(); await rm(cwd, { recursive: true, force: true }); });
  return { cwd, codex };
}

for (const agent of ['claude', 'agy'] as const) test(`registry ${agent} through an external v68 holder`, { timeout: 20000 }, async t => {
  const { cwd, codex } = await setup(t);
  const runtimeDir = join(cwd, 'h');
  const daemon = spawn(process.execPath, ['--input-type=module', '-e', `
    import { serve } from ${JSON.stringify(service.href)};
    const server = await serve(process.argv[1]);
    process.on('message', async () => { await server.shutdown(); process.exit(0); });
  `, runtimeDir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(daemon, 'exit');
  t.after(async () => {
    if (daemon.connected) daemon.send('stop');
    const force = setTimeout(() => daemon.kill('SIGKILL'), 5000).unref();
    try { await exited; } finally { clearTimeout(force); }
  });
  assert.equal((await once(daemon, 'message', { signal: AbortSignal.timeout(5000) }))[0].type, 'ready');
  const make = () => cubeRuntimes({ codex, tui: () => ({
    runtimeDir, agent, executable: [process.execPath, fixture, agent],
    claudeHome: join(cwd, 'claude'), agyDataDir: join(cwd, 'agy'),
  }) }).require('tui');
  const runtime = make();
  let session = await runtime.session(await available(runtime), { cwd });
  t.after(() => session.dispose());
  assert.ok(isTuiSession(session));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'agent starts in verified idle');
  const sent = await session.prompt('answer normally');
  assert.equal(sent.kind, 'accepted', JSON.stringify(sent.response.body));
  assert.equal((await session.awaitTurnEnd(sent.seq, promptInputId(sent.request.body), 5000)).kind, 'ended');
  const nativeId = session.id;
  const pid = session.nativeStatus().snapshot?.binding.pid;
  await session.dispose();
  const reopened = make();
  await assert.rejects(reopened.session(await available(reopened), { cwd, resume: 'foreign-session' }), /no matching authorized/);
  session = await reopened.session(await available(reopened), { cwd, resume: nativeId });
  assert.ok(isTuiSession(session));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'managed root survives reconnect');
  assert.equal(session.nativeStatus().snapshot?.binding.pid, pid);
  const active = await session.prompt('wait for escape');
  assert.equal(active.kind, 'accepted', JSON.stringify(active.response.body));
  await until(() => isTuiSession(session) && session.nativeStatus().state === 'working', 'hook reports working');
  assert.equal((await session.abort()).kind, 'accepted');
  const end = await session.awaitTurnEnd(active.seq, promptInputId(active.request.body), 5000);
  assert.ok(end.kind === 'ended');
  assert.equal(end.outcome.kind, 'aborted');
  if (agent === 'agy') {
    await until(() => isTuiSession(session) && session.nativeStatus().state === 'idle', 'canceled agent returns idle');
    const background = await session.prompt('background timer');
    assert.equal(background.kind, 'accepted', JSON.stringify(background.response.body));
    assert.equal((await session.awaitTurnEnd(background.seq, promptInputId(background.request.body), 7000)).kind, 'ended');
    assert.equal(session.nativeStatus().snapshot?.reason, '本轮已结束·等待后台');
  }
});

test('registry Codex uses the native app-server prompt, steer and interrupt', { timeout: 15000 }, async t => {
  const { cwd, codex } = await setup(t);
  const id = (await codex.createThread({ name: 'Cube integration' })).threadId;
  const registry = cubeRuntimes({ codex, tui: () => { throw new Error('This test has no TUI'); } });
  const runtime = registry.require('codex-hosted');
  const session = await runtime.session(await available(runtime), { cwd, resume: id });
  t.after(() => session.dispose());
  assert.equal((await session.prompt('start a fake turn')).kind, 'accepted');
  await until(() => session.status().value.kind === 'running', 'fake app-server is in a turn');
  assert.ok(session.steer);
  assert.equal((await session.steer('add a note')).kind, 'accepted');
  assert.equal((await session.abort()).kind, 'accepted');
  await until(() => session.status().value.kind === 'idle', 'native abort completed');
});

test('upstream metadata reports the resolved OAR version and package provenance', async () => {
  const metadata = upstreamVersions();
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(metadata.oar, lock.packages['node_modules/@botiverse/oar'].version);
  const holder = await readFile(new URL('../../pty-holder/PROVENANCE.md', import.meta.url), 'utf8');
  assert.equal(metadata.orca, holder.match(/stablyai\/orca@([a-f0-9]{40})/)?.[1]);
  assert.ok(Number.isFinite(Date.parse(metadata.syncedAt)));
  assert.equal(metadata.packages.cube, 'packages/cube/PROVENANCE.md');
  await Promise.all(Object.values(metadata.packages).map(path => access(new URL('../../../' + path, import.meta.url))));
});
