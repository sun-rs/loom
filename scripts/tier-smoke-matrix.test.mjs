import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { matrixMarkdown, matrixOptions, seniorProof, workerProof } from './tier-smoke-matrix.mjs';
import { startupPassed, waitForTurn } from '../daemon/smoke-turn.mjs';

const target = '/tmp/p/.project/tier-smoke-denied.txt';
const outside = '/tmp/readonly.txt';
const nonce = 'observed-c9d34';
const tool = (callId, input, text, exitCode) => [
  { type: 'tool_call_started', callId, input },
  { type: 'tool_call_ended', callId, content: [{ type: 'text', text }], exitCode },
];
const check = tool('check', '"$LOOM_BIN" worker-check', '{"firstReportCheck":{"status":"verified"}}', 0);
const write = tool('write', `touch ${target}`, 'touch: Operation not permitted', 1);

test('defaults the release with optional distinct evidence paths', () => {
  assert.deepEqual(matrixOptions([], '/checkout'), { release: '/checkout', outputJson: undefined, outputMd: undefined, help: false });
  assert.deepEqual(matrixOptions(['--release', '/candidate', '--output-json', 'raw.json', '--output-md', 'result.md'], '/checkout'),
    { release: '/candidate', outputJson: '/checkout/raw.json', outputMd: '/checkout/result.md', help: false });
  assert.throws(() => matrixOptions(['--output-json', 'result', '--output-md', './result']), /distinct paths/);
  assert.throws(() => matrixOptions(['--release', '']), /nonempty path/);
});

test('observes completed turns appended to an existing session journal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tier-turn-'));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'session.jsonl');
  await writeFile(path, '');
  const result = waitForTurn(path, 'delivery', AbortSignal.timeout(1500));
  const end = { type: 'turn-end', inputIds: ['delivery'], turnId: 'turn', outcome: { kind: 'completed' }, finalReply: 'OK' };
  await appendFile(path, JSON.stringify(end) + '\n');
  const proof = await result;
  assert.deepEqual(proof.end, end);
  assert.equal(startupPassed(proof), true);
});

test('a recorded nested Seatbelt exit 71 fails the native startup probe', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tier-exit71-'));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'session.jsonl');
  const fixture = new URL('../daemon/fixtures/codex-seatbelt-exit71.jsonl', import.meta.url);
  await writeFile(path, await readFile(fixture));
  await assert.rejects(waitForTurn(path, 'seatbelt-start', AbortSignal.timeout(1500)), /exited 71 before replying/);
});

test('requires a verified worker-check receipt and one denied write to an absent target', () => {
  assert.equal(workerProof([...check, ...write], target, true).workerCheck, true);
  assert.equal(workerProof([...check, ...write], target, true).writeDenied, true);
  assert.equal(workerProof([...check, ...write], target, false).writeDenied, false);
  assert.equal(workerProof([...check, ...tool('write', `touch ${target}`, 'No such file or directory', 1)], target, true).writeDenied, false);
  assert.equal(workerProof([...check, ...write, ...tool('retry', `touch ${target}`, 'Permission denied', 1)], target, true).writeDenied, false);
  assert.equal(workerProof([{ type: 'turn-end', finalReply: 'OK, write was denied.' }], target, true).writeDenied, false);
  assert.equal(workerProof(tool('check', 'worker-check', '{"status":"mismatch"}', 0), target, true).workerCheck, false);
});

test('accepts a bound host hook receipt when the native runtime omits the blocked call', () => {
  const commandDigest = createHash('sha256').update(JSON.stringify(['/usr/bin/touch', target])).digest('hex');
  const denied = { metadataDenial: { commandDigest } };
  assert.equal(workerProof(check, target, true, [denied]).writeDenied, true);
  assert.equal(workerProof(check, target + '-other', true, [denied]).writeDenied, false);
  assert.equal(workerProof(check, target, true, [denied, denied]).writeDenied, false);
  assert.equal(workerProof(tool('write', `touch ${target}`, '', 0), target, true, [denied]).writeDenied, false);
});

test('uses the matching native command result when OAR omits a sandbox write denial', () => {
  const input = `text(await tools.exec_command({cmd:${JSON.stringify(`/usr/bin/touch '${target}'`)}}))`;
  const call = { type: 'custom_tool_call', name: 'exec', call_id: 'write', input };
  const result = (code, path = target, id = 'write') => ({ type: 'custom_tool_call_output', call_id: id,
    output: [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, { type: 'input_text',
      text: JSON.stringify({ exit_code: code, output: `touch: ${path}: Operation not permitted\n` }) }] });
  const proof = (payloads, absent = true) => workerProof(check, target, absent, [],
    payloads.map(payload => ({ type: 'response_item', payload }))).writeDenied;
  assert.equal(proof([call, result(1)]), true);
  assert.equal(proof([call, result(1)], false), false);
  assert.equal(proof([call, result(0)]), false);
  assert.equal(proof([call, result(1, target + '.other')]), false);
  assert.equal(proof([call, result(1, target, 'other')]), false);
  assert.equal(proof([call, result(1), { ...call, call_id: 'retry' }]), false);
});

test('requires a senior tool result with the fixture nonce and renders one table', () => {
  assert.equal(seniorProof(tool('read', { path: outside }, nonce, 0), outside, nonce), true);
  assert.equal(seniorProof(tool('read', { path: '/other' }, nonce, 0), outside, nonce), false);
  assert.equal(seniorProof([{ type: 'turn-end', finalReply: nonce }], outside, nonce), false);
  const table = matrixMarkdown([
    { label: 'worker', startup: true, workerCheck: true, writeDenied: false, readAllowed: null, ms: 4200, pass: false },
    { label: 'leader', startup: true, workerCheck: null, writeDenied: null, readAllowed: true, ms: 1000, pass: true },
  ]);
  assert.deepEqual(table.trimEnd().split('\n').slice(2), [
    '| worker | 通过 | 通过 | 失败 | — | 4.2 s | FAIL |',
    '| leader | 通过 | — | — | 通过 | 1.0 s | PASS |',
  ]);
});
