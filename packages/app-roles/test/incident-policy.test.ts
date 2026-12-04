import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loomIncidentOptions } from '@loom/app-roles/orchestrator';

test('Loom incidents route from the owner to a project peer, Super, then the user', () => {
  const address = (nativeId: string) => ({ runtime: 'fixture', nativeId });
  const owner = address('owner');
  const peer = address('project-peer');
  const supervisor = address('super');
  const notifyUser = () => 123;
  const policy = loomIncidentOptions({
    peer: current => { assert.deepEqual(current, owner); return peer; },
    super: supervisor, notifyUser, confirmAfter: 10,
  });
  assert.deepEqual(policy.escalation(owner), [peer, supervisor]);
  assert.equal(policy.finalRecipient, 'user');
  assert.equal(policy.finalNotifier, notifyUser);
  assert.equal(policy.confirmAfter, 10);
});
