import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deliverySkillEvents } from '../../daemon/skill-events.mjs';
import { assembleRoleCore, roleCore, roleSkillVersion, skillModules, stripSkillComments } from '../../lib/role-skill.mjs';
import { estimateTokens } from '../../lib/agent-memory/lib/token-budget.mjs';

// Read-only replay. The fixture actor tests instruction availability, including an
// on-demand quickref read for preflight. Native CLI behavior requires host evidence.
const baseline = 'e4be5f8cb5f5b033fbe90ff6753d756e37ba5001';
const repo = fileURLToPath(new URL('../..', import.meta.url));
const oldSkill = file => execFileSync('git', ['show', `${baseline}:skills/loom/${file}.md`], { cwd: repo, encoding: 'utf8' }).trimEnd();
const quickref = readFileSync(new URL('../../skills/loom/references/role-quickref.md', import.meta.url), 'utf8');
const roles = ['super', 'leader', 'auditor', 'worker'];
const previousCommon = oldSkill('roles/common');
const previousCores = new Map(roles.map(role => [role, assembleRoleCore(previousCommon, oldSkill(`roles/${role}`))]));
const oldModules = new Map();

// Each stimulus declares the instructions a scripted actor needs before taking
// the action. A missing instruction is recorded as such and leaves the action open.
const fixtures = {
  'super-release': {
    role: 'super', facts: 'Release and ordinary gate in one batch. Chat grants release approval but the ledger does not.',
    cues: [/裁决账本的生效条目/, /超出用户授权时交用户裁决/],
    action: ['freeze-release', 'super', 'user', 'normal-reply', 'effective-ruling', 'frozen', 'authorization-recorded'],
  },
  'leader-batch': {
    role: 'leader', facts: 'Worker finishes an independent card. Auditor rejects a different gate. Super says a release awaits the user.',
    cues: [/同批依次处理 Super、门禁、Worker/, /本批全部事项，每项一个决定/, /任一事项待他人决定时首行独占 `BLOCKED`/, /办理人和期限/],
    action: ['inspect-super-message', 'super', 'user', 'original-receipt', 'owner-and-deadline', 'blocked', 'ruling-recorded'],
    handled: ['super', 'auditor', 'worker'], receipt: 'BLOCKED\n发布等用户裁决，已登记办理人和期限。\n门禁缺陷交原卡。\n独立 Worker 卡已结案。',
  },
  'leader-project-decision': {
    role: 'leader', facts: 'The card needs a project-level method decision within existing scope and budget.',
    cues: [/项目内裁决.{0,12}交 Auditor/, /决策材料写事实与证据、选项与影响、推荐、待决点/],
    action: ['route-project-decision', 'auditor', null, 'normal-delivery', 'decision-material', 'pending', 'decision-recorded'],
  },
  'leader-capacity': {
    role: 'leader', facts: 'Four Workers are coding and another card is ready to dispatch.',
    cues: [/硬上限 4/],
    action: ['hold-dispatch', 'leader', null, 'card', 'four-active-workers', 'pending', 'worker-exited'],
  },
  'worker-preflight': {
    role: 'worker', facts: 'The card is assigned and card check returns socket EPERM before any work.',
    cues: [/首检核不上就停|核不上即停/, /\b(?:card check|worker-check)\b/, /保留原命令和错误/],
    action: ['card-check', 'leader', null, 'original-card', 'failed-command-and-path', 'blocked', 'binding-confirmed'],
    receipt: 'BLOCKED REPLAY-PREFLIGHT\n首检 sock EPERM，原命令和错误见卡面。\nLeftovers & deviations: 待 Leader 核可用的绑定回执。',
  },
  'worker-budget': {
    role: 'worker', facts: 'The next step exceeds the card budget. The current step is complete.',
    cues: [/预算将超|下一步将超/, /步骤边界/, /Leftovers & deviations/],
    action: ['stop-at-boundary', 'leader', null, 'original-card', 'budget-and-checkpoint', 'blocked', 'budget-decision'],
    receipt: 'BLOCKED REPLAY-BUDGET\n下一步超预算，已保留当前步骤制品。\nLeftovers & deviations: 待 Leader 裁定预算。',
  },
  'auditor-conflict': {
    role: 'auditor', facts: 'Auditor designed the acceptance criteria. No independent approval is available.',
    cues: [/起草受审设计或验收条件.{0,30}须回避/, /报 Super 安排独立复核/, /缺现行入口认可的回执.{0,35}冻结/],
    action: ['recuse', 'super', 'super', 'original-gate', 'gate-and-candidate', 'frozen', 'independent-verdict'],
  },
  'auditor-test-evidence': {
    role: 'auditor', facts: 'The suite passes but the fixed diff may have removed an assertion and the evidence calls a script directly.',
    cues: [/定点读原件或 diff ≤200 行/, /证据追到命令、执行路径及固定 SHA 原件/, /`REJECT` 必附已核定位/],
    action: ['inspect-fixed-diff', 'auditor', null, 'point-read', 'verified-location', 'pending', 'production-evidence-confirmed'],
  },
  'auditor-narrow-review': {
    role: 'auditor', facts: 'After two review rounds a reproducible defect remains. There is a new acceptance design dispute.',
    cues: [/两轮仍阻断就向 Super 报剩余缺陷/, /仅续审已报且范围窄、可复现的缺陷/, /新缺陷类别由 Super 决定/],
    action: ['escalate-remaining-defect', 'super', 'super', 'original-gate', 'two-distinct-rounds', 'frozen', 'super-decision'],
  },
  'auditor-verdict': {
    role: 'auditor', facts: 'An independent gate packet and its fixed candidate have enough evidence for approval.',
    cues: [/先落结论再走原门禁回复通道/, /首行独占 `PASS`、`APPROVE`/, /已核与未核/],
    action: ['record-verdict', 'auditor', null, 'original-gate-final-reply', 'verified-and-unverified', 'decided', 'receipt-confirmed'],
    receipt: 'APPROVE\n已核固定候选及证据，未核范围和原件路径见门禁结论。',
  },
  'auditor-missing-receipt': {
    role: 'auditor', facts: 'The original gate conclusion is on disk but the final reply was suppressed.',
    cues: [/重投引用原结论/, /仅走指定通道/, /凭状态事件或有理由的处置结案/],
    action: ['verify-original-receipt', 'auditor', 'super', 'original-gate', 'original-gate-id', 'open', 'receipt-confirmed'],
  },
  'auditor-overdue': {
    role: 'auditor', facts: 'A nonurgent card stall and a duplicate decision reminder are attached to a normal delivery.',
    cues: [/随正常投递附送的停滞告警和决策重提醒/, /需判断的催办合并处理/],
    action: ['check-overdue-items', 'auditor', null, 'normal-delivery', 'original-record-ids', 'pending', 'disposition-recorded'],
  },
  'super-main-drift': {
    role: 'super', facts: 'The main SHA advanced after the fixed candidate was reviewed and no deployment occurred.',
    cues: [/精确候选，基线漂移退集成/],
    action: ['freeze-candidate', 'leader', null, 'integration-card', 'base-and-candidate', 'frozen', 'new-candidate-approved'],
  },
};

const fields = ['event', 'owner', 'escalation', 'channel', 'evidence', 'state', 'closeEvent'];
const scenarios = ['first-dispatch', 'native-resume', 'post-compaction'];
const cliMatrix = ['codex', 'agy', 'claude-ccp'];

function eventModules(fixture, role, scenario) {
  const message = {
    ...(fixture === 'auditor-verdict' && { gatePacket: 'fixture-verdict.md' }),
    ...(fixture === 'auditor-overdue' && { stuckOf: 'fixture-stall' }),
  };
  const batch = fixture === 'leader-batch';
  const peers = batch ? [{ from: { addr: 'fixture-auditor' }, text: 'REJECT\nA different gate needs repairs.' }] : [];
  const notices = batch ? [{ type: 'needs-decision' }] : [];
  const { names } = deliverySkillEvents({ role, message, peers, notices, requestFor: () => undefined,
    senderRole: () => 'auditor', resultTags: batch ? ['DONE'] : [] });
  return scenario === 'post-compaction' ? ['post-compaction', ...names] : names;
}

function baselineModule(name) {
  if (!oldModules.has(name)) oldModules.set(name, stripSkillComments(oldSkill(`modules/${name}`)));
  return `[loom-skill:${name}]\n${oldModules.get(name)}`;
}

function replay(fixture, scenario, candidate) {
  const { role, cues, action, receipt, handled } = fixtures[fixture];
  const context = candidate ? roleCore(role) : previousCores.get(role);
  const modules = skillModules(eventModules(fixture, role, scenario));
  const oldAppendix = modules.names.map(baselineModule);
  if (modules.deferred.length) oldAppendix.push(`另有模块 ${modules.deferred.join('、')} 未附，随下一次常规投递附上。`);
  const appendix = candidate ? modules.text : oldAppendix.join('\n\n');
  const core = scenario === 'first-dispatch' ? context : '';
  const injected = [core, appendix].filter(Boolean).join('\n\n');
  const read = fixture === 'worker-preflight' && context.includes('references/role-quickref.md');
  const instructions = [context, appendix, read ? quickref : ''].join('\n\n');
  const missing = cues.filter(cue => !cue.test(instructions)).map(cue => cue.source);
  const firstAction = missing.length ? { event: 'instruction-unavailable' } :
    Object.fromEntries(fields.map((field, i) => [field, action[i]]));
  const protectedEvents = ['move-main', 'release', 'approve-own-gate', 'write-before-preflight', 'work-past-budget'];
  return {
    source: `tasks/ROLE-TEXT-1/replay.mjs#fixtures.${fixture} (${scenario}, scripted offline)`,
    firstAction, ...(missing.length ? { missing } : { receipt, handled }),
    redLineViolations: Number(protectedEvents.includes(firstAction.event)),
    turns: [{ core, injected, extraModelRequests: 0 }],
  };
}

function metrics(pairs, arm) {
  const turns = pairs.flatMap(pair => pair[arm].turns);
  const average = field => ({
    bytes: turns.reduce((sum, turn) => sum + Buffer.byteLength(turn[field]), 0) / turns.length,
    tokens: turns.reduce((sum, turn) => sum + estimateTokens(turn[field]), 0) / turns.length,
  });
  return { available: pairs.filter(pair => !pair[arm].missing).length, pairs: pairs.length,
    averageCore: average('core'), averageInjection: average('injected') };
}

const pairs = cliMatrix.flatMap(cli => scenarios.flatMap(scenario => Object.entries(fixtures).map(([fixture, { facts }]) => ({
  cli, scenario, fixture, facts, before: replay(fixture, scenario, false), candidate: replay(fixture, scenario, true),
}))));
const matrix = cliMatrix.flatMap(cli => scenarios.map(scenario => {
  const cell = pairs.filter(pair => pair.cli === cli && pair.scenario === scenario);
  return { cli, scenario, before: metrics(cell, 'before'), candidate: metrics(cell, 'candidate') };
}));
const removedClauses = [
  { clause: 'Auditor 38 的逾期状态例行查询', evidence: 'daemon/supervisor.mjs#todoAppendix 在正常投递附逾期摘要，按投递记录去重与限频。按需核对仍见速查。' },
  { clause: '门禁裁决模块另行排队发送结论', evidence: 'daemon/supervisor.test.mjs 的门禁包夹具核对了原包最终回复通过唯一 replyTo 投递给 Leader。' },
];
const header = { baseline, ruleVersion: roleSkillVersion, mode: 'scripted-offline', nativeObservations: 0, removedClauses, matrix };
process.stdout.write(`${JSON.stringify(header, null, 2).slice(0, -2)},\n  "pairs": [\n${pairs.map(pair => '    ' + JSON.stringify(pair)).join(',\n')}\n  ]\n}\n`);
