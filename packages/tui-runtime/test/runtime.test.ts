import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { defaultRuntimes, type ControlOutcome, type RawEvent, type Session } from '@botiverse/oar';
import { eventsOf, initialConversation, reduceConversation, statusOf } from '@botiverse/oar/observe';
import {
  claudeProfile, createTuiSession, cubeRuntimes, isTuiSession, MockPtyHost,
  type TuiSession, type HolderSendResult, type PtyBinding, type PtySnapshot, type PtyState, type TuiProfile,
} from '../src/index.ts';
import { readTranscript, sha256 } from '../src/transcript.ts';
import crossProcessEsc from '../fixtures/claude-2.1.331-cross-process-esc.json' with { type: 'json' };

const binding: PtyBinding = {
  coreId: 'test-core', address: 't7', createdMs: 1000, pid: 550, programEpoch: 'boot-1',
  nativeId: 'native-session', profile: 'claude', cwd: '/test/workdir',
};
const startAt = Date.parse('2026-12-03T10:00:00Z');
const body = '请核对 🌌\n只读';
const jsonl = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
const fixturePath = new URL('../fixtures/claude.jsonl', import.meta.url);
const fixture = (await readFile(fixturePath, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));

function nativeRow(type: string, uuid: string, parentUuid: string | null, at: number, attributes: Record<string, unknown>) {
  return { type, uuid, parentUuid, sessionId: binding.nativeId, cwd: binding.cwd, isSidechain: false,
    timestamp: new Date(at).toISOString(), ...attributes };
}

async function setup(t: TestContext, registered = false, profile: TuiProfile = claudeProfile) {
  const directory = await mkdtemp(join(tmpdir(), 'oar-tui-test-'));
  const path = join(directory, 'transcript.jsonl');
  await writeFile(path, '');
  const host = new MockPtyHost({ ...binding, coreId: randomUUID() }, path, { observedAt: startAt });
  let session: TuiSession;
  let client: Session | undefined;
  if (registered) {
    const registry = cubeRuntimes(async () => ({ host }));
    const runtime = registry.require('tui');
    assert.ok(runtime.installation);
    const installation = await runtime.installation();
    assert.equal(installation.kind, 'available');
    if (installation.kind !== 'available') throw new Error('installation unavailable');
    const opened = await runtime.session(installation, { cwd: binding.cwd });
    client = opened;
    assert.ok(isTuiSession(opened));
    session = opened;
  } else {
    session = createTuiSession(host, profile, { pollMs: 60_000, now: () => startAt });
  }
  t.after(async () => {
    await session.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const events = () => session.records().flatMap((event) => event.kind === 'frame' ? event.body.events : []);
  const write = (rows: unknown[]) => appendFile(path, jsonl(rows));
  const advance = (state: PtyState, offset: number, turn?: number) => host.advance(state, {
    observedAt: startAt + offset, ...(turn === undefined ? {} : { turn }),
  });
  const wire = () => host.writes.find((action) => action.kind === 'paste')?.text ?? assert.fail('no frozen prompt');
  const input = (text = wire(), id: string = randomUUID(), offset = 100) =>
    nativeRow('user', id, null, startAt + offset, { message: { role: 'user', content: text } });
  const final = (root: string, options: { parent?: string; reason?: string; messageId?: string; type?: string; offset?: number } = {}) =>
    nativeRow('assistant', randomUUID(), options.parent ?? root, startAt + (options.offset ?? 300), {
      message: { id: options.messageId ?? randomUUID(), role: 'assistant', stop_reason: options.reason ?? 'end_turn',
        content: [{ type: options.type ?? 'text', text: '已处理 🌌' }] },
    });
  return { session, client, host, path, directory, events, write, advance, wire, input, final };
}

function verifyNoReceipt(s: Awaited<ReturnType<typeof setup>>, id: string, seq: number) {
  assert.equal(s.events().filter((e) => e.kind === 'user_message' && e.inputId === id).length, 0);
  assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
  assert.equal(s.session.turnEndAfter(seq, id).kind, 'verifying');
}

test('registry exposes the native OAR Session, ordered cursor replay and borrow-only disposal', async (t) => {
  for (const runtime of defaultRuntimes.list()) assert.equal(cubeRuntimes().get(runtime.id), runtime);
  assert.equal(cubeRuntimes().require('tui').id, 'tui');
  const s = await setup(t, true);
  assert.equal(s.session.id, binding.nativeId);
  assert.equal(s.session.nativeStatus().state, 'idle');
  assert.equal((await s.session.queue(body)).kind, 'rejected');
  const from = s.session.cursor();
  assert.equal((await s.session.prompt('bad\rline')).kind, 'rejected');
  const replay: number[] = [];
  const stop = s.session.rawEvents((e) => replay.push(e.seq), from);
  s.advance('working', 100);
  stop();
  assert.deepEqual(replay, s.session.records().filter((e) => e.seq > from.afterSeq).map((e) => e.seq));
  assert.throws(() => s.session.rawEvents(() => {}, { ...from, openId: 'different-open' }));
  await s.session.dispose();
  assert.equal(s.host.snapshot.state, 'working');
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
});

for (const profile of ['claude', 'agy', 'codex']) {
  test(`${profile} TUI replays a pending approval and refuses delivery with zero writes`, async t => {
    const host = new MockPtyHost({ ...binding, profile }, null, {
      state: 'blocked', turn: 4, approval: { summary: 'git status --short' },
    });
    const session = createTuiSession(host, { id: profile, decode: () => null });
    t.after(() => session.dispose());
    const approval = session.nativeStatus().approval;
    assert.deepEqual(approval, { state: 'blocked', reason: 'approval', nativeId: binding.nativeId,
      rootTurnId: 1, requestId: `${session.openId}:1:0`, summary: 'git status --short' });
    assert.equal((await session.promptVerified(body)).kind, 'rejected');
    assert.deepEqual(host.writes, []);
    host.advance('blocked');
    assert.equal(session.nativeStatus().approval?.requestId, approval?.requestId);
    host.advance('blocked', { approval: { requestId: 'second-native-request', summary: 'git status --short' } });
    assert.notEqual(session.nativeStatus().approval?.requestId, approval?.requestId);
    assert.equal(session.nativeStatus().approval?.rootTurnId, approval?.rootTurnId);
    host.advance('working', { turn: 5, approval: undefined });
    assert.equal(session.nativeStatus().approval, undefined);
    const records = session.records().filter(e => e.kind === 'frame' && e.body.type.startsWith('tui/approval'));
    assert.deepEqual(records.map(e => e.kind === 'frame' && e.body.type),
      ['tui/approval', 'tui/approval-closed', 'tui/approval', 'tui/approval-closed']);
  });
}

test('existing fixture-lab Claude JSONL distinguishes root input, tools, end_turn, interrupt and compact', async () => {
  const rows = await readTranscript(fixturePath.pathname, {
    ...binding, nativeId: fixture[0].sessionId, cwd: fixture[0].cwd,
  }, claudeProfile);
  assert.ok(rows);
  assert.equal(rows.trailing, false);
  assert.deepEqual(rows.entries.filter((e) => e.kind === 'input').map((e) => e.id), [0, 7, 12, 16, 24].map((index) => fixture[index].uuid));
  const ends = rows.entries.filter((e) => e.kind === 'end');
  assert.deepEqual(ends.map((e) => e.outcome.kind), ['completed', 'completed', 'aborted', 'completed', 'completed']);
  assert.ok(ends[1]?.text?.includes('长输出样本结束'));
  assert.equal(rows.entries.find((e) => e.id === fixture[19].uuid)?.kind, 'boundary');
  const point = rows.entries[6]!.position.end;
  const tail = await readTranscript(fixturePath.pathname, {
    ...binding, nativeId: fixture[0].sessionId, cwd: fixture[0].cwd,
  }, claudeProfile, rows.watermarkAt(point));
  assert.equal(tail?.entries[0]?.position.start, point);
});

for (const [fixtureName, outcome] of [['complete', 'completed'], ['interrupted', 'aborted']] as const) {
  test(`real Claude 2.1.331 transcript settles as ${outcome} through metadata parents`, async (t) => {
    const path = new URL(`../fixtures/claude-2.1.331-${fixtureName}.jsonl`, import.meta.url);
    const rows = (await readFile(path, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.prompt(body, { inputId });
    const input = rows.find((row) => row.type === 'user');
    const live = rows.map((row) => ({
      ...row,
      ...(row.timestamp ? { timestamp: new Date(startAt + 100 + Date.parse(row.timestamp) - Date.parse(input.timestamp)).toISOString() } : {}),
      ...(row === input ? { message: { ...row.message, content: s.wire() } } : {}),
    }));
    s.advance('working', 120);
    s.advance('idle', 10_000, 1);
    if (outcome === 'aborted') {
      const marker = live.pop()!;
      await s.write(live);
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'verifying');
      const position = { generation: 'interruption', start: 0, end: 1 };
      const textOnly = { ...marker, interruptedMessageId: undefined };
      assert.equal(claudeProfile.decode(textOnly, position, binding)?.kind, 'end');
      await s.write([marker]);
    } else {
      await s.write(live);
    }
    await s.session.refresh();
    const end = s.session.turnEndAfter(sent.seq, inputId);
    assert.equal(end.kind, 'ended', end.kind === 'verifying' ? end.reason : undefined);
    assert.equal(end.outcome.kind, outcome);
    assert.equal(end.text, outcome === 'completed' ? '42' : undefined);
  });
}

test('TUI-OAR DESIGN recorded OAR Claude reference retains five attributed native ends', async () => {
  const trace: RawEvent[] = (await readFile(new URL('../fixtures/recorded-oar-claude.ndjson', import.meta.url),
    'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));
  const ends = trace.flatMap((record) => eventsOf(record)).filter((event) => event.kind === 'turn_ended');
  assert.deepEqual(ends.map((event) => event.outcome.kind), ['completed', 'completed', 'completed', 'aborted', 'completed']);
  assert.ok(ends.every((event) => event.inputId || event.inputIds?.length));
  assert.equal(statusOf(trace, trace[0]?.sessionId).value.kind, 'idle');
});

test('recorded Claude tool chain binds exactly once across blocked and resumed PTY states', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  await s.write([s.input('old human message')]);
  const send = await s.session.promptVerified(body, { inputId });
  assert.equal(send.kind, 'accepted');
  assert.deepEqual(s.session.inputStatus(inputId)?.stages, ['input_accepted']);
  const native = fixture.slice(7, 12).map((row, i) => ({
    ...row, cwd: binding.cwd, sessionId: binding.nativeId,
    ...(row.session_id ? { session_id: binding.nativeId } : {}),
    timestamp: new Date(startAt + 100 + Date.parse(row.timestamp) - Date.parse(fixture[7].timestamp)).toISOString(),
    ...(i === 0 ? { message: { ...row.message, content: `<pasted_content id="once">\n${s.wire()}\n</pasted_content id="once">` } } : {}),
  }));
  s.advance('working', 120);
  s.advance('blocked', 150, 1);
  await s.write(native.slice(0, 3));
  await s.session.refresh();
  assert.equal(s.events().filter((e) => e.kind === 'user_message' && e.inputId === inputId).length, 1);
  assert.equal(s.session.turnEndAfter(send.seq, inputId).kind, 'verifying');
  assert.equal(s.session.records().filter((r) => r.kind === 'frame' &&
    r.body.type === 'tui/turn-start-candidate').length, 1);
  s.advance('working', 220, 1);
  // Native stop alone cannot complete while the host still reports working.
  await s.write(native.slice(3));
  await s.session.refresh();
  assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
  const waiting = s.session.awaitTurnEnd(send.seq, inputId, 500);
  s.advance('done', 7000, 2);
  await s.session.refresh();
  const ended = await waiting;
  assert.equal(ended.kind, 'ended');
  assert.equal(ended.outcome.kind, 'completed');
  assert.match(ended.text ?? '', /长输出样本结束/u);
  assert.equal(s.events().filter((e) => e.kind === 'turn_active').length, 1);
  assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 1);
  assert.deepEqual(s.session.inputStatus(inputId)?.stages, ['input_accepted', 'turn_started']);
  const conversation = [...s.session.records().reduce((state, record) =>
    reduceConversation(state, record), initialConversation()).inputs.values()];
  assert.equal(conversation.find((i) => i.inputId === inputId)?.observations.length, 1);
  assert.equal(s.session.turnEndAfter(send.seq + 1, inputId).kind, 'verifying');
  s.advance('idle', 7100, 2);
  s.advance('working', 7200, 2);
  const reused = s.input(s.wire(), randomUUID(), 7150);
  await s.write([reused]);
  const conflicts = () => s.session.records().filter((r) => r.kind === 'frame' && r.body.type === 'tui/input-conflict');
  await s.session.refresh();
  const notices = conflicts();
  assert.equal(notices.length, 1);
  await s.write([s.final(reused.uuid, { offset: 7400 })]);
  await s.session.refresh();
  await s.write([s.input('later human input', randomUUID(), 7500)]);
  await s.session.refresh();
  assert.deepEqual(conflicts(), notices);
  assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 1);
  assert.equal(s.session.turnEndAfter(send.seq, inputId).kind, 'ended');
});

test('a duplicate root appended after settlement still invalidates the same candidate window', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  const sent = await s.session.prompt(body, { inputId });
  const root = s.input();
  s.advance('working', 150);
  await s.write([root, s.final(root.uuid)]);
  s.advance('done', 500, 1);
  await s.session.refresh();
  assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
  await s.write([s.input(s.wire(), randomUUID(), 200)]);
  await s.session.refresh();
  assert.deepEqual(s.session.turnEndAfter(sent.seq, inputId), { kind: 'verifying', reason: 'multiple_native_root_candidates' });
  assert.equal(s.session.inputStatus(inputId)?.state, 'verifying');
  assert.equal((await s.session.prompt(body, { inputId })).requestId, sent.requestId);
  assert.equal((await s.session.prompt('another input')).kind, 'rejected');
  assert.equal(s.host.writes.length, 2);
});

test('recorded Claude Stop and late transcript tail permit consecutive prompts', async (t) => {
  const s = await setup(t);
  const data = await readFile(new URL('../fixtures/claude-2.1.331-consecutive.jsonl', import.meta.url), 'utf8');
  const rows = data.trimEnd().split('\n').map(line => JSON.parse(line));
  const firstEnd = rows.findIndex(row => row.type === 'assistant') + 1;
  const secondRoot = rows.findIndex(row => row.message?.content === '<request-2>');
  const secondEnd = rows.findLastIndex(row => row.type === 'assistant') + 1;
  const base = Date.parse('2026-12-04T10:06:53.963Z');
  for (const row of rows) if (row.timestamp) {
    row.timestamp = new Date(startAt + Date.parse(row.timestamp) - base).toISOString();
  }
  const wire = () => s.host.writes.findLast(write => write.kind === 'paste')!.text;
  const firstId = randomUUID();
  const first = await s.session.prompt(body, { inputId: firstId });
  rows[0].message.content = wire();
  s.advance('working', 688);
  await s.write(rows.slice(0, firstEnd));
  s.advance('idle', 4924, 1);
  await s.session.refresh();
  assert.equal(s.session.turnEndAfter(first.seq, firstId).kind, 'ended');

  await s.write(rows.slice(firstEnd, secondRoot));
  const secondId = randomUUID();
  const second = await s.session.prompt(body, { inputId: secondId });
  assert.equal(second.kind, 'accepted');
  rows[secondRoot].message.content = wire();
  s.advance('working', 5228, 1);
  await s.write(rows.slice(secondRoot, secondEnd));
  s.advance('idle', 8241, 2);
  await s.session.refresh();
  assert.equal(s.session.turnEndAfter(second.seq, secondId).kind, 'ended');
  await s.write(rows.slice(secondEnd));

  const thirdId = randomUUID();
  const third = await s.session.prompt(body, { inputId: thirdId });
  assert.equal(third.kind, 'accepted');
  assert.equal((await s.session.prompt(body, { inputId: thirdId })).requestId, third.requestId);
  assert.equal(s.session.turnEndAfter(first.seq, firstId).kind, 'ended');
  assert.deepEqual(s.events().filter(e => e.kind === 'turn_ended').map(e => e.inputId), [firstId, secondId]);
  assert.equal(s.host.writes.filter(write => write.kind === 'submit').length, 3);
});

test('recorded Haiku tool metadata preserves the native end and permits the next prompt', async (t) => {
  const s = await setup(t);
  const data = await readFile(new URL('../fixtures/claude-2.1.331-haiku-followup.jsonl', import.meta.url), 'utf8');
  const rows = data.trimEnd().split('\n').map(line => JSON.parse(line));
  const enter = 1796391122213;
  for (const row of rows) if (row.timestamp) {
    row.timestamp = new Date(startAt + Date.parse(row.timestamp) - enter).toISOString();
  }
  const root = rows.find(row => row.message?.content === '<request>');
  const rootIndex = rows.indexOf(root);
  await s.write(rows.slice(0, rootIndex));
  const inputId = randomUUID();
  const sent = await s.session.prompt(body, { inputId });
  root.message.content = s.wire();
  s.advance('working', 1796391122298 - enter);
  await s.write(rows.slice(rootIndex));
  s.advance('idle', 1796391130799 - enter, 1);
  await s.session.refresh();

  assert.equal(s.session.inputStatus(inputId)?.receipt?.nativeMessageId, root.uuid);
  const end = s.session.turnEndAfter(sent.seq, inputId);
  assert.equal(end.kind, 'ended', end.kind === 'verifying' ? end.reason : undefined);
  assert.equal(end.outcome.kind, 'completed');
  assert.equal(end.text, '47');
  const next = await s.session.prompt('next prompt', { inputId: randomUUID() });
  assert.equal(next.kind, 'accepted');
  assert.deepEqual(s.events().filter(e => e.kind === 'turn_ended').map(e => e.inputId), [inputId]);
  assert.equal(s.host.writes.filter(write => write.kind === 'submit').length, 2);
});

for (const recording of crossProcessEsc) test(`recorded ${recording.recording} Esc settles its attributed root`, async (t) => {
  const s = await setup(t);
  const id = randomUUID();
  const sent = await s.session.prompt(body, { inputId: id });
  const relative = (at: number) => at - recording.enter;
  const rows = recording.rows.map((row, index) => ({
    ...row, sessionId: binding.nativeId, cwd: binding.cwd,
    timestamp: new Date(startAt + relative(Date.parse(row.timestamp))).toISOString(),
    message: index === 0 ? { ...row.message, content: s.wire() } : row.message,
  }));
  s.advance('working', relative(recording.working));
  await s.write(rows);
  const hasNativeEnd = rows.length > 1;
  assert.ok(recording.working < recording.escape && recording.escape < recording.idle);
  s.host.advance('idle', { turn: 1, observedAt: startAt + relative(recording.idle),
    ...(hasNativeEnd ? {} : { reason: 'claude_escape_idle' }) });
  await s.session.refresh();
  const end = s.session.turnEndAfter(sent.seq, id);
  assert.equal(end.kind, 'ended');
  assert.equal(end.outcome.kind, 'aborted');
  assert.equal(s.events().filter(event => event.kind === 'turn_ended' && event.inputId === id).length, 1);
  if (!hasNativeEnd) {
    await s.write([s.final(rows[0].uuid, { offset: relative(recording.escape) - 1 })]);
    await s.session.refresh();
    assert.equal(s.session.turnEndAfter(sent.seq, id).kind, 'verifying');
    assert.equal(s.events().filter(event => event.kind === 'turn_ended').length, 1);
  }
});

test('recorded 994/4282-byte partial paste retains its receipt and releases the next input', async (t) => {
  const s = await setup(t);
  const send = s.host.send.bind(s.host);
  s.host.send = async (_sessionId, actionId, text) => {
    assert.equal(Buffer.byteLength(text) + 12, 4282);
    s.host.draft = text.slice(0, 988);
    return { actionId, outcome: 'unknown',
      paste: { outcome: 'partial', requested: 4282, written: 994, reason: 'partial_write' },
      submit: { outcome: 'zero', requested: 1, written: 0, reason: 'paste_not_accepted' } };
  };
  const inputId = randomUUID();
  const text = 'x'.repeat(4282 - 12 - Buffer.byteLength(`[tui-oar:v1 attempt=${inputId} input=${inputId} sha256=${sha256('')}]\n`));
  const partial = await s.session.promptVerified(text, { inputId });
  assert.equal(partial.kind, 'verifying');
  assert.equal(partial.reason, 'partial_write');
  assert.equal(partial.enter, 'not_sent');
  assert.equal(partial.retryable, false);
  assert.equal((await s.session.promptVerified(text, { inputId })).requestId, partial.requestId);
  s.host.send = send;
  assert.equal((await s.session.prompt('draft still present')).kind, 'rejected');
  assert.deepEqual(s.host.writes, []);
  s.host.draft = '';
  assert.equal((await s.session.prompt('composer clear')).kind, 'accepted');
  assert.deepEqual(s.host.writes.map(write => write.kind), ['paste', 'submit']);
  verifyNoReceipt(s, inputId, partial.seq);
});

test('Claude considers old-root contradictions regardless of when they flush', async (t) => {
  for (const mode of ['marker-before-first-end', 'root-before-first-end', 'end-before-first-end',
    'root-new-parent-control', 'root-old-parent-first', 'timed-old-parent-control', 'end-unique-control',
    'late-timed-old-parent', 'end-before-parent'] as const) await t.test(mode, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.promptVerified(body, { inputId });
    const root = s.input();
    const answer = s.final(root.uuid);
    const later = s.input('next round', randomUUID(), 650);
    const link = s.final(root.uuid, { reason: 'tool_use', offset: 200 });
    const input = { ...s.input(mode.startsWith('marker') ? s.wire() : 'old branch', randomUUID(),
      mode === 'late-timed-old-parent' ? 700 : 250), parentUuid: mode === 'root-new-parent-control' ? later.uuid : root.uuid };
    const extra = mode.startsWith('end-')
      ? { ...s.final(root.uuid, { parent: mode === 'end-before-parent' ? link.uuid : root.uuid,
        offset: mode === 'end-before-parent' ? 700 : 250 }),
        message: { id: randomUUID(), role: 'assistant', stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'different native reply' }] } }
      : input;
    const contradiction = mode === 'timed-old-parent-control' || mode === 'late-timed-old-parent' || mode === 'end-before-parent'
      ? extra : { ...extra, timestamp: undefined };
    s.advance('working', 150);
    s.advance('done', 500, 1);
    s.advance('working', 600, 1);
    if (mode === 'root-old-parent-first') await s.write([root, answer, contradiction, later]);
    else if (mode === 'end-unique-control') await s.write([root, answer, later]);
    else await s.write([root, answer, later, contradiction, ...(mode === 'end-before-parent' ? [link] : [])]);
    await s.session.refresh();
    if (mode === 'end-unique-control') {
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
      assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 1);
    } else if (!mode.startsWith('end-')) verifyNoReceipt(s, inputId, sent.seq);
    else {
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'verifying');
      assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
    }
  });
});

test('future Claude roots can be deferred while late old evidence still invalidates completion', async (t) => {
  for (const mode of ['root-before-holder', 'holder-before-root', 'late-old-root-untimed', 'late-old-root-timed',
    'late-old-end-untimed', 'late-old-end-timed'] as const) await t.test(mode, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.promptVerified(body, { inputId });
    const root = s.input();
    const reply = s.final(root.uuid);
    const future = s.input('different human round', randomUUID(), 650);
    s.advance('working', 150);
    if (mode.endsWith('holder') || mode === 'holder-before-root') {
      s.advance('done', 500, 1);
      if (mode === 'holder-before-root') s.advance('working', 600, 1);
      await s.write([future]);
      await s.session.refresh();
      verifyNoReceipt(s, inputId, sent.seq);
      if (mode === 'root-before-holder') s.advance('working', 600, 1);
      await s.write([root, reply]);
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
    } else {
      await s.write([root, reply]);
      s.advance('done', 500, 1);
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
      s.advance('working', 600, 1);
      await s.write([future]);
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
      const stale = mode.includes('old-root')
        ? { ...s.input('old branch', randomUUID(), 250), parentUuid: root.uuid } : s.final(root.uuid, { offset: 250 });
      await s.write([mode.endsWith('untimed') ? { ...stale, timestamp: undefined } : stale]);
      await s.session.refresh();
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'verifying');
    }
    assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 1);
  });
});

test('Claude completion requires a single complete native chain', async (t) => {
  for (const mode of [
    'orphan-with-late-parent', 'late-backfilled-cycle', 'ordinary', 'tool-before-final', 'tool-after-final',
    'late-tool-after-final', 'orphan-tool-no-time', 'linked-tool-no-time', 'orphan-final-no-time',
    'root-end-cycle', 'backfilled-cycle', 'backfilled-valid', 'backfilled-presend', 'backfilled-after-final',
    'orphan-final-only', 'future-connected-tool', 'duplicate-marked-input', 'manual-body-only', 'unknown-type',
    'undecodable-row', 'late-malformed-row',
  ] as const) await t.test(mode, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.promptVerified(body, { inputId });
    const root = s.input(mode === 'manual-body-only' ? body : undefined);
    const end = s.final(root.uuid);
    const tool = nativeRow('assistant', randomUUID(), root.uuid, startAt + 200, {
      message: { id: randomUUID(), role: 'assistant', stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: randomUUID(), name: 'Read', input: { file_path: 'sample.txt' } }] },
    });
    const parent = s.final(root.uuid, { reason: 'tool_use', offset: 170 });
    const at = (offset: number) => new Date(startAt + offset).toISOString();
    let rows: unknown[] = [root, end];
    if (mode === 'tool-before-final' || mode.startsWith('backfilled-') || mode === 'unknown-type') {
      end.parentUuid = tool.uuid;
      rows = mode === 'tool-before-final' ? [root, tool, end] : [root, end, tool];
      if (mode === 'backfilled-presend') tool.timestamp = at(-1000);
      if (mode === 'backfilled-after-final') tool.timestamp = at(400);
      if (mode === 'unknown-type') tool.type = 'mystery';
    }
    if (mode === 'root-end-cycle' || mode.endsWith('backfilled-cycle')) root.parentUuid = end.uuid;
    if (mode === 'late-backfilled-cycle') end.parentUuid = tool.uuid;
    if (mode === 'tool-after-final' || mode === 'late-tool-after-final' || mode === 'future-connected-tool') {
      tool.parentUuid = end.uuid;
      tool.timestamp = at(mode === 'future-connected-tool' ? 700 : 400);
      if (mode !== 'late-tool-after-final') rows.push(tool);
    }
    if (mode === 'orphan-with-late-parent' || mode.endsWith('tool-no-time')) {
      tool.parentUuid = mode === 'orphan-with-late-parent' ? parent.uuid :
        mode === 'orphan-tool-no-time' ? randomUUID() : root.uuid;
      rows.push({ ...tool, timestamp: undefined });
    }
    if (mode === 'orphan-final-no-time') rows.push({ ...s.final(randomUUID()), timestamp: undefined });
    if (mode === 'orphan-final-only') end.parentUuid = randomUUID();
    if (mode === 'duplicate-marked-input') rows.push(s.input());
    if (mode === 'undecodable-row') rows.push({ ...tool, uuid: undefined });
    s.advance('working', 150);
    s.advance('done', 500, 1);
    await s.session.refresh();
    await s.write(rows);
    await s.session.refresh();
    const valid = ['ordinary', 'tool-before-final', 'backfilled-valid'].includes(mode);
    const initiallyEnded = valid || mode === 'late-tool-after-final' || mode === 'late-malformed-row';
    assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, initiallyEnded ? 'ended' : 'verifying');
    assert.equal(s.events().filter((event) => event.kind === 'turn_ended').length, initiallyEnded ? 1 : 0);
    if (mode === 'orphan-with-late-parent') await s.write([parent]);
    if (mode === 'late-backfilled-cycle' || mode === 'late-tool-after-final') await s.write([tool]);
    if (mode === 'late-malformed-row') await appendFile(s.path, 'broken JSON\n');
    await s.session.refresh();
    assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, valid ? 'ended' : 'verifying');
    assert.equal(s.events().filter((event) => event.kind === 'turn_ended').length, initiallyEnded ? 1 : 0);
    if (valid) assert.equal(s.events().filter((event) => event.kind === 'user_message').length, 1);
  });
});

test('a derived end needs the exact anchor ID, position, generation and root ancestry', async (t) => {
  for (const mode of ['valid', 'wrong ID', 'wrong byte position', 'wrong generation', 'disconnected anchor', 'root only'] as const) {
    await t.test(mode, async (t) => {
      const profile: TuiProfile = {
        ...claudeProfile,
        resolveEnd({ entries, boundary }) {
          const anchor = mode === 'root only' ? entries[0] : entries.find((entry) => entry.kind === 'link');
          assert.ok(anchor);
          return {
            kind: 'end', id: 'derived-turn-end', outcome: { kind: 'completed' }, observedAt: boundary.observedAt,
            anchor: { id: mode === 'wrong ID' ? 'wrong' : anchor.id, position: { ...anchor.position,
              end: anchor.position.end + (mode === 'wrong byte position' ? 1 : 0),
              generation: mode === 'wrong generation' ? 'other-inode' : anchor.position.generation } },
          };
        },
      };
      const s = await setup(t, false, profile);
      const inputId = randomUUID();
      const sent = await s.session.prompt(body, { inputId });
      const root = s.input();
      s.advance('working', 150);
      await s.write(mode === 'root only' ? [root] : [root, s.final(root.uuid, { reason: 'tool_use',
        parent: mode === 'disconnected anchor' ? 'unrelated' : root.uuid })]);
      s.advance('done', 500, 1);
      await s.session.refresh();
      assert.equal(s.session.inputStatus(inputId)?.receipt?.nativeMessageId, root.uuid);
      assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, mode === 'valid' ? 'ended' : 'verifying');
      assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, mode === 'valid' ? 1 : 0);
    });
  }
});

test('two idle snapshots cannot authorize a write across program generations', async (t) => {
  const s = await setup(t);
  s.host.beforeStatus = () => {
    s.host.beforeStatus = undefined;
    s.host.advance('idle', { binding: { ...s.host.binding, programEpoch: 'replacement' } });
  };
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
  assert.equal(s.host.writes.length, 0);
  assert.equal(s.session.nativeStatus().state, 'unknown');
  s.host.reconnect({ binding: s.host.binding });
  assert.equal(s.session.nativeStatus().state, 'unknown');
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
});

test('human draft and another idle turn preserve the draft and refuse all writes', async (t) => {
  const s = await setup(t);
  s.host.draft = 'human draft';
  s.host.beforeStatus = () => {
    s.host.beforeStatus = undefined;
    s.advance('working', 200);
    s.advance('idle', 400, 1);
  };
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
  assert.equal(s.host.draft, 'human draft');
  assert.equal(s.host.writes.length, 0);
});

test('ordinary OAR popup response is rejected, while verifying tracks the withheld Enter', async (t) => {
  const s = await setup(t, true);
  assert.ok(s.client);
  s.host.afterPaste = () => { s.host.popup = true; };
  const inputId = randomUUID();
  function classify(result: ControlOutcome): string {
    switch (result.kind) {
      case 'accepted': return 'accepted';
      case 'rejected': return 'rejected';
    }
  }
  const result = await s.client.prompt(body, { inputId });
  assert.equal(classify(result), 'rejected');
  const verified = await s.session.promptVerified(body, { inputId });
  assert.equal(verified.kind, 'verifying');
  assert.equal(verified.enter, 'not_sent');
  assert.equal(verified.retryable, false);
  assert.equal(result.request.body.kind === 'prompt' && result.request.body.admission, undefined);
  assert.equal(result.response.body.kind, 'rejected');
  assert.equal((result.response.body.native as { write: { submit: { outcome: string } } }).write.submit.outcome, 'zero');
  assert.equal(s.session.status().value.kind, 'idle');
  assert.equal(s.session.nativeStatus().state, 'idle');
  assert.deepEqual(s.host.writes.map((a) => a.kind), ['paste']);
  assert.equal((await s.session.promptVerified(body, { inputId })).requestId, result.requestId);
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
  assert.deepEqual(s.host.writes.map((a) => a.kind), ['paste']);
  const offset = Date.now() - startAt;
  const root = s.input(s.wire(), randomUUID(), offset + 1);
  await s.write([root, s.final(root.uuid, { offset: offset + 30 })]);
  s.advance('working', offset + 20);
  s.advance('done', offset + 50, 1);
  await s.session.refresh();
  verifyNoReceipt(s, inputId, result.seq);
});

test('lost Enter keeps the same attempt pending even when native input arrives', async (t) => {
  for (const arrives of [false, true]) {
    await t.test(arrives ? 'late stdout/native input arrives' : 'no Enter or receipt evidence', async (t) => {
      const s = await setup(t);
      const inputId = randomUUID();
      s.host.afterSubmit = () => ({ kind: 'unknown', reason: 'receipt_lost' });
      const [first, repeated] = await Promise.all([
        s.session.promptVerified(body, { inputId }), s.session.promptVerified(body, { inputId }),
      ]);
      assert.equal(first.kind, 'verifying');
      assert.equal(repeated.requestId, first.requestId);
      assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste', 'submit']);
      if (arrives) {
        const root = s.input();
        s.advance('working', 200);
        await s.write([root, s.final(root.uuid)]);
        s.advance('idle', 400, 1);
        await s.session.refresh();
      }
      verifyNoReceipt(s, inputId, first.seq);
      assert.equal(s.session.inputStatus(inputId)?.written, false);
      assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste', 'submit']);
    });
  }
});

test('definitive Enter refusal cannot attribute a later manual submission with the copied marker', async (t) => {
  const s = await setup(t);
  s.host.submit = async () => ({ kind: 'refused', reason: 'zero_enter' });
  const inputId = randomUUID();
  const result = await s.session.promptVerified(body, { inputId });
  const root = s.input();
  await s.write([root, s.final(root.uuid)]);
  s.advance('working', 200);
  s.advance('done', 400, 1);
  await s.session.refresh();
  assert.equal(result.kind, 'verifying');
  verifyNoReceipt(s, inputId, result.seq);
  assert.deepEqual(s.host.writes.map((a) => a.kind), ['paste']);
});

test('same human text, assistant quote, copied or modified marker and competing roots do not bind', async (t) => {
  const scenarios = ['same human text', 'assistant quote', 'duplicate marker', 'modified digest',
    'parallel root before marker', 'parallel root after marker', 'marked input outside native time'] as const;
  for (const scenario of scenarios) await t.test(scenario, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.prompt(body, { inputId });
    const root = s.input();
    const wrong = s.input(body);
    const rows = scenario === 'same human text' ? [wrong, s.final(wrong.uuid)] :
      scenario === 'assistant quote' ? [wrong, {
        ...s.final(wrong.uuid), message: { id: 'quoted', role: 'assistant', stop_reason: 'end_turn',
          content: [{ type: 'text', text: s.wire() }] },
      }] :
      scenario === 'duplicate marker' ? [root, s.input(), s.final(root.uuid)] :
      scenario === 'modified digest' ? [s.input(s.wire() + ' extra'), s.final(root.uuid)] :
      scenario === 'parallel root before marker' ? [wrong, root, s.final(root.uuid)] :
      scenario === 'parallel root after marker' ? [root, s.final(root.uuid), wrong] :
      [s.input(s.wire(), root.uuid, -100), s.final(root.uuid)];
    s.advance('working', 150);
    await s.write(rows);
    s.advance('done', 450, 1);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, sent.seq);
  });
});

test('missing end marker, synthetic thinking and wrong native parent cannot finish a turn', async (t) => {
  for (const scenario of ['no stop', 'thinking', 'wrong parent', 'stop sequence', 'sidechain', 'old native ID']) {
    await t.test(scenario, async (t) => {
      const s = await setup(t);
      const inputId = randomUUID();
      const result = await s.session.prompt(body, { inputId });
      const root = s.input();
      const final = scenario === 'no stop' ? s.final(root.uuid, { reason: 'tool_use' }) :
        scenario === 'thinking' ? s.final(root.uuid, { type: 'thinking' }) :
        scenario === 'wrong parent' ? s.final(root.uuid, { parent: randomUUID() }) :
        scenario === 'stop sequence' ? s.final(root.uuid, { reason: 'stop_sequence' }) :
        scenario === 'sidechain' ? { ...s.final(root.uuid), isSidechain: true } :
        { ...s.final(root.uuid), sessionId: 'old-session' };
      s.advance('working', 200);
      await s.write([root, final]);
      s.advance('done', 400, 1);
      await s.session.refresh();
      assert.equal(s.events().filter((e) => e.kind === 'user_message' && e.inputId === inputId).length, 1);
      assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
      assert.equal(s.session.turnEndAfter(result.seq, inputId).kind, 'verifying');
    });
  }
});

test('same-root authentication, provider errors and native interruption end exactly that input once', async (t) => {
  for (const kind of ['auth', 'provider', 'aborted'] as const) await t.test(kind, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const sent = await s.session.prompt(body, { inputId });
    const root = s.input();
    await s.write([root]);
    s.advance('working', 200);
    if (kind === 'aborted') {
      assert.equal((await s.session.abort()).kind, 'accepted');
      assert.equal(s.host.writes.filter((r) => r.kind === 'interrupt').length, 1);
      assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
      await s.write([nativeRow('user', randomUUID(), root.uuid, startAt + 300, {
        interruptedMessageId: 'native-marker', message: { role: 'user', content: '[Request interrupted by user]' },
      })]);
      s.advance('idle', 400, 1);
    } else {
      await s.write([{ ...s.final(root.uuid), isApiErrorMessage: true, apiErrorStatus: kind === 'auth' ? 401 : 503 }]);
      s.advance('error', 400, 1);
    }
    await s.session.refresh();
    const ended = s.session.turnEndAfter(sent.seq, inputId);
    assert.equal(ended.kind, 'ended');
    assert.equal(ended.outcome.kind, kind === 'aborted' ? 'aborted' : 'failed');
    if (ended.outcome.kind === 'failed') assert.equal(ended.outcome.failure, kind);
    assert.equal(ended.text, undefined);
    assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 1);
  });
});

test('abort cannot target an unowned manual working round', async (t) => {
  const s = await setup(t);
  s.advance('working', 200);
  assert.equal((await s.session.abort()).kind, 'rejected');
  assert.equal(s.host.writes.length, 0);
});

test('stream gap followed by idle snapshot restores present state and never accounts the old input', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  const send = await s.session.prompt(body, { inputId });
  const root = s.input();
  s.advance('working', 150);
  s.host.disconnect();
  assert.equal(s.session.nativeStatus().state, 'unknown');
  await s.write([root, s.final(root.uuid)]);
  s.host.reconnect({ state: 'idle', turn: 1, observedAt: startAt + 500 });
  await s.session.refresh();
  assert.equal(s.session.nativeStatus().state, 'idle');
  assert.equal(s.session.nativeStatus().historicalGap, true);
  verifyNoReceipt(s, inputId, send.seq);
  assert.equal((await s.session.prompt(body)).kind, 'rejected');
  assert.equal(s.host.writes.length, 2);
});

test('partial JSONL can settle late, but inode replacement and rewrite cannot', async (t) => {
  for (const situation of ['half line', 'replace inode', 'rewrite prefix']) await t.test(situation, async (t) => {
    const s = await setup(t);
    await s.write([s.input('prefix')]);
    const inputId = randomUUID();
    const send = await s.session.prompt(body, { inputId });
    const root = s.input();
    const terminal = s.final(root.uuid);
    s.advance('working', 150);
    if (situation === 'replace inode') {
      await rename(s.path, s.path + '.old');
      await writeFile(s.path, jsonl([root, terminal]));
    } else if (situation === 'rewrite prefix') {
      await writeFile(s.path, jsonl([s.input('modified prefix'), root, terminal]));
    } else {
      await appendFile(s.path, jsonl([root]) + JSON.stringify(terminal));
    }
    s.advance('done', 400, 1);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, send.seq);
    if (situation === 'half line') {
      await appendFile(s.path, '\n');
      await s.session.refresh();
      assert.equal(s.session.turnEndAfter(send.seq, inputId).kind, 'ended');
    }
  });
});

test('a late native end cannot borrow the next host working boundary', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  const sent = await s.session.prompt(body, { inputId });
  s.advance('working', 150);
  s.advance('idle', 250, 1);
  s.advance('working', 300, 1);
  const root = s.input();
  await s.write([root, s.final(root.uuid)]);
  s.advance('done', 500, 2);
  await s.session.refresh();
  assert.equal(s.session.inputStatus(inputId)?.receipt?.nativeMessageId, root.uuid);
  assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'verifying');
  assert.equal(s.events().filter((e) => e.kind === 'turn_ended').length, 0);
});

test('retained historical input is paged', async (t) => {
  const s = await setup(t);
  await s.write([s.input('existing 1'), s.input('existing 2')]);
  const page = await s.session.history(undefined, 1);
  assert.ok('entries' in page);
  assert.equal(page.more, true);
  const tail = await s.session.history(page.cursor);
  assert.ok('entries' in tail);
  assert.equal(tail.entries.length, 1);
  assert.equal(tail.more, false);
});

test('a second registered owner cannot use an unresolved prompt after detach', async (t) => {
  const s = await setup(t, true);
  s.host.afterPaste = () => { s.host.popup = true; };
  const inputId = randomUUID();
  const sent = await s.session.prompt(body, { inputId });
  assert.equal(sent.kind, 'rejected');
  const successor = new MockPtyHost(s.host.binding, s.path);
  const runtime = cubeRuntimes(async () => ({ host: successor })).require('tui');
  assert.ok(runtime.installation);
  const installation = await runtime.installation();
  if (installation.kind !== 'available') assert.fail('installation unavailable');
  await assert.rejects(runtime.session(installation, { cwd: binding.cwd }), /already has an owner/u);
  await s.session.dispose();
  const reopened = await runtime.session(installation, { cwd: binding.cwd, resume: binding.nativeId });
  assert.ok(isTuiSession(reopened));
  t.after(() => reopened.dispose());
  assert.equal((await reopened.prompt(body)).kind, 'rejected');
  assert.equal(successor.writes.length, 0);
  assert.equal(reopened.inputStatus(inputId)?.requestId, sent.requestId);
  assert.deepEqual(await reopened.awaitTurnEnd(sent.seq, inputId, 5), { kind: 'verifying', reason: 'enter_withheld' });
  const replay = await reopened.prompt(body, { inputId });
  assert.equal(replay.response.body.kind, 'rejected');
  assert.equal((replay.response.body.native as { requestId: string }).requestId, sent.requestId);
  const resolution = { requestId: sent.requestId, operator: 'fixture-operator', evidence: 'screen: draft cleared' };
  assert.throws(() => reopened.resolveInput(inputId, { ...resolution, evidence: ' ' }));
  assert.equal(reopened.resolveInput(inputId, resolution).state, 'resolved');
  assert.deepEqual(reopened.turnEndAfter(sent.seq, inputId), { kind: 'resolved', resolution });
  const resolvedReplay = await reopened.prompt(body, { inputId });
  assert.equal(resolvedReplay.response.body.kind, 'rejected');
  assert.equal((resolvedReplay.response.body.native as { requestId: string }).requestId, sent.requestId);
  assert.equal(successor.writes.length, 0);
  assert.equal((await reopened.prompt('new input')).kind, 'accepted');
});

test('a reopened session can settle late JSONL with the previous open’s covered round', async (t) => {
  const s = await setup(t, true);
  const inputId = randomUUID();
  const sent = await s.session.prompt(body, { inputId });
  const root = s.input(s.wire(), randomUUID(), Date.now() - startAt + 1);
  s.host.advance('working', { observedAt: Date.now() + 20 });
  await s.write([root]);
  await s.session.refresh();
  assert.equal(s.events().filter((e) => e.kind === 'user_message').length, 1);
  s.host.advance('done', { turn: 1, observedAt: Date.now() + 200 });
  await s.session.refresh();
  await s.session.dispose();
  const successor = new MockPtyHost(s.host.binding, s.path, s.host.snapshot);
  const runtime = cubeRuntimes(async () => ({ host: successor })).require('tui');
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  const reopened = await runtime.session(installation, { cwd: binding.cwd, resume: binding.nativeId });
  assert.ok(isTuiSession(reopened));
  t.after(() => reopened.dispose());
  assert.equal(reopened.inputStatus(inputId)?.receipt?.nativeMessageId, root.uuid);
  assert.equal(reopened.turnEndAfter(sent.seq, inputId).kind, 'verifying');
  await s.write([s.final(root.uuid, { offset: Date.parse(root.timestamp) - startAt + 30 })]);
  await reopened.refresh();
  assert.equal(reopened.turnEndAfter(sent.seq, inputId).kind, 'ended');
  assert.equal(reopened.records().flatMap((r) => eventsOf(r)).filter((e) => e.kind === 'user_message').length, 0);
  const replay = await reopened.prompt(body, { inputId });
  assert.equal(replay.response.body.kind, 'rejected');
  assert.equal((replay.response.body.native as { requestId: string }).requestId, sent.requestId);
  assert.equal(successor.writes.length, 0);
});

test('same ID may retry a confirmed zero-write busy outcome after the terminal goes idle', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  s.advance('working', 100);
  const busy = await s.session.prompt(body, { inputId });
  assert.equal(busy.kind === 'rejected' && busy.code, 'busy');
  assert.equal(s.host.writes.length, 0);
  s.advance('idle', 200, 1);
  const retry = await s.session.prompt(body, { inputId });
  assert.equal(retry.kind, 'accepted');
  assert.notEqual(retry.requestId, busy.requestId);
  assert.deepEqual(s.host.writes.map((a) => a.kind), ['paste', 'submit']);
});

test('working may arrive within submit before the write receipt and still be verified', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  s.host.afterSubmit = () => { s.advance('working', 150); return { kind: 'accepted' }; };
  const sent = await s.session.promptVerified(body, { inputId });
  assert.equal(sent.kind, 'accepted');
  assert.equal(s.session.status().value.kind, 'running');
  const root = s.input();
  await s.write([root, s.final(root.uuid)]);
  s.advance('done', 500, 1);
  await s.session.refresh();
  assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
});

test('failed dispose retries host cleanup before releasing the borrowed handle', async (t) => {
  const s = await setup(t, true);
  let calls = 0;
  Object.assign(s.host, { dispose() { if (++calls === 1) throw new Error('fixture cleanup failed'); } });
  const runtime = cubeRuntimes(async () => ({ host: new MockPtyHost(s.host.binding, s.path) })).require('tui');
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  await assert.rejects(s.session.dispose(), /fixture cleanup failed/u);
  const secondOwner = runtime.session(installation, { cwd: binding.cwd });
  const attempt = async () => { const opened = await secondOwner; await opened.dispose(); };
  await assert.rejects(attempt(), /already has an owner/u);
  await s.session.dispose();
  assert.equal(calls, 2);
  assert.deepEqual(s.session.records().filter((r) => r.kind === 'response').map((r) => r.body.kind), ['rejected', 'released']);
});

test('Enter is reported written only when the holder confirms submission', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  let duringSubmit: boolean | undefined;
  s.host.afterSubmit = () => { duringSubmit = s.session.inputStatus(inputId)?.written; };
  const result = await s.session.prompt(body, { inputId });
  assert.equal(duringSubmit, false);
  assert.equal(result.kind, 'accepted');
  assert.equal(s.session.inputStatus(inputId)?.written, true);
});

test('reopen reclaims completed bodies while retaining the no-replay identity', async (t) => {
  const s = await setup(t, true);
  const text = 'large completed input '.repeat(200);
  const inputId = randomUUID();
  const sent = await s.session.prompt(text, { inputId });
  const at = Date.now();
  const root = s.input(s.wire(), randomUUID(), at - startAt + 1);
  s.host.advance('working', { observedAt: at + 20 });
  await s.write([root, s.final(root.uuid, { offset: at - startAt + 30 })]);
  s.host.advance('done', { turn: 1, observedAt: at + 40 });
  await s.session.refresh();
  assert.equal(s.session.turnEndAfter(sent.seq, inputId).kind, 'ended');
  await s.session.dispose();
  const next = new MockPtyHost(s.host.binding, s.path);
  const runtime = cubeRuntimes(async () => ({ host: next })).require('tui');
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  const reopened = await runtime.session(installation, { cwd: binding.cwd, resume: binding.nativeId, retainedBytes: 1024 });
  assert.ok(isTuiSession(reopened));
  t.after(() => reopened.dispose());
  const old = reopened.turnEndAfter(sent.seq, inputId);
  assert.equal(old.kind === 'ended' ? old.text : undefined, undefined);
  const replay = await reopened.prompt(text, { inputId });
  assert.equal(replay.kind, 'rejected');
  assert.notEqual(replay.requestId, sent.requestId);
  assert.deepEqual(next.writes, []);
});

test('a lost send response is recovered by holder action id without a second send', async (t) => {
  const s = await setup(t);
  const actions: [string, string][] = [];
  const send = s.host.send.bind(s.host);
  let receipt: HolderSendResult;
  s.host.send = async (sessionId, actionId, text, expect) => {
    actions.push([sessionId, actionId]);
    receipt = await send(sessionId, actionId, text, expect);
    throw new Error('lost send response');
  };
  Object.assign(s.host, { async getSendReceipt(sessionId: string, actionId: string) {
    assert.deepEqual([sessionId, actionId], actions[0]);
    return receipt;
  } });
  const inputId = randomUUID();
  const result = await s.session.promptVerified(body, { inputId });
  assert.equal(result.kind, 'verifying');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(s.session.inputStatus(inputId)?.enter, 'written');
  assert.deepEqual(actions, [[s.host.binding.address, sha256(JSON.stringify([s.host.binding.nativeId, inputId]))]]);
  assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste', 'submit']);
});

test('only a final holder result permits native reconciliation after response loss', async (t) => {
  for (const mode of ['holder submitted', 'still missing'] as const) await t.test(mode, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const pasted = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const publish = Promise.withResolvers<void>();
    const send = s.host.send.bind(s.host);
    let sends = 0;
    let pending!: Promise<HolderSendResult>;
    s.host.afterPaste = () => { pasted.resolve(); return resume.promise; };
    s.host.send = async (...args) => {
      sends++;
      pending = send(...args);
      await pasted.promise;
      throw new Error('lost send response');
    };
    Object.assign(s.host, { async getSendReceipt(_sessionId: string, actionId: string): Promise<HolderSendResult> {
      if (mode === 'holder submitted') { await publish.promise; return pending; }
      const size = Buffer.byteLength(s.wire());
      return { actionId, outcome: 'pasted', paste: { outcome: 'full', requested: size, written: size },
        submit: { outcome: 'unknown', requested: null, written: null, reason: 'receipt_missing' } };
    } });
    const result = await s.session.promptVerified(body, { inputId });
    const initialEnter = s.session.inputStatus(inputId)?.enter;
    assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste']);
    resume.resolve();
    assert.equal((await pending).outcome, 'submitted');
    const root = s.input();
    s.advance('working', 150);
    await s.write([root, s.final(root.uuid)]);
    s.advance('done', 500, 1);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, result.seq);
    // The test records the native turn before returning its holder reply.
    publish.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await s.session.refresh();
    assert.equal(initialEnter, 'unknown');
    if (mode === 'still missing') verifyNoReceipt(s, inputId, result.seq);
    else {
      assert.equal(s.session.inputStatus(inputId)?.enter, 'written');
      assert.equal(s.session.turnEndAfter(result.seq, inputId).kind, 'ended');
      assert.equal(s.events().filter((event) => event.kind === 'user_message').length, 1);
    }
    assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste', 'submit']);
    assert.equal(sends, 1);
  });
});

test('an unsettled holder send cannot claim a copied draft submitted by a human', async (t) => {
  for (const order of ['before root', 'after root', 'after done'] as const) await t.test(order, async (t) => {
    const s = await setup(t);
    const inputId = randomUUID();
    const pasted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const send = s.host.send.bind(s.host);
    let pending!: Promise<HolderSendResult>;
    let sends = 0;
    let reads = 0;
    s.host.afterPaste = () => { pasted.resolve(); return release.promise; };
    s.host.submit = async () => ({ kind: 'refused', reason: 'zero_enter' });
    s.host.send = async (...args) => {
      sends++;
      pending = send(...args);
      await pasted.promise;
      throw new Error('lost send response');
    };
    Object.assign(s.host, { async getSendReceipt(sessionId: string, actionId: string): Promise<HolderSendResult> {
      reads++;
      const final = await pending;
      assert.deepEqual([sessionId, actionId], [s.host.binding.address, final.actionId]);
      return final;
    } });
    const result = await s.session.promptVerified(body, { inputId });
    const settle = async () => {
      release.resolve();
      assert.equal((await pending).submit.outcome, 'zero');
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(s.session.inputStatus(inputId)?.enter, 'not_sent');
    };
    if (order === 'before root') await settle();
    const root = s.input();
    s.host.draft = '';
    s.advance('working', 150);
    await s.write([root]);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, result.seq);
    if (order === 'after root') await settle();
    await s.write([s.final(root.uuid)]);
    s.advance('done', 500, 1);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, result.seq);
    if (order === 'after done') await settle();
    await s.session.refresh();
    verifyNoReceipt(s, inputId, result.seq);
    assert.deepEqual(s.host.writes.map((write) => write.kind), ['paste']);
    assert.equal(sends, 1);
    assert.equal(reads, 1);
  });
});

test('a suspended receipt lookup leaves refresh and later requests responsive', async (t) => {
  const s = await setup(t);
  const inputId = randomUUID();
  const held = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<void>();
  const send = s.host.send.bind(s.host);
  s.host.send = async (...args) => { await send(...args); throw new Error('lost send response'); };
  let reads = 0;
  let signal: AbortSignal | undefined;
  Object.assign(s.host, { async getSendReceipt(_sessionId: string, actionId: string, cancellation?: AbortSignal): Promise<HolderSendResult> {
    signal = cancellation;
    lookup.resolve();
    if (++reads > 1 || signal) await held.promise;
    return { actionId, outcome: 'pasted', paste: { outcome: 'full', requested: 1, written: 1 },
      submit: { outcome: 'unknown', requested: null, written: null, reason: 'receipt_missing' } };
  } });
  const prompt = await s.session.promptVerified(body, { inputId });
  await lookup.promise;
  const bounded = <T>(work: Promise<T>) => Promise.race([work, new Promise<'blocked'>((resolve) => {
    setTimeout(() => resolve('blocked'), 75);
  })]);
  try {
    assert.equal(await bounded(s.session.refresh().then(() => 'refreshed')), 'refreshed');
    s.session.resolveInput(inputId, { requestId: prompt.requestId, operator: 'operator', evidence: 'terminal checked' });
    assert.equal(signal?.aborted, true);
    s.host.send = send;
    const fresh = await bounded(s.session.prompt('fresh').then((value) => value.kind));
    assert.equal(fresh, 'accepted');
  } finally {
    held.resolve();
  }
});

test('a late receipt cannot release a pending attempt after timeout or dispose', async (t) => {
  for (const mode of ['timeout', 'dispose'] as const) await t.test(mode, async (t) => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    const s = await setup(t);
    const inputId = randomUUID();
    const final = Promise.withResolvers<HolderSendResult>();
    const send = s.host.send.bind(s.host);
    let result!: HolderSendResult;
    let signal: AbortSignal | undefined;
    s.host.send = async (...args) => {
      result = await send(...args);
      throw new Error('lost send response');
    };
    Object.assign(s.host, { getSendReceipt(_address: string, _actionId: string, cancellation?: AbortSignal) {
      signal = cancellation;
      return final.promise;
    } });
    const prompt = await s.session.promptVerified(body, { inputId });
    const root = s.input();
    s.advance('working', 150);
    await s.write([root, s.final(root.uuid)]);
    s.advance('done', 500, 1);
    await s.session.refresh();
    verifyNoReceipt(s, inputId, prompt.seq);
    if (mode === 'timeout') deadline.abort(new DOMException('lookup timed out', 'TimeoutError'));
    else await s.session.dispose();
    assert.equal(signal?.reason?.name, mode === 'timeout' ? 'TimeoutError' : 'AbortError');
    final.resolve(result);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await s.session.refresh();
    verifyNoReceipt(s, inputId, prompt.seq);
    assert.equal(s.session.inputStatus(inputId)?.enter, 'unknown');
  });
});

test('lookup failures and uncertain stage receipts cannot claim native input', async (t) => {
  for (const mode of ['throw', 'reject', 'unavailable', 'missing', 'unknown submit', 'wrong ID', 'partial paste'] as const) {
    await t.test(mode, async (t) => {
      const s = await setup(t);
      const inputId = randomUUID();
      const send = s.host.send.bind(s.host);
      let physical!: HolderSendResult;
      let sends = 0;
      let reads = 0;
      if (mode === 'unknown submit') s.host.afterSubmit = () => ({ kind: 'unknown', reason: 'submit_effect_unknown' });
      else s.host.submit = async () => ({ kind: 'refused', reason: 'zero_enter' });
      s.host.send = async (...args) => {
        sends++;
        physical = await send(...args);
        throw new Error('lost response after holder send');
      };
      Object.assign(s.host, { getSendReceipt(_address: string, actionId: string): Promise<HolderSendResult> {
        reads++;
        assert.equal(actionId, physical.actionId);
        if (mode === 'throw') throw new Error('read failed');
        if (mode === 'reject') return Promise.reject(new Error('read failed'));
        if (mode === 'wrong ID') return Promise.resolve({ ...physical, actionId: randomUUID() });
        if (mode === 'unknown submit') return Promise.resolve(physical);
        if (mode === 'partial paste') return Promise.resolve({ ...physical, outcome: 'unknown',
          paste: { outcome: 'partial', requested: 2, written: 1, reason: 'partial_write' } });
        const unknown = { outcome: 'unknown', requested: null, written: null,
          reason: mode === 'unavailable' ? 'receipt_store_unavailable' : 'receipt_missing' } as const;
        return Promise.resolve({ actionId, outcome: 'unknown', paste: unknown, submit: unknown });
      } });
      const prompt = await s.session.promptVerified(body, { inputId });
      const root = s.input();
      s.host.draft = '';
      s.advance('working', 150);
      await s.write([root, s.final(root.uuid)]);
      s.advance('done', 500, 1);
      await s.session.refresh();
      assert.equal(s.session.inputStatus(inputId)?.enter, mode === 'partial paste' ? 'not_sent' : 'unknown');
      verifyNoReceipt(s, inputId, prompt.seq);
      assert.equal(sends, 1);
      assert.equal(reads, 1);
      assert.deepEqual(s.host.writes.map((write) => write.kind), mode === 'unknown submit' ? ['paste', 'submit'] : ['paste']);
    });
  }
});

test('direct and recovered final receipts publish the same input state', async (t) => {
  for (const mode of ['zero direct', 'zero recovered', 'submitted direct', 'submitted recovered'] as const) {
    await t.test(mode, async (t) => {
      const s = await setup(t);
      const inputId = randomUUID();
      const send = s.host.send.bind(s.host);
      let physical!: HolderSendResult;
      s.host.popup = mode.startsWith('zero');
      s.host.send = async (...args) => {
        physical = await send(...args);
        if (mode.endsWith('recovered')) throw new Error('lost send response');
        return physical;
      };
      Object.assign(s.host, { getSendReceipt: async () => physical });
      await s.session.promptVerified(body, { inputId });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const expected = mode.startsWith('zero')
        ? { state: 'refused', enter: 'not_sent', reason: 'paste_fence_changed' }
        : { state: 'verifying', enter: 'written', reason: 'native_receipt_pending' };
      const status = s.session.inputStatus(inputId);
      assert.deepEqual({ state: status?.state, enter: status?.enter, reason: status?.reason }, expected);
      const frame = s.session.records().findLast((r) => r.kind === 'frame' && r.body.type === 'tui/input');
      assert.ok(frame?.kind === 'frame');
      const evidence = (frame.body.native as { evidence: typeof expected }).evidence;
      assert.deepEqual({ state: evidence.state, enter: evidence.enter, reason: evidence.reason }, expected);
      assert.deepEqual(s.host.writes.map((write) => write.kind), mode.startsWith('zero') ? [] : ['paste', 'submit']);
    });
  }
});
