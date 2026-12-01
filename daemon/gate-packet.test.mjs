import assert from 'node:assert/strict';
import { execFileSync, mkdtempSync } from '../fixtures/test-process.mjs';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkEvidence } from '../lib/agent-memory/lib/check-evidence.mjs';
import { saveGatePacket } from './gate-packet.mjs';

function fixture(t) {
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
  const resolve = ref => execFileSync(git, ['rev-parse', ref], { cwd: project, env, encoding: 'utf8' }).trim();
  const candidate = resolve('HEAD');
  const base = resolve('HEAD~2');
  const makeCard = ({ addr, task, turn, head = candidate, card = `Evidence for ${task}`, command,
    failed = 0, redFile }) => {
    const check = checkEvidence({ command, cwd: project, exitCode: Number(failed > 0), sandboxed: true,
      source: 'fixture', output: `# tests 1\n# pass ${1 - failed}\n# fail ${failed}\n# skipped 0` });
    const file = `${task}-${turn}.json`;
    writeFileSync(join(evidence, file), JSON.stringify({
      version: 1, addr, task, turn, endedAt: Number(turn.split('-').at(-1)), card,
      git: { head, uncommitted: Boolean(redFile), protectedHits: redFile ? [{ path: redFile }] : [] },
      verification: { status: 'ok', commands: [check] },
    }));
    return `.project/evidence/${file}`;
  };
  const pack = (gate, members = [], args = {}) => {
    const packet = saveGatePacket(project, { id: 'test-packet', gate, round: 1, base, candidate, ...args }, {
      members, decisions: [], signalSummary: '', signalCount: 0,
    });
    const preview = readFileSync(packet.path, 'utf8');
    const full = packet.fullPath ? readFileSync(packet.fullPath, 'utf8') : '';
    return { preview, full, packet };
  };
  return { base, candidate, resolve, makeCard, pack };
}

test('C6 gate pack finds candidate evidence even when the gate ID differs from the dispatch wave', t => {
  const { makeCard, pack } = fixture(t);
  const rows = [
    { addr: 'worker-tests', task: 'CELL-TEST', wave: 'G2-W1-TESTS',
      command: 'node --test tests/scheduler.test.mjs' },
    { addr: 'worker-verify', task: 'CELL-VERIFY', wave: 'G2-W1-TESTS',
      command: 'node --test tests/delivery.test.mjs', failed: 1 },
  ];
  for (const [index, row] of rows.entries()) makeCard({ ...row, turn: `turn-${index + 1}` });

  const gate = 'gate-cell-tests';
  const { preview, full } = pack(gate, rows.filter(row => row.wave === gate));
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

test('gate pack scopes cards, failed checks and red facts to the Git candidate range', t => {
  const { base, candidate, resolve, makeCard, pack } = fixture(t);
  const addr = 'worker-verify';
  const record = (task, turn, head, options = {}) => makeCard({
    addr, task, turn: `turn-${turn}`, head, command: `node --test ${task}.test.mjs`, ...options,
  });
  const current = record('CURRENT', 1, candidate, { failed: 1, redFile: 'current-fence.md' });
  const inRange = record('INTERMEDIATE', 2, resolve('HEAD^'), { addr: 'earlier-worker' });
  const outside = [
    record('AT-BASE', 3, base, { failed: 1, redFile: 'old-fence.md' }),
    record('BEFORE-BASE', 4, resolve('HEAD~3')),
    record('NO-HEAD', 5, null),
    record('UNRELATED', 6, 'f'.repeat(40)),
  ];
  const { preview, full } = pack('wave-verify', [{ addr }]);
  const body = preview + full;
  for (const path of [current, inRange]) assert.ok(body.includes(path), path);
  for (const path of outside) assert.ok(!body.includes(path), path);
  assert.match(body, /1 passed, 1 failed/);
  assert.match(body, /node --test CURRENT\.test\.mjs · failed/);
  assert.match(body, /protected-file · current-fence\.md/);
  assert.doesNotMatch(body, /old-fence|AT-BASE\.test|BEFORE-BASE\.test|NO-HEAD\.test|UNRELATED\.test/);

  const emptyRange = pack('same-revision', [{ addr }], { base: candidate });
  assert.match(emptyRange.preview + emptyRange.full, /1 cards ·/);
  assert.doesNotMatch(emptyRange.preview + emptyRange.full, /INTERMEDIATE/);
});

test('oversized gate pack keeps a bounded summary, all evidence paths and the complete report', t => {
  const { candidate, makeCard, pack } = fixture(t);
  const longText = '候选核验'.repeat(1600);
  const paths = Array.from({ length: 12 }, (_, index) => makeCard({
    addr: 'worker', task: 'CANDIDATE', turn: `turn-${index}`, card: longText,
    command: `node --test check-${index}.test.mjs`,
  }));
  const { preview, full, packet } = pack('gate-large', [], { question: longText });
  assert.ok(Buffer.byteLength(preview) <= 16 * 1024);
  assert.match(preview, /Truncated.*16384 bytes/);
  assert.match(preview, /Diff --stat/);
  assert.match(preview, /12 passed, 0 failed/);
  assert.match(preview, /Evidence card index/);
  assert.match(preview, /\.project\/gates\/test-packet\.full\.md/);
  assert.ok(preview.includes(candidate));
  assert.ok(packet.fullPath.endsWith('.full.md'));
  for (const path of paths) assert.ok(preview.includes(path), path);
  assert.ok(full.includes(longText));
  assert.match(full, /## Diff --stat/);
  assert.match(full, /## Evidence card index/);
});

test('gate pack links to the complete evidence path index when the index itself exceeds the budget', t => {
  const { makeCard, pack } = fixture(t);
  const paths = Array.from({ length: 220 }, (_, index) => makeCard({
    addr: 'worker', task: 'LONG-CANDIDATE-' + 'x'.repeat(70), turn: `turn-${index}`,
    command: 'node --test check.test.mjs',
  }));
  const { preview, full } = pack('gate-large-index');
  assert.ok(Buffer.byteLength(preview) <= 16 * 1024);
  assert.match(preview, /\.full\.md#evidence-card-index/);
  const index = full.split('## Evidence card index\n')[1];
  assert.ok(index);
  for (const path of paths) assert.ok(index.includes(path), path);
});
