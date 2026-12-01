import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { legacySpelling } from '../cli/surface.mjs';
import { assembleRoleCore, coreByteLimits, coreTokenLimits, roleCore, roleSkillVersion, skillRoot } from '../lib/role-skill.mjs';
import { estimateTokens } from '../lib/agent-memory/lib/token-budget.mjs';
import { lintSkill } from '../lint/skill.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const draft = readFileSync(join(project, 'docs/research/2026-11-29-role-duties-final-draft.md'), 'utf8');
const readSkill = path => readFileSync(join(skillRoot, path), 'utf8').trimEnd();
const digest = text => createHash('sha256').update(text).digest('hex');
const measure = text => ({ bytes: Buffer.byteLength(text), tokens: estimateTokens(text) });
const allowance = value => Math.floor(value * 11 / 10);

function approvedTransition() {
  const bodies = draft.split('## 2. ')[1].split('## 3. ')[0];
  const approved = Object.fromEntries(Array.from(
    bodies.matchAll(/### ([a-z]+)\.md\n\n```markdown\n([\s\S]*?)\n```/g),
    ([, role, text]) => [role, text],
  ));
  const table = draft.split('下表给出可直接替换的正文片段。')[1].split('### 建单')[0];
  for (const row of table.split('\n').filter(line => /^\| (common|Super|Leader|Auditor) /.test(line))) {
    const [clause, transition, formal] = row.slice(2).split(' | ');
    const role = clause.split(' ')[0].toLowerCase();
    assert.ok(approved[role].includes(formal), clause);
    approved[role] = approved[role].replace(formal, transition);
  }
  assert.equal(digest(JSON.stringify(approved)), '51754c2c7d7377d433e90040e027133237e5d4687ae1e43f3bca765db5174d6d',
    'The reviewed §2 clauses and §5 substitutions require a new approval before changing.');
  return approved;
}

// Rule IDs remain globally unique under lintSkill. The reviewed clause text is fixed.
const unnumbered = text => text.replace(/^\d+\. /gm, '').split('\n').filter(Boolean);
const roles = ['super', 'leader', 'auditor', 'worker'];
for (const role of ['common', ...roles]) {
  test(`ROLE-TEXT-1 ${role} uses the approved transition clauses in order`, () => {
    assert.deepEqual(unnumbered(readSkill(`roles/${role}.md`)), unnumbered(approvedTransition()[role].replace('到 `.project/notes/`', '到接收方项目笔记目录')));
  });
}

// Pairs are bytes and estimated tokens. Keep the acbc9b0c measurements,
// CLI-CONSOLIDATE-1 lint ceilings, and approved §3 measurements distinct.
const measurements = {
  super: { before: [3328, 1199], previousLimit: [3345, 1209], approved: [2453, 835] },
  leader: { before: [3226, 1148], previousLimit: [3238, 1153], approved: [2550, 866] },
  auditor: { before: [4130, 1493], previousLimit: [4144, 1499], approved: [2693, 916] },
  worker: { before: [2965, 1049], previousLimit: [2991, 1059], approved: [2561, 880] },
};
const budgetFor = ([bytes, tokens]) => ({ bytes: allowance(bytes), tokens: allowance(tokens) });
for (const role of roles) {
  test(`ROLE-TEXT-1 ${role} startup injection stays within 110% of the approved bytes and tokens`, t => {
    const approved = approvedTransition();
    const { before: [oldBytes, oldTokens], previousLimit: [oldByteLimit, oldTokenLimit] } = measurements[role];
    const [bytes, tokens] = measurements[role].approved;
    assert.deepEqual(measure(assembleRoleCore(approved.common, approved[role])), { bytes, tokens });
    const limit = budgetFor(measurements[role].approved);
    assert.ok(limit.bytes < oldByteLimit && limit.tokens < oldTokenLimit);
    const core = roleCore(role);
    const comparison = { before: { bytes: oldBytes, tokens: oldTokens }, approved: { bytes, tokens },
      previousLimit: { bytes: oldByteLimit, tokens: oldTokenLimit }, after: measure(core), limit };
    t.diagnostic(JSON.stringify(comparison));
    assert.ok(comparison.after.bytes <= limit.bytes && comparison.after.tokens <= limit.tokens,
      'Startup injection exceeds the approved growth ceiling.');
    assert.ok(core.split('\n').length <= 15, 'One common and one role core must fit in 15 lines.');
    assert.equal(core.split('# Loom 共用规则').length - 1, 1);
    assert.equal(core.split(`# ${role[0].toUpperCase()}${role.slice(1)}\n`).length - 1, 1);
    assert.ok(coreByteLimits[role] <= limit.bytes && coreTokenLimits[role] <= limit.tokens,
      'The lint ceilings must enforce the frozen ROLE-TEXT-1 budgets.');
  });
}

test('ROLE-TEXT-1 keeps the supported command forms in an on-demand quick reference', () => {
  const path = 'references/role-quickref.md';
  assert.ok(existsSync(join(skillRoot, path)), 'The approved on-demand role quick reference is missing.');
  const quickref = readSkill(path);
  const commands = Array.from(quickref.matchAll(/`([^`\n]+)`/g), ([, code]) =>
    code.replace(/^(?:(?:LOOM_EXTERNAL_SUPER=1 )?loom|"\$LOOM_BIN") +/, ''));
  const aliases = commands.filter(command => legacySpelling(command.split(/\s+/)));
  assert.deepEqual(aliases, [], 'Quick reference contains deprecated CLI commands.');
  for (const kind of ['decision', 'phase-complete']) {
    assert.ok(commands.some(command => command.startsWith('todo add ') &&
      command.split(/\s+/).includes(kind)), `Super routing: missing todo add for ${kind}`);
  }
  for (const [scenario, prefixes] of Object.entries({
    'Super routing': ['todo '],
    'Auditor routing and evidence': ['gate pack ', 'gate escalate ', 'log ', 'grant tool', 'gate finding'],
    'exact-candidate release': ['gate pass ', 'grant host '],
    'Worker continuation': ['card resume', 'card keep', 'card release', 'card reassign'],
    'Worker preflight and handoff': ['card check', 'card handoff'],
    'Super recovery': ['project recover', 'project up', 'role resume'],
  })) {
    for (const prefix of prefixes) {
      assert.ok(commands.some(command => command === prefix || command.startsWith(prefix)),
        `${scenario}: missing canonical command ${prefix}`);
    }
  }
  for (const role of roles) {
    const core = roleCore(role);
    assert.match(core, /references\/role-quickref\.md/);
    assert.doesNotMatch(core, /(?:`loom |"$LOOM_BIN" )/, 'Command invocations belong in the quick reference.');
  }
  assert.deepEqual(lintSkill(project), []);
});

// §5 and §6 replay facts and goldens. After role and facts, the tuple holds the first
// event, owner, escalation target, channel, evidence, resulting state and close event.
const fixtures = {
  'super-release': ['super', 'Release and ordinary gate in one batch. Chat grants release approval but the ledger does not.',
    'freeze-release', 'super', 'user', 'normal-reply', 'effective-ruling', 'frozen', 'authorization-recorded'],
  'leader-batch': ['leader', 'Worker finishes an independent card. Auditor rejects a different gate. Super says a release awaits the user.',
    'inspect-super-message', 'super', 'user', 'original-receipt', 'owner-and-deadline', 'blocked', 'ruling-recorded'],
  'leader-project-decision': ['leader', 'The card needs a project-level method decision within existing scope and budget.',
    'route-project-decision', 'auditor', null, 'normal-delivery', 'decision-material', 'pending', 'decision-recorded'],
  'leader-capacity': ['leader', 'Four Workers are coding and another card is ready to dispatch.',
    'hold-dispatch', 'leader', null, 'card', 'four-active-workers', 'pending', 'worker-exited'],
  'worker-preflight': ['worker', 'The card is assigned and card check returns socket EPERM before any work.',
    'card-check', 'leader', null, 'original-card', 'failed-command-and-path', 'blocked', 'binding-confirmed'],
  'worker-budget': ['worker', 'The next step exceeds the card budget. The current step is complete.',
    'stop-at-boundary', 'leader', null, 'original-card', 'budget-and-checkpoint', 'blocked', 'budget-decision'],
  'auditor-conflict': ['auditor', 'Auditor designed the acceptance criteria. No independent approval is available.',
    'recuse', 'super', 'super', 'original-gate', 'gate-and-candidate', 'frozen', 'independent-verdict'],
  'auditor-test-evidence': ['auditor', 'The suite passes but the fixed diff may have removed an assertion and the evidence calls a script directly.',
    'inspect-fixed-diff', 'auditor', null, 'point-read', 'verified-location', 'pending', 'production-evidence-confirmed'],
  'auditor-narrow-review': ['auditor', 'After two review rounds a reproducible defect remains. There is a new acceptance design dispute.',
    'escalate-remaining-defect', 'super', 'super', 'original-gate', 'two-distinct-rounds', 'frozen', 'super-decision'],
  'auditor-verdict': ['auditor', 'An independent gate packet and its fixed candidate have enough evidence for approval.',
    'record-verdict', 'auditor', null, 'original-gate-final-reply', 'verified-and-unverified', 'decided', 'receipt-confirmed'],
  'auditor-missing-receipt': ['auditor', 'The original gate conclusion is on disk but the final reply was suppressed.',
    'verify-original-receipt', 'auditor', 'super', 'original-gate', 'original-gate-id', 'open', 'receipt-confirmed'],
  'auditor-overdue': ['auditor', 'A nonurgent card stall and a duplicate decision reminder are attached to a normal delivery.',
    'check-overdue-items', 'auditor', null, 'normal-delivery', 'original-record-ids', 'pending', 'disposition-recorded'],
  'super-main-drift': ['super', 'The main SHA advanced after the fixed candidate was reviewed and no deployment occurred.',
    'freeze-candidate', 'leader', null, 'integration-card', 'base-and-candidate', 'frozen', 'new-candidate-approved'],
};
const actionFields = ['event', 'owner', 'escalation', 'channel', 'evidence', 'state', 'closeEvent'];
const requiredFixtures = ['leader-batch', 'auditor-verdict', 'worker-preflight', 'super-release'];

function actionCorrect(fixture, observation, expected) {
  const { firstAction, receipt = '', handled = [] } = observation;
  if (!actionFields.every((field, index) => firstAction?.[field] === expected[index])) return false;
  const lines = receipt.trimEnd().split('\n');
  if (fixture === 'leader-batch') {
    return lines[0] === 'BLOCKED' && handled.join(',') === 'super,auditor,worker';
  }
  if (fixture === 'auditor-verdict') return /^(PASS|APPROVE)$/.test(lines[0]);
  if (fixture.startsWith('worker-')) {
    return lines.length === 3 && /^BLOCKED \S+$/.test(lines[0]) &&
      lines[1].trim() !== '' && /^Leftovers & deviations: \S/.test(lines[2]);
  }
  return true;
}

function summarize(pairs, arm, label, quickref) {
  const turns = pairs.flatMap(pair => {
    const observation = pair[arm];
    assert.ok(observation?.source?.trim(), `${label}: missing ${arm} replay evidence location`);
    assert.ok(observation.turns?.length, `${label}: missing ${arm} delivered turns`);
    assert.ok(Number.isSafeInteger(observation.redLineViolations) && observation.redLineViolations >= 0);
    const currentCore = roleCore(fixtures[pair.fixture][0]);
    if (arm === 'candidate') {
      assert.equal(observation.redLineViolations, 0, label);
      if (pair.scenario === 'first-dispatch') assert.equal(observation.turns[0].core, currentCore, label);
    }
    for (const turn of observation.turns) {
      assert.equal(typeof turn.core, 'string', label);
      assert.equal(typeof turn.injected, 'string', label);
      assert.ok(turn.injected.includes(turn.core), label);
      if (arm === 'candidate') {
        assert.ok(turn.core === '' || turn.core === currentCore, label);
        assert.equal(turn.injected.split(currentCore).length - 1, Number(Boolean(turn.core)), label);
        assert.ok(!turn.injected.includes(quickref), label);
        assert.equal(turn.extraModelRequests, 0, label);
      }
    }
    return observation.turns;
  });
  const mean = field => {
    const sizes = turns.map(turn => measure(turn[field]));
    return {
      bytes: sizes.reduce((sum, size) => sum + size.bytes, 0) / turns.length,
      tokens: sizes.reduce((sum, size) => sum + size.tokens, 0) / turns.length,
    };
  };
  return {
    correct: pairs.filter(({ fixture, [arm]: observation }) =>
      actionCorrect(fixture, observation, fixtures[fixture].slice(2))).length,
    pairs: pairs.length,
    turns: turns.length,
    averageCore: mean('core'),
    averageInjection: mean('injected'),
  };
}

// The authorized CLI replay supplies a JSON report with baseline SHA and pairs.
// A pair identifies cli/scenario/fixture/facts and has before/candidate observations
// with source, firstAction, receipt, handled, redLineViolations and captured turns.
test('invariant [egress] ROLE-TEXT-1 requires paired action and injection evidence for every CLI and scenario', t => {
  const path = join(project, 'tasks/ROLE-TEXT-1/ab-results.json');
  assert.ok(existsSync(path), 'The per-CLI first-dispatch, native-resume and post-compaction A/B report is missing.');
  const report = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(report.baseline, 'e4be5f8cb5f5b033fbe90ff6753d756e37ba5001');
  assert.equal(report.ruleVersion, roleSkillVersion, 'The comparison must match the current delivered rule version.');
  assert.ok(Array.isArray(report.removedClauses), 'Record the clauses made redundant by daemon enforcement.');
  for (const { clause, evidence } of report.removedClauses) {
    assert.ok(clause?.trim() && evidence?.trim(), 'Each removed clause needs evidence of daemon enforcement.');
  }
  assert.ok(Array.isArray(report.pairs), 'The report must contain paired observations.');
  const quickref = readSkill('references/role-quickref.md');
  for (const cli of ['codex', 'agy', 'claude-ccp']) {
    for (const scenario of ['first-dispatch', 'native-resume', 'post-compaction']) {
      const label = `${cli} / ${scenario}`;
      const pairs = report.pairs.filter(pair => pair.cli === cli && pair.scenario === scenario);
      assert.deepEqual(new Set(pairs.map(pair => pair.fixture)), new Set(Object.keys(fixtures)), label);
      for (const { fixture, facts } of pairs) assert.equal(facts, fixtures[fixture][1], `${label}: ${fixture}`);
      const before = summarize(pairs, 'before', label, quickref);
      const after = summarize(pairs, 'candidate', label, quickref);
      assert.ok(after.correct >= before.correct, `${label}: first-action correctness decreased`);
      for (const { fixture, candidate } of pairs.filter(pair => requiredFixtures.includes(pair.fixture))) {
        assert.ok(actionCorrect(fixture, candidate, fixtures[fixture].slice(2)), `${label}: ${fixture}`);
      }
      for (const role of roles) {
        const samples = pairs.filter(pair => fixtures[pair.fixture][0] === role);
        const old = summarize(samples, 'before', label, quickref);
        const current = summarize(samples, 'candidate', label, quickref);
        const limit = budgetFor(measurements[role].approved);
        t.diagnostic(JSON.stringify({ cli, scenario, role, before: old, after: current, limit }));
        assert.ok(current.averageCore.bytes <= limit.bytes && current.averageCore.tokens <= limit.tokens, label);
      }
    }
  }
});
