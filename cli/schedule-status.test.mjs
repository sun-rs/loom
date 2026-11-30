import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { boardLines } from './status-tui.mjs';
import { printStatus, projectStatus } from './status.mjs';
import { projectIndex } from './project.mjs';
import { minute, projectFixture, start } from '../lib/cell/test-support/scheduling.mjs';

const scheduleQueue = [
  { id: 'retry-a', task: 'TASK-A', wave: 'wave-1', cli: 'claude', model: 'target-model', reason: 'quota-wait',
    detail: 'Rate limit for synthetic-user@example.test', resetsAt: start + 17 * minute },
  { id: 'retry-b', task: 'TASK-B', wave: 'wave-1', cli: 'codex', model: 'target-model', reason: 'auth-expired', resetsAt: null },
];
const board = {
  roles: [], workers: [], delivery: { counts: { pending: 0 }, oldestAgeMs: null }, gates: [],
  notifications: { count: 0, last: [] }, pyramids: [],
  release: { id: 'fixture', root: '/fixture/release', cli: '/fixture/cli', warnings: [] },
};

function verifyQueueText(text) {
  assert.match(text, /TASK-A[^\n]*quota-wait[^\n]*2026-11-28[^\n]*00:17/);
  assert.match(text, /TASK-A[^\n]*s\*\*\*@example\.test/);
  assert.match(text, /TASK-B[^\n]*auth-expired[^\n]*(?:等待恢复|awaiting recovery|unknown)/i);
  assert.doesNotMatch(text, /synthetic-user@example\.test|15:17/);
}

function localTime(t) {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

test('status collects the queue from its normal RPC', async t => {
  const { project, root } = projectFixture(t);
  mkdirSync(join(project, '.project', 'loomd'));
  projectIndex(project).initialize();
  const rpc = t.mock.fn(async () => ({ sessions: [], exits: [], scheduleQueue }));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  mkdirSync(home);
  mkdirSync(bin);
  symlinkSync('/usr/bin/git', join(bin, 'git'));

  // projectStatus starts Git with the process environment.
  const previous = { ...process.env };
  const clearEnv = () => { for (const key of Object.keys(process.env)) delete process.env[key]; };
  let status;
  try {
    clearEnv();
    Object.assign(process.env, {
      HOME: home, PATH: bin, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    });
    status = await projectStatus(project, { rpc });
  } finally {
    clearEnv();
    Object.assign(process.env, previous);
  }
  assert.equal(rpc.mock.callCount(), 1, 'status must consume scheduleQueue from the normal status RPC');
  assert.deepEqual(rpc.mock.calls[0].arguments.slice(0, 2), [project, 'status']);
  assert.deepEqual(status.scheduleQueue, scheduleQueue);
});

test('expanded status text renders local reset time and masks incident detail', t => {
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  localTime(t);
  printStatus({
    project: '/fixture', running: true, scheduleQueue, stalledDeliveries: [], awaitingUser: [], accounts: [],
    sessionHealth: [], exits: [], suppressedReplies: [], sessions: [], rotationNotices: [], seniorTools: [],
    waves: [], pendingContinuations: [], cards: [], blocked: [], notices: [], routing: { filtered: [] }, merges: [],
    cost: { rawTokens: 0, usageByRole: {}, pyramid: { state: 'ok', inversions: [] } },
  }, { all: true });
  verifyQueueText(lines.join('\n'));
});

test('Status TUI renders queue rows without altering the existing Accounts section', t => {
  localTime(t);
  const text = boardLines('/fixture', { board: { ...board, scheduleQueue } }).join('\n');
  verifyQueueText(text);
  assert.match(text, /^Accounts$/m);
  assert.doesNotMatch(boardLines('/fixture', { board }).join('\n'), /TASK-[AB]/);
});
