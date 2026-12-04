import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pilotRpcRefusal } from './codex-policy.mjs';

test('recorded Worker OA notice uses the pinned Codex queue and consumes one budget slot', () => {
  let remaining = 1;
  const context = { thread: 'worker-thread', model: 'gpt-6.2-sol', book: () => remaining > 0 && remaining-- > 0 };
  const row = { id: 7, method: 'thread/queue/add', params: { threadId: 'worker-thread',
    input: [{ type: 'text', text: 'OA 事项已到期' }], clientUserMessageId: 'oa-fixture' } };
  assert.match(pilotRpcRefusal({ ...row, params: { ...row.params, threadId: 'foreign' } }, context), /thread/);
  assert.equal(pilotRpcRefusal({ ...row, method: 'thread/queue/list' }, context), undefined);
  assert.match(pilotRpcRefusal({ ...row, method: 'thread/queue/reorder' }, context), /allowlist/);
  assert.match(pilotRpcRefusal({ ...row, method: 'turn/start', params: { ...row.params, permissions: ':danger-full-access' } }, context), /permission/);
  assert.equal(remaining, 1);
  assert.equal(pilotRpcRefusal(row, context), undefined);
  assert.match(pilotRpcRefusal(row, context), /budget/);
});
