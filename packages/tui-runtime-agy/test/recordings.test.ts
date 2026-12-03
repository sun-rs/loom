import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { PtyBinding } from '../src/pty-host.ts';
import {
  classifyAgyScreen, createAgyOscObserver, decodeAgyEntry, decodeAgyStop, resolveAgyEnd,
  type AgyNativeEntry,
} from '../src/agy/index.ts';

const binding: PtyBinding = {
  coreId: 'replay', address: 'tw1', createdMs: 10, pid: 200,
  programEpoch: 'recording-1', cwd: '/fixture', nativeId: 'fixture-agy', profile: 'agy',
};
const read = (path: string) => readFile(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');
const rows = async (path: string) => (await read(path)).trimEnd().split('\n').map((line) => JSON.parse(line));

test('fixture-lab brain: four root inputs, three reply candidates, no stand-alone end', async () => {
  const fixture = await read('agy.jsonl');
  let start = 0;
  const entries: AgyNativeEntry[] = [];
  for (const line of fixture.trimEnd().split('\n')) {
    const end = start + Buffer.byteLength(line) + 1;
    const entry = decodeAgyEntry(JSON.parse(line), { generation: 'fixture', start, end }, binding);
    if (entry) entries.push(entry);
    start = end;
  }
  assert.equal(entries.length, 16);
  assert.deepEqual(entries.filter((entry) => entry.kind === 'input').map((entry) => entry.agy.step), [0, 8, 12, 15]);
  assert.deepEqual(entries.filter((entry) => entry.agy.candidate).map((entry) => entry.agy.step), [7, 11, 16]);
  assert.equal(entries.filter((entry) => entry.kind === 'end').length, 0);
  const input = entries[0];
  assert.ok(input.kind === 'input' && input.text.includes('🌌'));
  assert.equal(resolveAgyEnd({
    input, entries: entries.slice(0, 8),
    started: { binding, connection: 1, seq: 1, turn: 1, state: 'working' },
    boundary: { binding, connection: 1, seq: 3, turn: 2, state: 'done' },
  }), null);
});

test('fixture-lab viewport: startup notice, working, workspace trust and soft sign-in', async () => {
  const cases = {
    idle: 'announcement', busy: 'busy', 'after-interrupt': 'composer',
    'trust-dialog': 'trust', 'sign-in-warning': 'composer',
  };
  for (const [name, expected] of Object.entries(cases)) {
    const seen = classifyAgyScreen((await read(`screens/agy-${name}.txt`)).split('\n'));
    assert.equal(seen.kind, expected, name);
    if (name === 'sign-in-warning') assert.deepEqual(seen, { kind: 'composer', signInWarning: true });
  }
});

test('recorded agy 400 executor warning is a screen write veto', async () => {
  const screen = await read('screens/agy-executor-400.txt');
  assert.deepEqual(classifyAgyScreen(screen.split('\n')), {
    kind: 'failure', failure: { kind: 'provider', status: 400 },
  });
});

test('recorded OAR agy endings have no attributed input', async () => {
  const oar = await rows('recorded-oar-agy.ndjson');
  const endings = oar.flatMap((record) => record.body.events ?? []).filter((event) => event.kind === 'turn_ended');
  assert.deepEqual(endings.map((event) => event.outcome.kind), ['completed', 'completed', 'completed', 'aborted', 'completed']);
  assert.ok(endings.every((event) => event.inputId === undefined && event.inputIds === undefined));
});

test('OSC scanner handles split frames, independent child records, query, cancel and resets', () => {
  const consume = createAgyOscObserver();
  assert.deepEqual(consume('noise\x1b]75'), []);
  assert.deepEqual(consume('01;state=working:app=antigravity\x1b'), []);
  assert.deepEqual(consume('\\'), [{ root: { id: null, state: 'working', app: 'antigravity' }, backgroundBusy: false }]);
  const [child, done] = consume('\x1b]7501;id=bg/job:state=working\x07\x1b]7501;state=done\x07');
  assert.equal(child.root?.state, 'working');
  assert.equal(child.backgroundBusy, true);
  assert.equal(done.root?.state, 'done');
  assert.equal(done.backgroundBusy, true);
  assert.equal(consume('\x1b]7501;id=bg/job:state=clear\x07')[0].backgroundBusy, false);
  assert.deepEqual(consume('\x1b]7501;?\x07\x1b]7501;state=done\x18'), []);
  assert.equal(consume('\x1b]7501;state=blocked:kind=auth\x07')[0].root?.kind, 'auth');
  assert.deepEqual(consume('\x1b]133;A\x07\x1bc'), [
    { root: null, backgroundBusy: false }, { root: null, backgroundBusy: false },
  ]);
});


test('recorded native Stops preserve missing continuation and distinguish ERROR', async () => {
  const records = await rows('agy-stops.jsonl');
  const cases = [['NO_TOOL_CALL', 'completed'], ['ERROR', 'failed']] as const;
  for (const [reason, expected] of cases) {
    const source = records.find((row) => row.hookEventName === 'Stop' && row.terminationReason === reason);
    assert.ok(source);
    const scope = { binding: { ...binding, nativeId: source.conversationId, cwd: source.cwd },
      transcriptPath: source.transcriptPath, inputStep: 0, finalStep: 1 };
    const stop = decodeAgyStop(source, scope);
    assert.equal(stop?.terminal?.kind, expected);
    assert.equal(stop?.fullyIdle, true);
    assert.equal(stop?.continuationActive, undefined);
    assert.equal(decodeAgyStop({ ...source, parentConversationId: 'another-root' }, scope), null);
    assert.equal(decodeAgyStop({ ...source, conversation_id: 'another-root' }, scope), null);
  }
});

test('OSC subtree clear and bounded child state cannot invent a quiet pane', () => {
  const observe = createAgyOscObserver();
  observe('\x1b]7501;id=group/child:state=working\x07');
  assert.deepEqual(observe('\x1b]7501;id=group:state=clear\x07'), [{ root: null, backgroundBusy: false }]);
  for (let index = 0; index < 256; index++) observe(`\x1b]7501;id=child${index}:state=working\x07`);
  for (let index = 0; index < 256; index++) observe(`\x1b]7501;id=child${index}:state=done\x07`);
  assert.equal(observe('\x1b]7501;state=done\x07')[0].backgroundBusy, true);
  assert.deepEqual(observe('\x1b]7501;state=clear\x07'), [{ root: null, backgroundBusy: false }]);
});
