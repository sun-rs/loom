import assert from 'node:assert/strict';
import { execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkEvidence } from '../evidence/checks.mjs';
import { saveGatePacket } from './gate-packet.mjs';

test('C6 gate pack summarizes project evidence even when the gate ID differs from the dispatch wave', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-gate-packet-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  for (const path of [home, bin]) mkdirSync(path);
  const git = process.env.LOOM_TEST_GIT ?? '/usr/bin/git';
  symlinkSync(git, join(bin, 'git'));
  const env = { HOME: home, TMPDIR: root, PATH: bin, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const originalEnv = process.env;
  process.env = env;
  t.after(() => { process.env = originalEnv; });
  // Reuse a valid local Git candidate without committing or checking out files.
  const source = fileURLToPath(new URL('..', import.meta.url));
  execFileSync(git, ['clone', '--quiet', '--shared', '--no-checkout', '--local', source, project], { cwd: root, env });
  const evidence = join(project, '.project', 'evidence');
  mkdirSync(evidence, { recursive: true });
  const rows = [
    { addr: 'worker-tests', task: 'CELL-TEST', wave: 'G2-W1-TESTS', role: 'worker',
      command: 'node --test tests/scheduler.test.mjs', passed: 7, failed: 0 },
    { addr: 'worker-verify', task: 'CELL-VERIFY', wave: 'G2-W1-TESTS', role: 'worker',
      command: 'node --test tests/delivery.test.mjs', passed: 2, failed: 1 },
  ];
  for (const [index, row] of rows.entries()) {
    const { addr, task, command, passed, failed } = row;
    const turn = 'turn-' + (index + 1);
    const check = checkEvidence({ command, cwd: project, exitCode: Number(failed > 0), sandboxed: true,
      source: 'fixture', output: `# tests ${passed + failed}\n# pass ${passed}\n# fail ${failed}\n# skipped 0` });
    assert.deepEqual(check.counts, { passed, failed, skipped: 0 });
    writeFileSync(join(evidence, `${task}-${turn}.json`), JSON.stringify({
      version: 1, addr, task, turn, endedAt: index + 1, card: `Evidence for ${task}`,
      verification: { status: 'ok', commands: [check] },
    }));
  }

  const gate = 'gate-cell-tests';
  const packet = saveGatePacket(project, { id: 'test-packet', gate, round: 1 }, {
    // loomd selects gate members by wave or barrier before reading evidence.
    members: rows.filter(row => row.wave === gate), jobs: new Map(), messages: [],
    decisions: [], signalSummary: '', signalCount: 0,
  });
  const preview = readFileSync(packet.path, 'utf8');
  const full = packet.fullPath ? readFileSync(packet.fullPath, 'utf8') : '';
  const section = (body, heading) => body.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
  const sections = heading => [preview, full].map(body => section(body, heading)).join('\n');
  const summary = sections('Test summary');
  const cards = sections('Evidence cards').match(/CELL-(?:TEST|VERIFY)-turn-\d+\.json/g) ?? [];
  assert.deepEqual({
    count: section(preview, 'Evidence cards').match(/^\d+ cards\b/)?.[0],
    cards: [...new Set(cards)].sort(),
    verified: summary.match(/\b\d+ passed, \d+ failed\b/)?.[0],
    commands: rows.map(({ command }) => command).filter(command => summary.includes(command)),
  }, {
    count: '2 cards',
    cards: ['CELL-TEST-turn-1.json', 'CELL-VERIFY-turn-2.json'],
    verified: '1 passed, 1 failed',
    commands: rows.map(({ command }) => command),
  });
});
