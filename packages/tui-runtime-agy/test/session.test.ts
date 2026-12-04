import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MockPtyHost } from '../../tui-runtime/src/mock-pty-host.ts';
import { cubeRuntimes, isTuiSession } from '../../tui-runtime/src/index.ts';
import { createTuiSession } from '../../tui-runtime/src/session.ts';
import { sameFence, type PtyBinding } from '../src/pty-host.ts';
import {
  agyProfile, agySnapshotFailure, classifyAgyFailure, classifyAgyScreen, decodeAgyEntry, decodeAgyStop, inspectAgyDraft,
  type AgySnapshot, type AgyTerminal, type AgyFailure,
} from '../src/agy/index.ts';

const binding: PtyBinding = {
  coreId: 'test', address: 't31', createdMs: 1, pid: 41, programEpoch: 'p1', cwd: '/fixture',
  nativeId: 'c1', profile: 'agy',
};
const composer = ['────────────', '>', '────────────', '? for shortcuts'];
const permission = ['Run this command?', '> 1. Yes, run command', '2. No, deny', '↑/↓ · enter confirm'];
const plain = '用原文回执 🌌\n保留空白  ';
const initialTime = 1_800_000_000_000;
const fullyIdle = { fullyIdle: true, continuationActive: false, backgroundBusy: false } as const;

async function setup(t: TestContext, offset = 0, filename = 'transcript_full.jsonl') {
  const dir = await mkdtemp(fileURLToPath(new URL('../.test-agy-', import.meta.url)));
  const transcript = join(dir, filename);
  await writeFile(transcript, '');
  let time = initialTime + offset;
  let releases = 0;
  const host = Object.assign(new MockPtyHost(binding, transcript, { observedAt: time }), {
    releaseWrite() { releases++; },
  });
  let visible = composer;
  host.inspectDraft = async (expected, pastedText) => {
    const snapshot: AgySnapshot = host.snapshot;
    if (!sameFence(expected, snapshot) || snapshot.state !== 'idle') return 'unknown';
    const { agy } = snapshot;
    if (agy?.fullyIdle === false || agy?.continuationActive === true || agy?.backgroundBusy === true ||
        agySnapshotFailure(snapshot)) return 'blocked';
    return inspectAgyDraft(visible, true, host.draft, pastedText);
  };
  const session = createTuiSession(host, agyProfile, { pollMs: 30_000, now: () => time });
  t.after(async () => {
    try { await session.dispose(); } finally { await rm(dir, { recursive: true, force: true }); }
  });
  const inputId = randomUUID();
  const prompt = () => session.promptVerified(plain, { inputId });
  const advance = (state: AgySnapshot['state'], turn: number, agy?: AgySnapshot['agy']) =>
    host.advance(state, { turn, observedAt: ++time, ...{ agy } });
  async function rows(entries: readonly (readonly [number, Record<string, unknown>])[]) {
    await appendFile(transcript, entries.map(([step, fields]) => JSON.stringify({
      step_index: step, created_at: new Date(++time).toISOString(), ...fields,
    }) + '\n').join(''));
  }
  const row = (step: number, fields: Record<string, unknown>) => rows([[step, fields]]);
  const rootFields = (paste: string, fields: Record<string, unknown> = {}) => ({
    type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: `<USER_REQUEST>\n${paste}\n</USER_REQUEST>`, ...fields,
  });
  const root = (step: number, paste: string, fields?: Record<string, unknown>) => row(step, rootFields(paste, fields));
  const duplicate = (step: number, paste: string, fields?: Record<string, unknown>) =>
    rows([[step, rootFields(paste, fields)], [step + 1, rootFields(paste, fields)]]);
  const answer = (step: number, content = '原生回复 ✅', fields: Record<string, unknown> = {}) =>
    row(step, { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content, ...fields });
  const settleRound = (terminal?: AgyTerminal, rest: AgySnapshot['agy'] = fullyIdle, turn = 1) =>
    advance('done', turn, { ...rest, terminal });
  const matched = () => {
    const written = host.writes.find((write) => write.kind === 'paste')?.text;
    assert.ok(written);
    return written;
  };
  const outcome = (seq: number) => session.turnEndAfter(seq, inputId);
  const semanticEvents = () => session.records().flatMap((record) =>
    record.kind === 'frame' ? record.body.events ?? [] : []);
  t.assert.equal(host.writes.length, 0);
  return { host, session, prompt, root, duplicate, answer, row, rows, rootFields, outcome, matched, settleRound, advance,
    inputId, semanticEvents, transcript, releases: () => releases,
    setTime: (value: number) => { time = value; }, show: (screen: string[]) => { visible = screen; } };
}

const terminal = (inputStep = 0, finalStep = 1): AgyTerminal => ({
  kind: 'completed', nativeId: binding.nativeId, inputStep, finalStep, terminationReason: 'NO_TOOL_CALL',
});

async function checkNoResult(f: Awaited<ReturnType<typeof setup>>, seq: number, received = false) {
  await f.session.refresh();
  assert.equal(f.outcome(seq).kind, 'verifying');
  assert.equal(f.semanticEvents().filter((event) => event.kind === 'turn_ended').length, 0);
  assert.equal(f.semanticEvents().filter((event) => event.kind === 'user_message').length, received ? 1 : 0);
}

async function completeControl(t: TestContext) {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  f.settleRound(terminal());
  await f.session.refresh();
  assert.equal(f.outcome(written.seq).kind, 'ended');
  assert.equal(f.semanticEvents().filter((e) => e.kind === 'turn_ended').length, 1);
}

test('receipt plus independent scoped Stop and host done settles through the actual OAR session', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  assert.equal(written.kind, 'accepted');
  assert.deepEqual(f.host.writes.map((write) => write.kind), ['paste', 'submit']);
  assert.deepEqual(f.session.inputStatus(f.inputId)?.stages, ['input_accepted']);
  assert.match(f.matched(), /^\[tui-oar:v1 attempt=[\da-f-]{36} input=[\da-f-]{36} sha256=[\da-f]{64}\]\n/);
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  await checkNoResult(f, written.seq, true);
  const native = decodeAgyStop({
    hookEventName: 'Stop', conversationId: binding.nativeId, cwd: binding.cwd, transcriptPath: f.transcript,
    terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false,
  }, { binding, transcriptPath: f.transcript, inputStep: 0, finalStep: 1 });
  assert.ok(native?.terminal);
  f.settleRound(native.terminal, { ...native, backgroundBusy: false });
  await f.session.refresh();
  await f.session.refresh();
  const end = f.outcome(written.seq);
  assert.ok(end.kind === 'ended');
  assert.deepEqual(end.outcome, { kind: 'completed' });
  assert.equal(end.text, '原生回复 ✅');
  assert.deepEqual(f.session.inputStatus(f.inputId)?.stages, ['input_accepted', 'turn_started']);
  const events = f.semanticEvents();
  assert.equal(events.filter((event) => event.kind === 'turn_ended').length, 1);
  assert.ok(events.some((event) => event.kind === 'user_message' && event.inputId === f.inputId && event.input === plain));
  assert.equal(f.outcome(written.seq + 1).kind, 'verifying');
});

test('permission during a turn preserves a single owned root', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  f.advance('blocked', 1);
  await checkNoResult(f, written.seq, true);
  f.advance('working', 1);
  await f.answer(1);
  f.settleRound(terminal(), fullyIdle, 2);
  await f.session.refresh();
  assert.equal(f.outcome(written.seq).kind, 'ended');
  assert.equal(f.semanticEvents().filter((event) => event.kind === 'turn_active').length, 1);
});

test('same-turn explicit cancel ends aborted', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.row(1, { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE' });
  f.advance('idle', 1, { terminal: {
    kind: 'aborted', nativeId: binding.nativeId, inputStep: 0, terminationReason: 'INTERRUPTED',
  } });
  await f.session.refresh();
  const end = f.outcome(written.seq);
  assert.ok(end.kind === 'ended');
  assert.deepEqual(end.outcome, { kind: 'aborted' });
});

test('receipt and planner DONE never settle without an independent terminal result', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  f.settleRound();
  await checkNoResult(f, written.seq, true);
  assert.equal(f.session.nativeStatus().state, 'done');
  await t.test('scoped Stop completes equivalent input', completeControl);
});

const badTerminal: Record<string, { stop: AgyTerminal; state?: AgySnapshot['agy'] }> = {
  'background work still live': { stop: terminal(), state: { ...fullyIdle, backgroundBusy: true } },
  'native continuation active': { stop: terminal(), state: { ...fullyIdle, continuationActive: true } },
  'not fully idle': { stop: terminal(), state: { ...fullyIdle, fullyIdle: false } },
  'missing native flags': { stop: terminal(), state: {} },
  'Stop from another input step': { stop: terminal(7) },
  'Stop from another conversation': { stop: { ...terminal(), nativeId: 'wrong' } },
  'Stop references earlier planner step': { stop: terminal(0, 0) },
};
for (const [name, { stop, state }] of Object.entries(badTerminal)) {
  test(name, async (t) => {
    const f = await setup(t);
    const written = await f.prompt();
    f.advance('working', 0);
    await f.root(0, f.matched());
    await f.answer(1);
    f.settleRound(stop, state);
    await checkNoResult(f, written.seq, true);
    await t.test('valid idle Stop completes equivalent input', completeControl);
  });
}

test('agy assigns late steps to their root regardless of flush order or timestamp precision', async (t) => {
  for (const mode of ['before done', 'after done', 'after next root', 'untimed old step',
    'independent next round', 'independent coarse together', 'independent coarse separately'] as const) await t.test(mode, async (t) => {
    const f = await setup(t);
    const written = await f.prompt();
    f.advance('working', 0);
    await f.root(0, f.matched());
    await f.answer(1);
    const tool = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'RUNNING', tool_calls: [{ name: 'read_file' }] };
    const oldTool = () => appendFile(f.transcript, JSON.stringify({
      ...tool, step_index: 2, created_at: mode === 'untimed old step' ? undefined : new Date(initialTime + 3).toISOString(),
    }) + '\n');
    if (mode === 'before done') await oldTool();
    f.settleRound(terminal());
    await f.session.refresh();
    if (mode !== 'before done') assert.equal(f.outcome(written.seq).kind, 'ended');
    if (mode === 'after done') await oldTool();
    else {
      f.advance('working', 1);
      const coarseTool = { ...tool, created_at: new Date(initialTime).toISOString().replace('.000Z', 'Z') };
      if (mode === 'independent coarse together') {
        await f.rows([[3, f.rootFields('independent user input')], [4, coarseTool]]);
      } else {
        await f.root(3, 'independent user input');
        await f.session.refresh();
        if (mode === 'after next root') await oldTool();
        await f.row(4, mode === 'independent coarse separately' ? coarseTool : tool);
      }
      if (mode === 'untimed old step') {
        f.settleRound(undefined, fullyIdle, 2);
        f.advance('working', 2);
        await f.root(5, 'third user input');
        await f.session.refresh();
        assert.equal(f.outcome(written.seq).kind, 'ended');
        await oldTool();
      }
    }
    await f.session.refresh();
    assert.equal(f.outcome(written.seq).kind, mode === 'independent next round' ? 'ended' : 'verifying');
    assert.equal(f.semanticEvents().filter((event) => event.kind === 'user_message').length, 1);
  });
});

test('agy keeps old contradictions across recycled roots and different refresh timings', async (t) => {
  for (const mode of ['normal', 'recycled', 'recycled-late-tool', 'recycled-preobserved', 'lower-no-collision',
    'order-batched', 'order-split', 'unnumbered tool'] as const) await t.test(mode, async (t) => {
    const f = await setup(t);
    const sent = await f.prompt();
    const base = mode === 'lower-no-collision' ? 5 : 0;
    const stamp = (ms: number) => new Date(initialTime + ms).toISOString();
    const tool = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'RUNNING',
      tool_calls: [{ name: 'read_file' }], created_at: stamp(3) };
    const work = () => f.row(base + 2, tool);
    f.advance('working', 0);
    await f.root(base, f.matched());
    await f.answer(base + 1);
    f.settleRound(terminal(base, base + 1));
    await f.session.refresh();
    assert.equal(f.outcome(sent.seq).kind, 'ended');
    if (mode === 'recycled-preobserved') {
      await work();
      await f.session.refresh();
      assert.equal(f.outcome(sent.seq).kind, 'verifying');
    }
    f.advance('working', 1);
    const nextStep = mode === 'normal' || mode === 'unnumbered tool' ? base + 3 : 0;
    const next = f.rootFields('other human', { created_at: stamp(6) });
    if (mode === 'order-batched') await f.rows([[base + 2, tool], [nextStep, next]]);
    else {
      if (mode === 'order-split') {
        await work();
        await f.session.refresh();
        assert.equal(f.outcome(sent.seq).kind, 'verifying');
      }
      await f.row(nextStep, next);
      if (mode === 'normal' || mode === 'recycled-late-tool' || mode === 'lower-no-collision') await work();
      if (mode === 'unnumbered tool') await f.row(base + 2, { ...tool, step_index: undefined });
    }
    await f.session.refresh();
    await f.session.refresh();
    assert.equal(f.outcome(sent.seq).kind, 'verifying');
    assert.equal(f.semanticEvents().filter((event) => event.kind === 'turn_ended').length, 1);
  });
});

test('agy completion explains every native row between freeze and done', async (t) => {
  for (const mode of [
    'ordinary', 'manual-before', 'manual-after', 'copy-before', 'copy-after', 'numbered-copy-before',
    'tool-before', 'tool-after', 'untimed-before', 'untimed-after', 'bad-index-after', 'numbered-tool-after',
    'bad-index-before', 'unknown-type', 'backfilled-valid',
  ] as const) await t.test(mode, async (t) => {
    const f = await setup(t);
    const sent = await f.prompt();
    f.advance('working', 0);
    const stamp = (ms: number) => new Date(initialTime + ms).toISOString();
    const root = f.rootFields(f.matched(), { step_index: 5, created_at: stamp(2) });
    const end = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'answer',
      step_index: 6, created_at: stamp(3) };
    const tool = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'RUNNING', tool_calls: [{ name: 'read_file' }] };
    const isTool = /tool|untimed|bad-index|backfilled|unknown/.test(mode);
    const extra = { ...(isTool ? tool : f.rootFields(mode.includes('copy') ? f.matched() : plain)),
      created_at: mode.includes('untimed') ? undefined : stamp(3),
      step_index: mode === 'numbered-copy-before' ? 4 : mode === 'numbered-tool-after' ? 7 :
        mode.includes('bad-index') ? '?' : undefined };
    let rows: unknown[] = mode === 'ordinary' ? [root, end] : mode.endsWith('before') ? [extra, root, end] : [root, end, extra];
    const backfilled = mode === 'unknown-type' || mode === 'backfilled-valid';
    if (backfilled) {
      rows = [root, { ...end, step_index: 7, created_at: stamp(5) },
        { ...tool, type: mode === 'unknown-type' ? 'MYSTERY' : tool.type, step_index: 6, created_at: stamp(4) }];
    }
    f.setTime(initialTime + 6);
    f.settleRound(terminal(5, backfilled ? 7 : 6));
    await appendFile(f.transcript, rows.map((row) => JSON.stringify(row) + '\n').join(''));
    await f.session.refresh();
    const valid = mode === 'ordinary' || mode === 'backfilled-valid';
    assert.equal(f.outcome(sent.seq).kind, valid ? 'ended' : 'verifying');
    assert.equal(f.semanticEvents().filter((event) => event.kind === 'turn_ended').length, valid ? 1 : 0);
    if (valid) assert.equal(f.semanticEvents().filter((event) => event.kind === 'user_message').length, 1);
  });
});

test('an agy tool without original time cannot supply a positive chain', async (t) => {
  const f = await setup(t);
  const sent = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.row(1, { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', tool_calls: [{ name: 'read_file' }],
    created_at: undefined });
  await f.answer(2);
  f.settleRound(terminal(0, 2));
  await checkNoResult(f, sent.seq, true);
});

test('a later step disconnected by missing intermediate rows vetoes agy completion', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  await f.row(3, { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'RUNNING', tool_calls: [{ name: 'read_file' }] });
  f.settleRound(terminal());
  await checkNoResult(f, written.seq, true);
  await t.test('contiguous steps and scoped Stop complete', completeControl);
});

for (const mode of ['assistant quote', 'same body by hand', 'duplicate marker', 'truncated input',
  'subagent input', 'prior watermark', 'manual root before marked root'] as const) {
  test(mode, async (t) => {
    const f = await setup(t);
    if (mode === 'prior watermark') await f.root(0, plain);
    const written = await f.prompt();
    f.advance('working', 0);
    switch (mode) {
      case 'assistant quote': await f.answer(0, f.matched()); break;
      case 'same body by hand': await f.root(0, plain); break;
      case 'duplicate marker': await f.duplicate(0, f.matched()); break;
      case 'truncated input': await f.root(0, f.matched().slice(0, -5)); break;
      case 'subagent input': await f.root(0, f.matched(), { parent_conversation_id: 'parent' }); break;
      case 'prior watermark': break;
      case 'manual root before marked root':
        await f.root(0, plain);
        await f.root(1, f.matched());
        break;
    }
    const hasTwoRows = mode === 'duplicate marker' || mode === 'manual root before marked root';
    const finalStep = hasTwoRows ? 2 : 1;
    await f.answer(finalStep);
    f.settleRound(terminal(mode === 'manual root before marked root' ? 1 : 0, finalStep));
    await checkNoResult(f, written.seq);
    await f.prompt();
    assert.equal(f.host.writes.length, 2);
    await t.test('complete exact root and Stop complete equivalent input', completeControl);
  });
}

test('agy profile recognizes full and compact transcript names for its binding', async (t) => {
  const f = await setup(t);
  const matches = agyProfile.matchesTranscriptPath;
  assert.ok(matches);
  assert.equal(matches(f.transcript, binding), true);
  assert.equal(matches(f.transcript.replace('transcript_full.jsonl', 'transcript.jsonl'), binding), true);
  assert.equal(matches(f.transcript + '.other', binding), false);
  assert.equal(matches(f.transcript, { ...binding, profile: 'claude' }), false);
});

test('agy rejects an authorized transcript with the wrong format at the write entrypoint', async (t) => {
  const f = await setup(t, 0, 'fixture.other');
  const prompt = await f.session.prompt(plain);
  assert.equal(prompt.kind, 'rejected');
  assert.deepEqual(f.host.writes, []);
});

test('agy can attribute a unique new step whose whole-second timestamp overlaps the freeze', async (t) => {
  const coarse = new Date(initialTime).toISOString().replace('.000Z', 'Z');
  for (const scenario of ['unique', 'two matching steps', 'recycled step', 'previous second', 'reply before freeze'] as const) {
    await t.test(scenario, async (t) => {
      const f = await setup(t, 500);
      if (scenario === 'recycled step') await f.root(3, plain, { created_at: coarse });
      const sent = await f.prompt();
      f.advance('working', 0);
      const created_at = scenario === 'previous second' ? new Date(initialTime - 1_000).toISOString() : coarse;
      if (scenario === 'two matching steps') await f.duplicate(3, f.matched(), { created_at });
      else await f.root(3, f.matched(), { created_at });
      const finalStep = scenario === 'two matching steps' ? 5 : 4;
      await f.answer(finalStep, '原生回复 ✅', {
        created_at: scenario === 'reply before freeze' ? new Date(initialTime + 300).toISOString() : coarse,
      });
      f.settleRound(terminal(3, finalStep));
      if (scenario !== 'unique') return checkNoResult(f, sent.seq, scenario === 'reply before freeze');
      await f.session.refresh();
      assert.equal(f.outcome(sent.seq).kind, 'ended');
      assert.equal(f.semanticEvents().filter((e) => e.kind === 'user_message').length, 1);
    });
  }
});

test('a late agy root in the same timestamp bucket can still revoke an already published end', async (t) => {
  const f = await setup(t, 500);
  const created_at = new Date(initialTime).toISOString().replace('.000Z', 'Z');
  const sent = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched(), { created_at });
  await f.answer(1, '原生回复 ✅', { created_at });
  f.settleRound(terminal());
  await f.session.refresh();
  assert.equal(f.outcome(sent.seq).kind, 'ended');
  f.advance('working', 1);
  await f.root(2, f.matched(), { created_at });
  await f.session.refresh();
  assert.deepEqual(f.outcome(sent.seq), { kind: 'verifying', reason: 'multiple_native_root_candidates' });
  assert.equal(f.session.inputStatus(f.inputId)?.receipt, undefined);
});

test('quota notice plus apparent done leaves turn verifying, even with a success-like Stop', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.row(1, { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE',
    content: '⚠ Individual quota reached. Resets in 2h30m0s.' });
  await f.answer(2);
  f.settleRound(terminal(0, 2));
  await checkNoResult(f, written.seq, true);
  await t.test('without the quota notice the scoped Stop completes', completeControl);
  const history = await f.session.history();
  assert.ok('entries' in history && history.entries.some((entry) =>
    'agy' in entry && (entry as ReturnType<typeof decodeAgyEntry>)?.agy.issue?.kind === 'quota'));
});

const failures = [
  ['Error 403, this account has been suspended for violating the terms of service', { kind: 'account_disabled', status: 403 }, 'auth'],
  ['Error 403, permission denied on this resource', { kind: 'forbidden', status: 403 }, 'provider'],
  ['Error 429, Too Many Requests', { kind: 'rate_limited', status: 429 }, 'rate_limited'],
  ['Error 429, Individual quota reached', { kind: 'quota', status: 429 }, 'quota'],
  ['ECONNRESET: socket hang up', { kind: 'connection' }, 'provider'],
] as const;
for (const [error, expected, oarFailure] of failures) {
  test(`failure evidence ${expected.kind} survives a normal-looking boundary`, async (t) => {
    const failure: AgyFailure = classifyAgyFailure(error);
    assert.deepEqual(failure, expected);
    const f = await setup(t);
    const written = await f.prompt();
    f.advance('working', 0);
    await f.root(0, f.matched());
    await f.answer(1);
    f.settleRound(undefined, { ...fullyIdle, failure });
    await f.session.refresh();
    const end = f.outcome(written.seq);
    assert.ok(end.kind === 'ended' && end.outcome.kind === 'failed');
    assert.equal(end.outcome.failure, oarFailure);
    assert.equal(end.outcome.reason, expected.kind);
    assert.equal(end.text, undefined);
  });
}

test('true process exit is recorded distinctly without assigning unverified input a result', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  f.host.advance('closed', { exitCode: 17 });
  await checkNoResult(f, written.seq);
  assert.equal(f.session.nativeStatus().closed, true);
  assert.equal(f.session.nativeStatus().snapshot?.exitCode, 17);
});

test('popup after paste withholds Enter, repeated request cannot write again', async (t) => {
  const f = await setup(t);
  f.host.afterPaste = () => { f.show(permission); };
  const written = await f.prompt();
  assert.equal(written.kind, 'verifying');
  assert.deepEqual(f.host.writes.map((write) => write.kind), ['paste']);
  assert.equal(f.releases(), 1);
  assert.deepEqual(f.session.inputStatus(f.inputId)?.stages, ['input_accepted']);
  assert.equal(await f.session.promptVerified(plain, { inputId: f.inputId }).then((x) => x.kind), 'verifying');
  assert.equal((await f.session.promptVerified('another input')).kind, 'rejected');
  assert.equal(f.host.writes.length, 1);
});

test('Enter lost with unknown effect, no replay of paste or Enter', async (t) => {
  const f = await setup(t);
  f.host.afterSubmit = () => ({ kind: 'unknown', reason: 'enter_receipt_lost' });
  const written = await f.prompt();
  assert.equal(written.kind, 'verifying');
  await checkNoResult(f, written.seq);
  assert.equal((await f.prompt()).kind, 'verifying');
  assert.deepEqual(f.host.writes.map((write) => write.kind), ['paste', 'submit']);
});

test('matching native input and Stop cannot close an attempt with an unknown Enter receipt', async (t) => {
  const f = await setup(t);
  f.host.afterSubmit = () => ({ kind: 'unknown', reason: 'enter_receipt_lost' });
  const written = await f.prompt();
  assert.equal(written.kind, 'verifying');
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  f.settleRound(terminal());
  await checkNoResult(f, written.seq);
  assert.equal(f.session.inputStatus(f.inputId)?.written, false);
  assert.equal(f.host.writes.length, 2);
});

test('adjacent owned submits can share a native second without reopening the previous turn', async (t) => {
  const f = await setup(t);
  const coarse = { created_at: new Date(initialTime).toISOString().replace('.000Z', 'Z') };
  const first = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched(), coarse);
  await f.answer(1, 'first', coarse);
  f.settleRound(terminal());
  f.advance('idle', 1);
  await f.session.refresh();
  assert.equal(f.outcome(first.seq).kind, 'ended');

  const secondId = randomUUID();
  const second = await f.session.promptVerified(plain, { inputId: secondId });
  assert.equal(second.kind, 'accepted');
  f.advance('working', 1);
  const paste = f.host.writes.findLast(write => write.kind === 'paste')?.text;
  assert.ok(paste);
  await f.root(2, paste, coarse);
  await f.answer(3, 'second', coarse);
  f.settleRound(terminal(2, 3), fullyIdle, 2);
  await f.session.refresh();
  assert.equal(f.outcome(first.seq).kind, 'ended');
  assert.equal(f.session.turnEndAfter(second.seq, secondId).kind, 'ended');
});

test('mixed-precision agy rounds stay conservative when the old close is uncertain', async (t) => {
  for (const mode of ['three-precise', 'three-coarse', 'three-precise-control', 'three-coarse-control',
    'unproven', 'proven', 'unproven-tool-first', 'proven-tool-first'] as const) {
    await t.test(mode, async (t) => {
      const f = await setup(t);
      const sent = await f.prompt();
      const stamp = (ms: number) => new Date(initialTime + ms).toISOString();
      const coarse = stamp(0).replace('.000Z', 'Z');
      const tool = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'RUNNING', tool_calls: [{ name: 'read_file' }],
        created_at: mode.endsWith('-control') ? stamp(7) : coarse };
      f.advance('working', 0);
      await f.root(0, f.matched());
      await f.answer(1);
      f.settleRound(terminal());
      await f.session.refresh();
      assert.equal(f.outcome(sent.seq).kind, 'ended');
      const proven = !mode.startsWith('unproven');
      if (proven) f.advance('working', 1);
      if (mode.endsWith('tool-first')) {
        await f.row(3, tool);
        await f.session.refresh();
        assert.equal(f.outcome(sent.seq).kind, 'verifying');
      }
      await f.root(2, 'independent second root', { created_at: stamp(6) });
      if (!proven) {
        await f.session.refresh();
        if (mode.endsWith('tool-first')) assert.equal(f.outcome(sent.seq).kind, 'verifying');
      }
      if (!mode.endsWith('tool-first')) await f.row(3, tool);
      await f.session.refresh();
      assert.equal(f.outcome(sent.seq).kind, mode.endsWith('-control') ? 'ended' : 'verifying');
      if (mode.startsWith('three')) {
        await f.answer(4, 'second reply');
        f.settleRound(terminal(2, 4), fullyIdle, 2);
        f.advance('working', 2);
        await f.root(5, 'third root', { created_at: mode.startsWith('three-coarse') ? coarse : stamp(12) });
        await f.answer(6, 'third reply');
        f.settleRound(terminal(5, 6), fullyIdle, 3);
      } else if (!proven) f.advance('working', 1);
      await f.session.refresh();
      assert.equal(f.outcome(sent.seq).kind, mode === 'three-precise-control' ? 'ended' : 'verifying');
      assert.equal(f.semanticEvents().filter((event) => event.kind === 'turn_ended').length, 1);
    });
  }
});

test('disconnect plus done snapshot restores current state but cannot validate the old turn', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  f.host.disconnect();
  assert.equal(f.session.nativeStatus().state, 'unknown');
  await f.answer(1);
  f.host.reconnect({
    state: 'done', turn: 1, agy: { ...fullyIdle, terminal: terminal() },
  } as Partial<AgySnapshot>);
  await checkNoResult(f, written.seq);
  assert.equal(f.session.nativeStatus().state, 'done');
  assert.equal(f.session.nativeStatus().historicalGap, true);
  await f.prompt();
  assert.equal(f.host.writes.length, 2);
});

test('writer refuses an edited or folded draft after the paste', async (t) => {
  const f = await setup(t);
  f.host.afterPaste = () => { f.host.draft = '[Pasted content]'; };
  assert.equal((await f.prompt()).kind, 'verifying');
  assert.deepEqual(f.host.writes.map((write) => write.kind), ['paste']);
});

test('auth, permission, startup and background paint are independent write vetoes', () => {
  assert.equal(classifyAgyScreen(permission).kind, 'permission');
  assert.equal(classifyAgyScreen(['Antigravity CLI', 'Not signed in.', '⠇ Signing in...']).kind, 'signing_in');
  assert.equal(classifyAgyScreen(['Antigravity CLI', 'Select login method', 'enter confirm']).kind, 'auth');
  const background = [...composer.slice(0, 3), '● [14:12:56] sleep 900 running', '────────────', '? for shortcuts'];
  assert.equal(classifyAgyScreen(background).kind, 'background');
  assert.equal(inspectAgyDraft(background, true, ''), 'blocked');
  assert.equal(inspectAgyDraft(composer, false, ''), 'unknown');
  assert.equal(inspectAgyDraft(composer, true, 'a\rb', 'a\nb'), 'exact');
});

test('wrong conversation, tool text and invalid rows cannot become root receipts', () => {
  const position = { generation: 'test', start: 0, end: 10 };
  const sample = { type: 'REQUEST', source: 'USER', step_index: '01', content: '<USER_REQUEST>\nbody  \n</USER_REQUEST>' };
  const root = decodeAgyEntry(sample, position, binding);
  assert.ok(root?.kind === 'input' && root.text === 'body  ' && root.id === 'step:1');
  const quoted = '  sample </USER_REQUEST> tag\n';
  const withMetadata = decodeAgyEntry({ ...sample, content: `<USER_REQUEST>\n${quoted}\n</USER_REQUEST>\n` +
    '<ADDITIONAL_METADATA>\nTime\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nModel\n</USER_SETTINGS_CHANGE>' }, position, binding);
  assert.equal(withMetadata?.kind === 'input' && withMetadata.text, quoted);
  assert.equal(decodeAgyEntry({ ...sample, conversation_id: 'wrong' }, position, binding), null);
  assert.equal(decodeAgyEntry({ ...sample, step_index: '9007199254740993' }, position, binding), null);
  assert.equal(decodeAgyEntry({ ...sample, source: 'MODEL' }, position, binding)?.kind, 'link');
  assert.equal(decodeAgyEntry({ ...sample, content: '' }, position, binding)?.kind, 'boundary');
});


test('new idle turn counter during paste cannot submit the frozen draft', async (t) => {
  const f = await setup(t);
  f.host.afterPaste = () => { f.advance('idle', 1); };
  assert.equal((await f.prompt()).kind, 'verifying');
  assert.deepEqual(f.host.writes.map((write) => write.kind), ['paste']);
});

test('partial JSONL line cannot settle; completion of the same line allows reconciliation', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  await checkNoResult(f, written.seq, true);
  const reply = JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE',
    content: '好 ✅', created_at: new Date(initialTime + 2).toISOString(),
  });
  await appendFile(f.transcript, reply.slice(0, -1));
  f.settleRound(terminal());
  await checkNoResult(f, written.seq, true);
  await appendFile(f.transcript, reply.slice(-1) + '\n');
  await f.session.refresh();
  assert.equal(f.outcome(written.seq).kind, 'ended');
});

test('late planner row beyond the boundary is verifying even if the declared final step matches', async (t) => {
  const f = await setup(t);
  const written = await f.prompt();
  f.advance('working', 0);
  await f.root(0, f.matched());
  f.settleRound(terminal());
  await f.answer(1);
  await checkNoResult(f, written.seq, true);
  await t.test('a planner row inside the boundary completes', completeControl);
});

test('tui registers the agy profile through its public OAR runtime resolver', async (t) => {
  const f = await setup(t);
  const host = new MockPtyHost(binding, f.transcript);
  const runtime = cubeRuntimes(async ({ cwd, resume }) => {
    assert.equal(cwd, binding.cwd);
    assert.equal(resume, binding.nativeId);
    return { host, profile: agyProfile };
  }).require('tui');
  const installation = await runtime.installation?.();
  assert.ok(installation?.kind === 'available');
  const session = await runtime.session(installation, { cwd: binding.cwd, resume: binding.nativeId });
  try {
    assert.ok(isTuiSession(session));
    assert.equal(session.nativeStatus().state, 'idle');
    assert.equal(session.id, binding.nativeId);
    assert.deepEqual(host.writes, []);
  } finally {
    await session.dispose();
  }
});


test('rewriting the frozen native prefix to contain the exact current marker cannot authenticate a receipt', async (t) => {
  const f = await setup(t);
  // The marker has a stable byte length, even though its attempt nonce and digest vary.
  const template = `[tui-oar:v1 attempt=${'x'.repeat(36)} input=${'x'.repeat(36)} sha256=${'x'.repeat(64)}]\n${plain}`;
  await f.root(0, template);
  const written = await f.prompt();
  assert.equal(Buffer.byteLength(f.matched()), Buffer.byteLength(template));
  await writeFile(f.transcript, '');
  f.advance('working', 0);
  await f.root(0, f.matched());
  await f.answer(1);
  f.settleRound(terminal());
  await checkNoResult(f, written.seq);
});

test('native account and throttle notices veto writes before the paste', async (t) => {
  for (const [notice, expected] of [
    ['⚠ PERMISSION_DENIED (code 403): This Antigravity account has been disabled for violating the Terms of Service.',
      { kind: 'account_disabled', status: 403 }],
    ['⚠ RESOURCE_EXHAUSTED (code 429): Too Many Requests.', { kind: 'rate_limited', status: 429 }],
  ] as const) {
    await t.test(expected.kind, async (t) => {
      const f = await setup(t);
      const screen = [notice, ...composer];
      assert.deepEqual(classifyAgyScreen(screen), { kind: 'failure', failure: expected });
      f.show(screen);
      assert.equal((await f.prompt()).kind, 'rejected');
      assert.deepEqual(f.host.writes, []);
    });
  }
});
