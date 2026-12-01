import assert from 'node:assert/strict';
import { spawnSync, mkdtemp } from '../../fixtures/test-process.mjs';
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { screenEvidence, stopFailure } from './failure.mjs';
import { jsonlTail } from './read-jsonl.mjs';
import { openNativeTui } from './transport.mjs';
import { wireText } from '../../inbox/message.mjs';
import { providers } from '../../tui/providers.mjs';

async function temp(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'loom-tui-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('startup key rows and a custom status line never grant a dialog or draft the composer', () => {
  const update = '0.171.0\nEntercontinue · Escskip';
  assert.equal(providers.codex.screen.classify(update), 'awaiting-user');
  assert.deepEqual(providers.codex.screen.dialogKeys('picker', update), ['esc']);
  const migration = 'Partial heading\nEnter/Esc continue · Do not show again';
  assert.equal(providers.codex.screen.classify(migration), 'picker');
  assert.deepEqual(providers.codex.screen.dialogKeys('picker', migration), []);
  const agy = providers.agy.screen;
  const custom = '──────────\n>\n──────────\nproject on main';
  assert.equal(agy.classify(custom), 'idle');
  assert.notEqual(agy.classify(custom.replace('>\n', '> Accept-edits mode: human draft\n')), 'idle');
  assert.notEqual(agy.classify(`⠹ Working\n${custom}`), 'idle');
  assert.notEqual(agy.classify(custom.replace('project on main', 'Enter to confirm')), 'idle');
  assert.equal(agy.classify(custom.replace('project on main', 'Failed to save settings: operation not permitted')), 'error');
});

test('scoped agy hooks carry activity without a transcript locator', async t => {
  const cwd = await temp(t);
  const hookSink = join(cwd, 'hooks.jsonl');
  const transcriptPath = join(cwd, 'excluded.jsonl');
  await writeFile(transcriptPath, 'excluded record\n');
  const spec = providers.agy.start({ cwd, hookSink, boundTranscript: false });
  const workspace = spec.env.LOOM_AGY_HOOK_WORKSPACE;
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const config = JSON.parse(await readFile(join(workspace, '.agents', 'hooks.json'), 'utf8'));
  assert.match(config['loom-agy'].Stop[0].command, /agy-activity-hook\.mjs/);
  const id = randomUUID();
  const conversationId = randomUUID();
  const script = fileURLToPath(new URL('../../tui/agy-activity-hook.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, hookSink, cwd, 'PreInvocation'], {
    input: JSON.stringify({ workspacePaths: [cwd], transcriptPath, conversationId,
      invocationNum: 0, initialNumSteps: 1, lastUserInput: wireText(id, 'short prompt') }), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const event = JSON.parse(await readFile(hookSink, 'utf8'));
  assert.equal(event.deliveryId, id);
  assert.equal(event.conversationId, conversationId);
  assert.equal(event.transcriptPath, undefined);
});

test('JSONL tail retains incomplete lines and multibyte characters across polls', async (t) => {
  const path = join(await temp(t), 'events.jsonl');
  const read = jsonlTail();
  const buffer = Buffer.from('{"text":"中"}\n{"seq":2}\n');
  const firstByte = buffer.indexOf(Buffer.from('中'));
  await writeFile(path, buffer.subarray(0, firstByte + 1));
  assert.deepEqual(await read(path), []);
  await appendFile(path, buffer.subarray(firstByte + 1));
  assert.deepEqual(await read(path), [{ text: '中' }, { seq: 2 }]);
  assert.deepEqual(await read(path), []);
});

test('quota and throttling are distinct in screen and StopFailure evidence', () => {
  const quota = screenEvidence("You've hit your weekly usage limit · resets 9pm\n❯");
  const rate = screenEvidence('API Error: 429 Too Many Requests\n❯');
  assert.equal(quota.failure?.failure, 'quota');
  assert.equal(rate.failure?.failure, 'rate_limited');
  assert.equal(stopFailure({ error: 'rate_limit', error_details: 'HTTP 429: weekly usage limit reached' }).failure, 'quota');
  assert.equal(stopFailure({ error: 'rate_limit' }).failure, 'rate_limited');
});

test('a wrapper that exits before spawning the native CLI falls back to a manual pane', async t => {
  const root = await temp(t);
  const fakeHc = join(root, 'hc');
  const output = join(root, 'pane.json');
  const ccpDir = join(root, 'ccp', 'bin');
  const ccpEntry = join(ccpDir, 'claude-protected');
  const { mkdir, symlink } = await import('node:fs/promises');
  await mkdir(ccpDir, { recursive: true });
  await symlink('/usr/bin/true', ccpEntry);
  const prev = process.env.LOOM_CLAUDE_CCP_BIN;
  process.env.LOOM_CLAUDE_CCP_BIN = ccpEntry;
  t.after(() => {
    if (prev === undefined) delete process.env.LOOM_CLAUDE_CCP_BIN;
    else process.env.LOOM_CLAUDE_CCP_BIN = prev;
  });
  await writeFile(fakeHc, `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const out = ${JSON.stringify(output)};
const [command, ...args] = process.argv.slice(2);
if (command === 'run') {
  const wrapped = args.some(arg => arg.endsWith('/tui/loom-pty'));
  const address = wrapped ? 't1' : 't2';
  const name = args[args.indexOf('--name') + 1];
  writeFileSync(out, JSON.stringify({ address, name, state: wrapped ? 'finished' : 'live' }));
}
if (!['run', 'get'].includes(command)) process.exit(2);
console.log(readFileSync(out, 'utf8'));
`, { mode: 0o700 });
  await assert.rejects(openNativeTui({ cli: 'claude', cwd: root, command: '/usr/bin/true', hcCommand: fakeHc, stateDir: root }),
    { code: 'ccp-required' });
  const bindings = [];
  const session = await openNativeTui({ cli: 'claude', cwd: root, command: ccpEntry, hcCommand: fakeHc,
    stateDir: root, recordBinding: binding => bindings.push(binding.transport) });
  assert.deepEqual(bindings, ['loom-pty', 'plain-hc']);
  assert.equal(session.id, 't2');
  assert.deepEqual(session.binding, { transport: 'plain-hc', reason: 'loom-pty-start-failed' });
  assert.equal((await session.readState()).ready, false);
  assert.equal(session.submit, undefined);
});

test('TUI launch loads the capability inside the pane without passing it to hc in argv', async t => {
  const root = await temp(t);
  const fakeHc = join(root, 'hc');
  const ccpDir = join(root, 'ccp', 'bin');
  const binDir = join(root, '.local', 'bin');
  const { mkdir, symlink } = await import('node:fs/promises');
  await mkdir(ccpDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  const target = join(ccpDir, 'claude-protected');
  const ccpEntry = join(binDir, 'claude');
  const keyFile = join(root, 'synthetic-capability');
  const proof = join(root, 'launch.json');
  await writeFile(keyFile, 'fixture-bearer-value\n', { mode: 0o600 });
  await writeFile(target, `#!${process.execPath}
process.exitCode = process.argv.includes('--version') || process.env.LOOM_CAPABILITY === 'fixture-bearer-value' ? 0 : 99;
`, { mode: 0o700 });
  await symlink(target, ccpEntry);
  const prev = process.env.LOOM_CLAUDE_CCP_BIN;
  process.env.LOOM_CLAUDE_CCP_BIN = ccpEntry;
  t.after(() => {
    if (prev === undefined) delete process.env.LOOM_CLAUDE_CCP_BIN;
    else process.env.LOOM_CLAUDE_CCP_BIN = prev;
  });
  await writeFile(fakeHc, `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [command, ...args] = process.argv.slice(2);
const name = ${JSON.stringify('loom-auth-fixture')};
if (command === 'run') {
  const [executable, ...argv] = args.slice(args.indexOf('--') + 1);
  writeFileSync(${JSON.stringify(proof)}, JSON.stringify({ status: spawnSync(executable, argv).status,
    exposed: args.some(value => value.includes('fixture-bearer-value')) }));
}
console.log(JSON.stringify({ address: 't1', name, state: 'live' }));
`, { mode: 0o700 });
  await openNativeTui({ cli: 'claude', cwd: root, command: ccpEntry, hcCommand: fakeHc, stateDir: root,
    name: 'loom-auth-fixture', capabilityPath: keyFile, previous: { transport: 'plain-hc' } });
  assert.deepEqual(JSON.parse(await readFile(proof, 'utf8')), { status: 0, exposed: false });
});
