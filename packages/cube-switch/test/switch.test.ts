import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ResponseBody, RuntimeEventBody, TurnOutcome } from '@botiverse/oar';
import { createSessionKernel, sealSession } from '@botiverse/oar/kernel';
import { openChatSwitch, type Segment, type SwitchRequest } from '../src/index.ts';

const refused = { kind: 'rejected', code: 'runtime_refused', reason: 'native refused', native: { code: -32602 } } as const;

function mock(id: string, tui = false) {
  const kernel = createSessionKernel(id);
  const sent: { text: string; inputId: string; actionId: string }[] = [];
  const replies: ResponseBody[] = [];
  const emit = (events: RuntimeEventBody[], at = {}) => kernel.frame({ type: 'record-fixture', native: null, events }, at);
  let disposed = false;
  let nativeState = 'idle';
  const api = sealSession({
    ...kernel, id, capabilities: { queue: { durable: false }, attribution: 'attributed', images: false },
    queue: (input, options) => kernel.control({ kind: 'queue', input, ...options }, () => ({ kind: 'accepted' })),
    abort: () => kernel.control({ kind: 'abort' }, () => ({ kind: 'accepted' })),
    prompt: (input, options) => kernel.control({ kind: 'prompt', input, ...options }, () => {
      const inputId = options!.inputId!;
      sent.push({ text: input, inputId, actionId: createHash('sha256').update(JSON.stringify([id, inputId])).digest('hex') });
      return replies.shift() ?? { kind: 'accepted' };
    }),
    dispose: async () => { disposed = true; },
  });
  const session = tui ? {
    ...api,
    deliver: async () => { throw new Error('Managed TUI does not implement generic deliver'); },
    nativeStatus: () => ({ state: nativeState }),
    inputStatus: () => undefined,
    promptVerified: async (text: string, options: Parameters<typeof api.prompt>[1]) => {
      const outcome = await api.prompt(text, options);
      if (outcome.kind === 'rejected' && outcome.reason === 'holder unknown') return { kind: 'verifying' as const, reason: outcome.reason };
      return outcome;
    },
  } : api;

  function end(outcome: TurnOutcome = { kind: 'completed' }, events: RuntimeEventBody[] = []) {
    const { inputId, text } = sent.at(-1)!;
    return emit([
      { kind: 'user_message', input: text, inputId, nativeMessageId: inputId, evidence: 'conversation' },
      ...events,
      { kind: 'turn_ended', outcome, inputId },
    ]);
  }

  return { session, sent, replies, end, emit, kernel, setNativeState: (state: string) => { nativeState = state; },
    get disposed() { return disposed; } };
}

function journal(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cube-switch-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return join(dir, 'chat.json');
}

const draft = (switchId: string, runtimeId: string, input: string): SwitchRequest => ({ switchId, runtimeId, input });
const delta = (text: string, messageId?: string) => ({ kind: 'text_delta' as const, text, messageId });

test('Claude → Codex → agy → Claude keeps one chat and transfers only attributed root text', async t => {
  const file = journal(t);
  const claude = mock('claude-1', true);
  const codex = mock('codex-1');
  const agy = mock('agy-1', true);
  const back = mock('claude-2', true);
  await claude.session.prompt('Original task\n  preserve indentation');
  claude.emit([delta('foreign child evidence')], { agentPath: ['child'] });
  claude.end({ kind: 'failed', failure: 'provider', reason: 'fixture failure' }, [
    delta('partial ', 'assistant-1'), delta('work', 'assistant-1'),
  ]);
  await claude.session.prompt('second Claude question');
  claude.end({ kind: 'aborted' }, [delta('interrupted response')]);
  const targets = { 'codex-hosted': codex.session, agy: agy.session, claude: back.session };
  const chat = openChatSwitch(file, { runtimeId: 'tui', profile: 'claude', session: claude.session }, async target =>
    targets[(target.profile ?? target.runtimeId) as keyof typeof targets]);
  const chatId = chat.chatId;
  const toCodex = draft('one', 'codex-hosted', '  Continue in Codex 🧪\n');
  assert.equal((await chat.switchAgent(toCodex)).kind, 'accepted');
  assert.equal((await chat.switchAgent(toCodex)).kind, 'accepted');
  assert.equal(codex.sent.length, 1);
  assert.ok(codex.sent[0].text.endsWith('\n\n' + toCodex.input));
  assert.match(codex.sent[0].text, /Original task\n  preserve indentation/);
  assert.match(codex.sent[0].text, /status=partial \(failed\)\]\npartial work/);
  assert.match(codex.sent[0].text, /status=partial \(aborted\)\]\ninterrupted response/);
  assert.doesNotMatch(codex.sent[0].text, /foreign child evidence/);
  codex.end({ kind: 'completed' }, [delta('Codex first message', 'one'), delta('Codex second message', 'two')]);

  const toAgy = { ...draft('two', 'tui', 'Use agy now'), profile: 'agy' };
  assert.equal((await chat.switchAgent(toAgy)).kind, 'accepted');
  assert.equal(agy.sent.length, 1);
  assert.equal(agy.sent[0].text.match(/<chat-history-summary>/g)?.length, 1);
  assert.match(agy.sent[0].text, /Continue in Codex 🧪/);
  assert.match(agy.sent[0].text, /assistant_message[^\n]*\nCodex second message/);
  assert.match(agy.sent[0].text, /omitted [1-9]/);
  assert.ok(Buffer.byteLength(agy.sent[0].text) <= 800);
  agy.end({ kind: 'completed' }, [delta('agy work')]);

  assert.equal((await chat.switchAgent({ ...draft('three', 'tui', 'Return to Claude'), profile: 'claude' })).kind, 'accepted');
  assert.match(back.sent[0].text, /agy work/);
  assert.ok((back.sent[0].text.match(/Original task/g)?.length ?? 0) <= 1);
  assert.equal(chat.session, back.session);
  const segments: Segment[] = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(segments[1].history?.filter(message => message.role === 'assistant').map(message => message.text),
    ['Codex first message', 'Codex second message']);
  assert.deepEqual(segments.map(segment => segment.profile), ['claude', undefined, 'agy', 'claude']);
  assert.deepEqual(segments.map(({ chatId, segment, runtimeId, nativeSessionId, switchId, inputId }) =>
    [chatId, segment, runtimeId, nativeSessionId, switchId, inputId]), [
    [chatId, 0, 'tui', 'claude-1', null, null],
    [chatId, 1, 'codex-hosted', 'codex-1', 'one', codex.sent[0].inputId],
    [chatId, 2, 'tui', 'agy-1', 'two', agy.sent[0].inputId],
    [chatId, 3, 'tui', 'claude-2', 'three', back.sent[0].inputId],
  ]);
  const reopened = openChatSwitch(file, { runtimeId: 'tui', session: back.session }, async () => { throw new Error('unused'); });
  assert.equal(reopened.chatId, chatId);
  assert.equal((await reopened.switchAgent(toCodex)).kind, 'stale');
});

test('busy source keeps the draft and rechecks source after target open', async t => {
  const source = mock('claude', true);
  const first = mock('codex-abandoned');
  const second = mock('codex');
  const opened = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let calls = 0;
  const chat = openChatSwitch(journal(t), { runtimeId: 'tui', session: source.session }, async () => {
    if (++calls !== 1) return second.session;
    opened.resolve();
    await proceed.promise;
    return first.session;
  });
  const request = draft('busy', 'codex-hosted', ' Keep this draft\n');
  await source.session.prompt('current turn');
  const busy = await chat.switchAgent(request);
  assert.equal(busy.kind, 'busy');
  assert.ok(busy.kind === 'busy' && busy.request.input === request.input);
  assert.equal(calls, 0);
  source.end();
  source.setNativeState('blocked');
  assert.equal((await chat.switchAgent(request)).kind, 'busy');
  source.setNativeState('idle');

  const switching = chat.switchAgent(request);
  await opened.promise;
  assert.equal((await chat.switchAgent(draft('racer', 'codex-hosted', 'racing draft'))).kind, 'busy');
  await source.session.prompt('turn arrived while opening');
  proceed.resolve();
  assert.equal((await switching).kind, 'busy');
  assert.equal(first.disposed, true);
  assert.equal(first.sent.length, 0);
  source.end();
  assert.equal((await chat.switchAgent(request)).kind, 'accepted');
  assert.ok(second.sent[0].text.endsWith(request.input));
});

test('definite first refusal leaves an empty target; retry repeats the same seed with a new safe action', async t => {
  const source = mock('codex');
  const target = mock('agy', true);
  target.replies.push(refused);
  await source.session.prompt('source task');
  source.end({ kind: 'completed' }, [delta('source response')]);
  let opened = 0;
  const chat = openChatSwitch(journal(t), { runtimeId: 'codex-hosted', session: source.session }, async () => {
    opened++;
    return target.session;
  });
  const request = draft('retry', 'tui', '  original input\n');
  assert.equal((await chat.switchAgent(request)).kind, 'rejected');
  assert.equal(chat.session, target.session);
  assert.equal(chat.segments.at(-1)?.delivery, 'ready');
  assert.equal((await chat.switchAgent({ ...request, input: 'changed' })).kind, 'stale');
  assert.equal((await chat.switchAgent(request)).kind, 'accepted');
  assert.equal(opened, 1);
  assert.equal(target.sent[0].text, target.sent[1].text);
  assert.notEqual(target.sent[0].actionId, target.sent[1].actionId);
  assert.ok(target.sent[1].text.endsWith(request.input));
});

test('an open failure preserves the old segment and explicit first refusal permits rollback', async t => {
  const source = mock('source');
  const target = mock('target');
  target.replies.push(refused);
  let failOpen = true;
  const chat = openChatSwitch(journal(t), { runtimeId: 'tui', session: source.session }, async () => {
    if (failOpen) throw new Error('install unavailable');
    return target.session;
  });
  const request = draft('rollback', 'codex-hosted', 'work');
  assert.equal((await chat.switchAgent(request)).kind, 'open_failed');
  assert.equal(chat.session, source.session);
  assert.equal(chat.segments.length, 1);
  failOpen = false;
  assert.equal((await chat.switchAgent(request)).kind, 'rejected');
  assert.equal(await chat.rollback(request.switchId), true);
  assert.equal(chat.session, source.session);
  assert.equal(target.disposed, true);
  assert.equal(chat.segments.at(-1)?.delivery, 'rolled_back');
});

for (const tui of [false, true]) test(`ambiguous ${tui ? 'TUI write' : 'Codex transport'} is never replayed, including after reopen`, async t => {
  const file = journal(t);
  const source = mock('source');
  const target = mock('target', tui);
  target.replies.push({ kind: 'rejected', code: 'runtime_refused', reason: tui ? 'holder unknown' : 'transport broke' });
  const runtimeId = tui ? 'tui' : 'codex-hosted';
  const request = draft('unacknowledged', runtimeId, 'user draft');
  const chat = openChatSwitch(file, { runtimeId: 'source', session: source.session }, async () => target.session);
  assert.equal((await chat.switchAgent(request)).kind, 'unknown');
  assert.equal(await chat.rollback(request.switchId), false);
  const resumed = mock('target', tui);
  const binding = { runtimeId, session: resumed.session };
  const reopened = openChatSwitch(file, binding, async () => { throw new Error('must not open another target'); });
  assert.equal((await reopened.switchAgent(request)).kind, 'unknown');
  assert.equal(target.sent.length, 1);
  assert.equal(resumed.sent.length, 0);
  resumed.emit([{ kind: 'user_message', input: request.input, inputId: target.sent[0].inputId, evidence: 'conversation' }]);
  assert.equal((await reopened.switchAgent(request)).kind, 'accepted');
  assert.equal(resumed.sent.length, 0);
});

test('cuts oversized JSON and UTF-8 history without changing one byte of the original input', async t => {
  const source = mock('source');
  const target = mock('target');
  await source.session.prompt('Keep the initial requirement.');
  source.end({ kind: 'completed' }, [delta('巨大🧪"\\'.repeat(21_000))]);
  await source.session.prompt('Last source question');
  source.end({ kind: 'completed' }, [delta('Keep last answer too.')]);
  const input = '  \nFrom the user 文 🧪 " \\\n' + 'é🧪'.repeat(4_000) + '\n   ';
  const chat = openChatSwitch(journal(t), { runtimeId: 'source', session: source.session }, async () => target.session);
  const result = await chat.switchAgent(draft('trim', 'codex', input));
  assert.ok(result.kind === 'accepted');
  assert.equal(result.omittedItems, 1);
  const text = target.sent[0].text;
  assert.deepEqual(Buffer.from(text.slice(-input.length)), Buffer.from(input));
  assert.match(text, /omitted 1 item/);
  assert.match(text, /Keep the initial requirement/);
  assert.match(text, /Keep last answer too/);
  assert.doesNotMatch(text, /巨大/);
  assert.ok(Buffer.byteLength(text) <= 64 * 1024);
});

test('when the text ceiling leaves no room for the seed, returns omission count and sends original text alone', async t => {
  const source = mock('source');
  const target = mock('target');
  await source.session.prompt('Prior root input');
  source.end();
  const input = 'a'.repeat(64 * 1024);
  const chat = openChatSwitch(journal(t), { runtimeId: 'source', session: source.session }, async () => target.session);
  const result = await chat.switchAgent(draft('no-room', 'codex', input));
  assert.ok(result.kind === 'accepted');
  assert.equal(result.omittedItems, 1);
  assert.equal(target.sent[0].text, input);
});

test('managed TUI keeps an oversized original draft intact before attempting a paste', async t => {
  const source = mock('source');
  const target = mock('target', true);
  const chat = openChatSwitch(journal(t), { runtimeId: 'codex', session: source.session }, async () => target.session);
  const request = draft('too-large', 'tui', '界'.repeat(300) + '\n ');
  const result = await chat.switchAgent(request);
  assert.ok(result.kind === 'rejected');
  assert.equal(result.request.input, request.input);
  assert.equal(target.sent.length, 0);
  assert.equal(await chat.rollback(request.switchId), true);
});
