import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { decodeAgyEntry } from '../../packages/tui-runtime-agy/src/agy/profile.ts';
import { recoveredTurn } from './recovery-evidence.mjs';

test('recovery reconciles the frozen input and scoped native Stop after a persisted Enter', () => {
  const nativeId = 'replay';
  const binding = { nativeId, address: 'fixture', coreId: 'holder', createdMs: 1, pid: 42,
    programEpoch: 'fixture', cwd: '/fixture', profile: 'agy' };
  const baseline = { binding, seq: 11, connection: 1, state: 'idle', turn: 4 };
  const frozen = '[tui-oar:v1 attempt=replay input=replay sha256=replay]\nWorker DONE';
  const rows = readFileSync(new URL('../../packages/tui-runtime-agy/fixtures/agy.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(JSON.parse).slice(0, 8);
  rows[0].content = frozen;
  const entries = rows.map((row, i) => decodeAgyEntry(row, { generation: 'fixture', start: i, end: i + 1 }, binding));
  const batch = { entries };
  const working = { ...baseline, state: 'working', seq: 12 };
  const finalStep = entries.at(-1).sequence;
  const terminal = { kind: 'completed', inputStep: 0, finalStep, nativeId, terminationReason: 'NO_TOOL_CALL' };
  const done = { ...baseline, state: 'done', seq: 13, turn: 5,
    agy: { foregroundDone: true, fullyIdle: false, backgroundBusy: true, terminal } };
  const background = { ...working, seq: 14, turn: 5 };
  assert.equal(recoveredTurn(batch, [baseline, working], baseline, frozen), undefined);
  assert.equal(recoveredTurn(batch, [baseline, working, { ...done, agy: { ...done.agy, terminal: { ...terminal, inputStep: 3 } } }, background], baseline, frozen), undefined);
  assert.throws(() => recoveredTurn(batch, [baseline, working, done, background], baseline, 'different draft'), /does not match/);
  assert.deepEqual(recoveredTurn(batch, [baseline, working, done, background], baseline, frozen),
    { start: entries[0], end: done, offset: entries.at(-1).position.end });
});
