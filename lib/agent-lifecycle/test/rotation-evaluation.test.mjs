import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as lifecycle from '../index.mjs';

const ready = { activity: 'idle', reviewingCards: 0, reviewingGates: 0, blockingHandovers: 0 };
const record = (cli, generation = 'g1') => ({ project: 'fixture', role: 'leader', generation, status: 'live', cli });
const signals = (metrics, extra = {}) => ({ generation: 'g1', window: ready, ...metrics, ...extra });

test('Claude uses fixed 650k/850k lines and needs two consecutive distinct same-generation turns', () => {
  const row = record('claude');
  const evaluate = (turn, tokens, previous, generation = 'g1') => lifecycle.evaluateRotation(
    record(row.cli, generation), signals({ turn, tokens }, { generation }), { previous });
  assert.equal(evaluate(1, 649_999).status, 'clear');
  assert.equal(evaluate(1, 650_000).status, 'warning');
  const spike = evaluate(1, 850_000);
  assert.equal(spike.status, 'warning');
  assert.equal(evaluate(1, 900_000, spike.state).status, 'warning');
  assert.equal(evaluate(2, 850_000, spike.state).status, 'candidate');
  assert.equal(evaluate(3, 850_000, spike.state).status, 'warning');
  assert.equal(evaluate(2, 850_000, spike.state, 'g2').status, 'warning');
  const interrupted = evaluate(2, undefined, spike.state);
  assert.equal(evaluate(3, 850_000, interrupted.state).status, 'warning');
  assert.equal(lifecycle.evaluateRotation(row, signals({ turn: 1, tokens: 300 }), {
    thresholds: { claude: { softTokens: 200, hardTokens: 300 } },
  }).status, 'warning');
});

test('agy and Codex ignore context percentage; high compaction needs both corroborating readings', () => {
  for (const cli of ['agy', 'codex']) {
    const evaluate = metrics => lifecycle.evaluateRotation(record(cli), signals(metrics));
    assert.equal(evaluate({ contextPercent: 95 }).status, 'clear');
    assert.equal(evaluate({ contextPercent: 95, compactions: 3 }).status, 'warning');
    assert.equal(evaluate({ compactions: 5, sessionBytes: 12_000_000 }).status, 'warning');
    assert.equal(evaluate({ compactions: 5, sessionBytes: 12_000_000, businessTurns: 150 }).status, 'candidate');
    const inferred = evaluate({ sessionBytes: 12_000_000, businessTurns: 250 });
    assert.equal(inferred.readings.compactions, 'unknown');
    assert.equal(inferred.status, cli === 'agy' ? 'candidate' : 'clear');
    assert.equal(evaluate({ compactions: 0, sessionBytes: 12_000_000, businessTurns: 250 }).status, 'clear');
  }
});

test('quality requires two independent verified factual errors within one registration', () => {
  const evaluate = (errors, previous) => lifecycle.evaluateRotation(record('codex'), signals({}, { factualErrors: errors }), { previous });
  const fact = (id, extra) => ({ id, generation: 'g1', verified: true, independent: true, ...extra });
  const one = evaluate([fact('one'), fact('one'), fact('two', { independent: false }), fact('three', { verified: false }),
    fact('four', { generation: 'g2' })]);
  assert.equal(one.readings.verifiedFactualErrors, 1);
  assert.equal(one.status, 'warning');
  assert.equal(evaluate([fact('five')], one.state).status, 'candidate');
  assert.equal(lifecycle.evaluateRotation(record('codex', 'g2'), { factualErrors: [fact('four', { generation: 'g2' })] },
    { previous: one.state }).readings.verifiedFactualErrors, 1);
});

test('invariant [idempotency] shadow assessments never execute and suppress repeated proposals', () => {
  const row = record('codex');
  const metrics = { compactions: 5, sessionBytes: 24_000_000, businessTurns: 150 };
  const evaluate = (window, previous, now) => lifecycle.evaluateRotation(row, signals(metrics, { window }), {
    previous, now, execute: () => assert.fail('shadow ran an action'),
  });
  for (const [change, reason] of [[{ activity: 'busy' }, 'role-busy'], [{ reviewingCards: 1 }, 'cards-under-review'],
    [{ reviewingGates: 1 }, 'gates-under-review'], [{ blockingHandovers: 1 }, 'blocking-handovers'],
    [{ reviewingCards: undefined }, 'card-review-unknown']]) {
    const result = evaluate({ ...ready, ...change });
    assert.equal(result.window.status, 'deferred');
    assert.ok(result.window.blockers.includes(reason));
    assert.equal(result.suggestedAction, 'wait-for-window');
  }
  const first = evaluate({ ...ready, activity: 'busy' }, undefined, 100);
  assert.equal(first.mode, 'shadow');
  assert.equal(first.proposals.length, 1);
  assert.equal(evaluate(ready, first.state, 101).proposals.length, 0);
  const next = evaluate(ready, first.state, 900_100);
  assert.equal(next.window.status, 'ready');
  assert.equal(next.suggestedAction, 'propose-rotation');
  assert.equal(next.proposals.length, 1);
  assert.equal(evaluate(ready, next.state, 1_800_100).proposals.length, 0);
  const batch = lifecycle.evaluateRotations([{ record: row, signals: signals(metrics) }], {
    now: 1_800_100, previous: [next.state],
  });
  assert.deepEqual(batch[0].proposals, []);
});
