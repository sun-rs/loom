import assert from 'node:assert/strict';
import test from 'node:test';
import { oarDelivery } from '../../daemon/oar.mjs';

test('OAR delivery binds root input, session and stream across loss, replay, failure and interruption', () => {
  const message = { id: 'loom-input', phase: 'sending', mode: 'queue', attemptAt: 10, nativeAttempt: { streamId: 'current' } };
  const frame = { at: 20, sessionId: 'native', streamId: 'current', turnId: 'turn' };
  const done = { ...frame, type: 'turn-end', outcome: { kind: 'completed' }, finalReply: 'DONE result' };
  const observe = events => oarDelivery(message, { events, row: { sessionId: 'native' } }, { boundOnly: true });
  assert.equal(observe([done, { ...done, streamId: 'old', inputIds: [message.id] },
    { ...done, sessionId: 'other', inputIds: [message.id] }, { ...done, type: 'released' }]), undefined);
  const start = { ...frame, type: 'input-received', inputId: message.id };
  assert.equal(observe([start]).inputId, message.id);
  const replay = observe([start, done, done]);
  assert.equal(replay.completion.inputId, message.id);
  assert.equal(replay.completion.body, 'DONE result');
  assert.deepEqual(observe([start, { ...done, finalReply: undefined, outcome: { kind: 'aborted' } }]).completion.outcome,
    { kind: 'aborted' });
  assert.deepEqual(observe([{ ...frame, type: 'input-failed', action: 'prompt', inputId: message.id, reason: 'request-timeout' }]),
    { failed: 'request-timeout', at: 20 });
});
