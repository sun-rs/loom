import assert from 'node:assert/strict';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectReceipt } from '../cli/project.mjs';
import { authorizeSocketCommand, requireClientProjectScope } from './socket-auth.mjs';

const day = 86_400_000;

test('activity RPC independently rejects raw for worker, anonymous and unknown roles', () => {
  for (const actor of [{ addr: 'worker', role: 'worker' }, undefined, { addr: 'other', role: 'other' }]) {
    assert.throws(() => authorizeSocketCommand('activity-history', { raw: true }, actor), { code: 'raw-forbidden' });
  }
  assert.doesNotThrow(() => authorizeSocketCommand('activity-history', { raw: true }, { role: 'leader', addr: 'leader' }));
  assert.doesNotThrow(() => authorizeSocketCommand('activity-history', {}, undefined));
  assert.throws(() => authorizeSocketCommand('activity-history', {}, { role: 'worker', addr: 'worker' }), { code: 'forbidden' });
});

test('activity history keeps project scope for managed callers', t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-a-')));
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-b-')));
  t.after(() => {
    rmSync(project, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  const leader = { role: 'leader', project: 'P' };
  const authenticatedProject = projectReceipt(project);
  for (const raw of [false, true]) {
    assert.throws(() => authorizeSocketCommand('activity-history', { raw }, leader, { project: other, authenticatedProject }), { code: 'forbidden' });
    assert.doesNotThrow(() => authorizeSocketCommand('activity-history', { raw }, leader, { project, authenticatedProject }));
    assert.doesNotThrow(() => authorizeSocketCommand('activity-history', { raw }, { role: 'super', external: true }, { project: other }));
  }
  assert.throws(() => requireClientProjectScope(other, { LOOM_PROJECT: project, LOOM_ROLE: 'leader' }), { code: 'forbidden' });
});

test('invariant [persistence] a slow OAR stream waits for finalization and a complete journal line', async t => {
  const { createProjectActivity } = await import('./activity-history.mjs');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const storeRoot = join(project, 'private');
  const source = join(project, 'oar.jsonl');
  const row = { addr: 'oar-example', role: 'worker', backend: 'headless', cli: 'codex', project: 'P', cwd: project };
  let time = Date.UTC(2026, 11, 1);
  const history = createProjectActivity(project, { storeRoot, now: () => time });
  const event = (seq, kind, text) => JSON.stringify({ streamId: 'stream', inputId: 'turn', messageId: 'answer', seq, kind, text });
  writeFileSync(source, event(1, 'text_delta', 'slow ') + '\n');
  assert.throws(() => history.ingest({ ...row, cwd: tmpdir() }, source), { code: 'project-mismatch' });
  assert.equal(history.ingest(row, source).added, 0);
  appendFileSync(source, event(2, 'text_delta', 'response') + '\n' + event(3, 'message_ended'));
  assert.equal(history.ingest(row, source).added, 0);
  appendFileSync(source, '\n');
  assert.equal(history.ingest(row, source).added, 1);
  assert.equal(history.ingest(row, source).added, 0);
  assert.equal(history.read(row, { view: 'detail', seq: 1 }).content, 'slow response');
  time += 30 * day;
  assert.equal(history.prune(row).removed, 1);
  assert.equal(history.read(row, { view: 'overview' }).recordCount, 0);
  assert.ok(existsSync(join(storeRoot, 'project')));
  history.close();
  assert.ok(!existsSync(join(storeRoot, 'project')));
  assert.throws(() => history.ingest(row, source), { code: 'history-closed' });
});

test('whole-project completion closes history until a running role or newer session reopens the project', async t => {
  const { createSupervisor } = await import('./supervisor.mjs');
  const { projectIndex } = await import('../cli/project.mjs');
  const { eventPath } = await import('./io.mjs');
  const { mkdirSync, symlinkSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-close-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const storeRoot = join(project, 'history', 'private');
  const marker = join(dirname(storeRoot), 'closed');
  mkdirSync(dirname(storeRoot), { mode: 0o700 });
  const addr = 'oar-00000000-0000-4000-8000-000000000001';
  const start = () => createSupervisor(project, { activityOptions: { storeRoot }, report() {}, externalNotification: () => true });
  let daemon = start();
  t.after(() => daemon.shutdown());
  const index = projectIndex(project);
  index.register({ addr, role: 'worker', backend: 'headless', cli: 'codex', project, cwd: project, startedAt: 1, endedAt: 1 });
  const source = eventPath(project, addr);
  mkdirSync(dirname(source), { recursive: true });
  const sample = 'Bearer test-fixture-value';
  writeFileSync(source, JSON.stringify({ kind: 'message_ended', seq: 1, messageId: 'm', text: sample }) + '\n');
  await daemon.tick();
  const read = options => daemon.handle('activity-history', { target: addr, view: 'detail', seq: 1, ...options }, undefined, { external: options.raw === true });
  assert.equal((await read({})).activity.content, '[REDACTED]');
  const chat = await read({ workerChatbox: true, view: 'query', kind: 'messages', limit: 1 });
  assert.equal(chat.activity.items[0].preview, '[REDACTED]');
  const audit = join(dirname(storeRoot), 'raw-audit.jsonl');
  symlinkSync(source, audit);
  await assert.rejects(read({ raw: true }), { code: 'raw-audit-unavailable' });
  rmSync(audit);
  assert.equal((await read({ raw: true })).activity.content, sample);
  const complete = args => daemon.handle('notifications', { complete: 'fixture', ...args }, undefined, { external: true });
  const completion = args => complete(args).catch(error => { assert.equal(error.code, 'notification-pending'); });
  await completion({ phase: 'phase-1' });
  assert.ok(existsSync(join(storeRoot, 'project')));
  await completion({});
  assert.ok(!existsSync(join(storeRoot, 'project')));
  await assert.rejects(read({}), { code: 'history-closed' });
  await daemon.shutdown();
  daemon = start();
  await assert.rejects(read({}), { code: 'history-closed' });
  const newer = Date.now() + 1000;
  for (const change of [{ startedAt: newer, endedAt: newer }, { startedAt: 1, endedAt: null }]) {
    await daemon.shutdown();
    index.update(addr, change);
    writeFileSync(marker, 'closed\n', { mode: 0o600 });
    daemon = start();
    assert.equal(existsSync(marker), false, 'startup removes the stale closed marker');
    await daemon.tick();
    assert.equal((await read({})).activity.content, '[REDACTED]');
    assert.equal((await read({ workerChatbox: true })).activity.items[0].preview, '[REDACTED]');
  }
  await daemon.shutdown();
  symlinkSync(source, marker);
  daemon = start();
  assert.ok(lstatSync(marker).isSymbolicLink());
  await assert.rejects(read({}), { code: 'history-closed' });
  rmSync(marker);
  await completion({ complete: 'new completion' });
  assert.ok(existsSync(marker));
  assert.ok(!existsSync(join(storeRoot, 'project')));
  await assert.rejects(read({}), { code: 'history-closed' });
});

test('invariant [persistence] completing a reopened project with the same summary survives restart', async t => {
  const { createSupervisor } = await import('./supervisor.mjs');
  const { projectIndex } = await import('../cli/project.mjs');
  const { mkdirSync } = await import('node:fs');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-activity-reclose-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const history = join(project, 'history');
  mkdirSync(history, { mode: 0o700 });
  const marker = join(history, 'closed');
  let time = 1_000;
  const service = () => createSupervisor(project, { now: () => time, report() {},
    activityOptions: { storeRoot: join(history, 'private') } });
  let daemon = service();
  t.after(() => daemon.shutdown());
  const completion = () => daemon.handle('notifications', { complete: 'fixture complete' }, undefined, { external: true });
  const completions = async () => (await daemon.handle('notifications', { history: true })).notifications
    .filter(event => event.type === 'project-completed');
  await assert.rejects(completion(), { code: 'notification-pending' });
  await daemon.shutdown();
  const addr = 'oar-00000000-0000-4000-8000-000000000001';
  projectIndex(project).register({ addr, role: 'worker', backend: 'headless', cli: 'codex', project,
    cwd: project, startedAt: 2_000, endedAt: 2_500 });
  time = 3_000;
  daemon = service();
  assert.ok(!existsSync(marker));
  await assert.rejects(completion(), { code: 'notification-pending' });
  assert.ok(existsSync(marker));
  await daemon.shutdown();
  time = 4_000;
  daemon = service();
  assert.ok(existsSync(marker), 'second completion remains closed after restart');
  await assert.rejects(daemon.handle('activity-history', { target: addr }), { code: 'history-closed' });
  await assert.rejects(completion(), { code: 'notification-pending' });
  const events = await completions();
  assert.deepEqual(events.map(event => event.at), [1_000, 3_000], 'retry retains the last completion');
  assert.notEqual(events[0].id, events[1].id);
});

test('legacy whole-project completion leaves the next cycle visible in hist', async t => {
  const { createSupervisor } = await import('./supervisor.mjs');
  const { projectIndex, runtimeDirectory } = await import('../cli/project.mjs');
  const { eventPath } = await import('./io.mjs');
  const { mkdirSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-old-completion-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const runtime = runtimeDirectory(project);
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'notifications.json'), JSON.stringify([{
    id: 'completion:old-cycle', project, at: 1_000, type: 'project-completed',
    text: '上一轮已结项', pushedAt: 1_020, pushRoute: 'log',
  }]));
  const addr = 'oar-29e7efc4-0d58-4f3d-a7d0-4195faf8e70f';
  projectIndex(project).register({ addr, project, cwd: project, role: 'worker', backend: 'headless',
    cli: 'codex', startedAt: 2_000, endedAt: 2_500 });
  const path = eventPath(project, addr);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ kind: 'message_ended', seq: 1, messageId: 'reply', text: 'OK' }) + '\n');
  const history = join(project, 'history');
  mkdirSync(history, { mode: 0o700 });
  const service = createSupervisor(project, { now: () => 3_000, report() {}, activityOptions: { storeRoot: join(history, 'store') } });
  t.after(service.shutdown);
  await service.tick();
  const { activity } = await service.handle('activity-history', { target: addr, view: 'query', kind: 'messages' });
  assert.ok(activity.items.some(item => item.preview === 'OK'));
});

test('bound OpenCode OAR tool completion enriches a longer native result by call ID', async t => {
  const { nativeToolSidecars } = await import('./activity-sidecars.mjs');
  const { createProjectActivity } = await import('./activity-history.mjs');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'loom-sidecar-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const row = { addr: 'worker', role: 'worker', backend: 'headless', cli: 'opencode', project };
  const history = createProjectActivity(project, { storeRoot: join(project, 'private') });
  const path = join(project, 'oar.jsonl');
  const event = { kind: 'tool_call_ended', callId: 'call', content: 'short' };
  const body = { events: [event], native: { params: { update: { toolCallId: 'call', status: 'completed', rawOutput: 'full native output' } } } };
  const sidecars = nativeToolSidecars('opencode', { body });
  assert.deepEqual(sidecars, [{ callId: 'call', content: 'full native output' }]);
  assert.deepEqual(nativeToolSidecars('opencode', { body: { ...body, events: [{ ...event, callId: 'other' }] } }), []);
  writeFileSync(path, [
    { kind: 'tool_call_started', streamId: 'stream', seq: 1, callId: 'call', tool: 'Shell', input: { command: 'pwd' } },
    { kind: 'frame', streamId: 'stream', seq: 2, body: { events: [event] }, sidecars },
  ].map(item => JSON.stringify(item) + '\n').join(''));
  assert.equal(history.ingest(row, path).added, 1);
  assert.equal(history.read(row, { view: 'detail', seq: 1 }).content, 'full native output');
});
