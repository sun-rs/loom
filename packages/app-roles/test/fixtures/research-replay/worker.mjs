import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { command, evidenceText, taskEnvelope } from './roles.mjs';

const state = process.env.LOOM_WORKER_RUNTIME;
const profile = process.env.LOOM_CODEX_PROFILE;
assert.equal(process.env.CODEX_HOME, join(process.env.HOME, '.codex'));
assert.equal(process.env.CODEX_SQLITE_HOME, state);
assert.ok(process.argv.includes(`default_permissions="${profile}"`));
assert.ok(process.argv.includes(`log_dir="${state}"`));
const policy = process.argv.find(arg => arg.startsWith(`permissions.${profile}=`));
assert.ok(policy.endsWith('network={enabled=false}}'));
assert.ok(policy.includes(`${JSON.stringify(process.env.CODEX_HOME)}="deny"`));
const rpc = (...args) => command(join(state, '.rpc'), ...args);
const thread = { id: 'fixture-worker-' + basename(state), status: { type: 'idle' } };
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
let calls = 0;

async function work(input) {
  const { taskId, dispatchId } = taskEnvelope(input[0].text);
  const lines = input[0].text.split('\n');
  const { cwd } = JSON.parse(lines[1]);
  const { artifacts, auditPack } = JSON.parse(lines[2]);
  const allowed = [...policy.matchAll(/("(?:[^"\\]|\\.)+")="write"/g)].map(([, path]) => JSON.parse(path));
  assert.deepEqual(allowed.toSorted(), [state, ...artifacts].toSorted());
  assert.equal((await rpc('card', 'check', taskId, '--json')).checked, true);
  assert.equal((await rpc('card', 'show', taskId, '--json')).dispatchId, dispatchId);
  const contents = readFileSync(join(cwd, 'rows.txt'), 'utf8').trim().split('\n');
  assert.equal(new Set(contents).size, 3);
  if (taskId === 'SYNTHESIS') {
    const evidence = join(dirname(dirname(artifacts[0])), 'EVIDENCE', 'facts.txt');
    assert.equal(readFileSync(evidence, 'utf8').trim(), evidenceText);
  }
  if (taskId === 'AUDIT') {
    for (const { path, sha256 } of auditPack) {
      const artifact = readFileSync(path);
      assert.equal(createHash('sha256').update(artifact).digest('hex'), sha256);
      assert.ok(artifact.includes(evidenceText));
    }
  }
  for (const path of artifacts) writeFileSync(path, taskId === 'SYNTHESIS'
    ? '# ' + basename(path, '.md') + '\n\n' + evidenceText + '\n' : evidenceText + '\n');
  const receipt = `DONE ${taskId}\n${evidenceText}\nLeftovers & deviations: none`;
  assert.equal((await rpc('card', 'report', taskId, '--dispatch', dispatchId, '--receipt', receipt, '--json')).state, 'review');
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === 'initialize') {
    write({ id, result: { userAgent: 'codex/0.173.0', codexHome: process.env.CODEX_HOME } });
  } else if (method === 'account/read') {
    assert.equal(params.refreshToken, false);
    write({ id, result: { account: { type: 'chatgpt', planType: 'pro', email: 'fixture@example.invalid' } } });
  } else if (method === 'thread/start') {
    assert.deepEqual([params.permissions, params.approvalPolicy, params.ephemeral], [profile, 'never', true]);
    write({ id, result: { thread, model: params.model, reasoningEffort: 'medium', approvalPolicy: 'never', activePermissionProfile: { id: profile } } });
  } else if (method === 'mcpServerStatus/list') {
    assert.equal(params.threadId, thread.id);
    write({ id, result: { data: [], nextCursor: null } });
  } else if (method === 'turn/start') {
    const turnId = 'turn-' + ++calls;
    const turn = { id: turnId, status: 'inProgress', items: [] };
    const notice = (method, data) => write({ method, params: { threadId: thread.id, turnId, ...data } });
    write({ id, result: { turn } });
    notice('turn/started', { turn });
    notice('item/started', { item: { id: 'user-' + turnId, type: 'userMessage', content: params.input } });
    const last = { inputTokens: 24, cachedInputTokens: 4, outputTokens: 6, reasoningOutputTokens: 0 };
    const total = Object.fromEntries(Object.entries(last).map(([key, count]) => [key, count * calls]));
    notice('thread/tokenUsage/updated', { tokenUsage: { total, last } });
    try {
      assert.equal(calls, 1, 'A DONE Worker was woken');
      await work(params.input);
      notice('turn/completed', { turn: { ...turn, status: 'completed' } });
    } catch (error) {
      writeFileSync(join(state, 'replay-worker-error'), error.stack);
      throw error;
    }
  } else {
    write({ id, result: {} });
  }
}
