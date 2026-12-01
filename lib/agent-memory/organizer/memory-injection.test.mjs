import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { injectionFixture } from '../fixtures/injection.mjs';
import { deliveryId } from '../lib/delivery.mjs';
import { createAccess } from '../memory/access.mjs';
import { createIndexQuery } from '../memory/index-query.mjs';
import { buildOarLaunch, buildResumeLaunch, buildSwitchLaunch, buildTuiLaunch, codexMemoryArgs }
  from '../memory/launch-config.mjs';

const now = () => Date.parse('2026-11-26T12:00:00Z');
const binding = (role, project, fields = {}) => ({
  role, project, principal: role, sessionId: role + '-session', dependencies: [],
  attachments: [], authorizedIds: { memory: [], history: [] }, ...fields,
});
const item = (id, project, fields = {}) => ({
  id, project, revision: 1, layer: 'shared', kind: 'lesson', status: 'active',
  title: 'Fixture ' + id, body: 'Synthetic memory body', keywords: [], ...fields,
});
const rows = result => result.rows.map(row => row.id);

const shared = 'MEM-SHARED';
const ruling = 'MEM-USER-RULING';
const preference = 'MEM-USER-PREFERENCE';
const indexText = '背景笔记，仅供参考，使用前核验\n- ' + shared;
function flag(argv, name) {
  const index = argv.findLastIndex(arg => arg === name || arg.startsWith(name + '='));
  if (index < 0) return;
  return argv[index] === name ? argv[index + 1] : argv[index].slice(name.length + 1);
}

function assertCodexOverrides(argv) {
  const overrides = argv.flatMap((arg, index) => {
    if (arg === '-c' || arg === '--config') return [argv[index + 1]];
    return arg.startsWith('--config=') ? [arg.slice('--config='.length)] : [];
  });
  for (const key of codexKeys) {
    assert.equal(overrides.findLast(arg => arg?.startsWith(key + '=')), key + '=false');
  }
}

const fixture = t => injectionFixture(t, now);
const nativeFixture = fixture;
const nativeLaunches = (fixture, cli) => fixture.launches.get(cli);

test('5d launch configuration disables Claude native memory', async () => {
  const launch = await buildOarLaunch({ provider: 'claude', binding: binding('leader', 'A') });
  assert.equal(launch.env.CLAUDE_CODE_ENTRYPOINT, 'loom');
  assert.equal(launch.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
});

for (const [mode, build] of [['resume', buildResumeLaunch], ['switch', buildSwitchLaunch]]) {
  test(`5d ${mode} configuration disables Codex native memory`, async () => {
    const actor = binding('leader', 'A');
    const launch = await build({ provider: 'codex', binding: actor });
    assert.deepEqual(launch.binding, actor);
    assertCodexOverrides(launch.argv);
  });
}

function seedHidden(f) {
  f.publish(item('MEM-HIDDEN-PRIVATE', f.project, { layer: 'private', owner: 'super', importance: 99 }));
  f.publish(item('MEM-HIDDEN-FOREIGN', 'other-project', { importance: 99 }));
}

for (const [budget, count, title] of [['line', 203, 'Short title'], ['UTF-8 byte', 90, '界'.repeat(145)]]) {
  test(`5c launch config: Claude system index filters by role and respects the ${budget} budget`, async t => {
    const f = nativeFixture(t);
    seedHidden(f);
    const visible = Array.from({ length: count }, (_, i) => `MEM-NATIVE-${i}`);
    for (const id of visible) f.publish(item(id, f.project, { title }));
    f.publish(item(ruling, null, { layer: 'user', kind: 'ruling', importance: 99 }));
    await f.spawn('leader', 'claude', 'Startup index probe');
    const [{ system }] = nativeLaunches(f, 'claude');
    assert.doesNotMatch(system, /MEM-HIDDEN-(?:PRIVATE|FOREIGN)/);
    const lines = system.trimEnd().split('\n');
    const start = lines.findIndex(line => line.includes('仅供参考') || line.includes(ruling));
    assert.ok(start >= 0, 'missing memory index in the native system prompt');
    const index = lines.slice(start).join('\n');
    const marker = [...title].slice(0, 12).join('');
    const loaded = index.split('\n').filter(line => line.startsWith('- ') && line.includes(marker));
    assert.match(index, /MEM-USER-RULING/);
    assert.ok(loaded.length > 0 && loaded.length < count);
    assert.equal(new Set(loaded).size, loaded.length);
    assert.ok(lines.length - start <= 200, 'memory index exceeds 200 lines');
    assert.ok(Buffer.byteLength(index, 'utf8') <= 25_000, 'memory index exceeds 25 KB');
    assert.equal(lines.at(-1), `另有 ${count - loaded.length} 条未加载`);
  });
}

test('5c Claude launch config keeps the startup system index without settings hooks', async t => {
  const f = nativeFixture(t);
  seedHidden(f);
  f.publish(item(shared, f.project));
  f.publish(item(ruling, null, { layer: 'user', kind: 'ruling' }));
  await f.spawn('leader', 'claude', 'Compact hook probe');
  const [{ argv, system }] = nativeLaunches(f, 'claude');
  const settings = JSON.parse(flag(argv, '--settings') ?? '{}');
  assert.equal(settings.hooks, undefined, 'Claude under CCP must not inject hooks in --settings');
  assert.match(system, /MEM-SHARED/);
  assert.match(system, /MEM-USER-RULING/);
  assert.doesNotMatch(system, /MEM-HIDDEN-(?:PRIVATE|FOREIGN)/);
});

for (const [provider, systemPrompt] of [
  ['claude', launch => launch.argv.includes('--append-system-prompt') && flag(launch.argv, '--append-system-prompt')],
  ['codex', launch => launch.threadConfig.developerInstructions ?? launch.threadConfig.developer_instructions ??
    launch.argv.find(arg => arg.startsWith('developer_instructions='))?.replaceAll('\\n', '\n')],
  ['opencode', launch => Object.values(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT ?? '{}').agent ?? {})
    .map(agent => agent.prompt).join('\n')],
]) {
  test(`5c ${provider}: startup index goes in the native system instructions`, async () => {
    const launch = await buildOarLaunch({ provider, binding: binding('leader', 'A'), indexText, argv: [] });
    assert.ok(systemPrompt(launch)?.includes?.(indexText), `${provider} did not receive the index at launch`);
  });
  for (const role of ['leader', 'auditor']) {
    test(`6e.1 ${provider} ${role} startup system instructions teach memory writing`, async () => {
      const launch = await buildOarLaunch({ provider, binding: binding(role, 'A'), indexText: '', argv: [] });
      assertMemoryWritingRules(systemPrompt(launch));
    });
  }
  test(`6e.1 R22 ${provider} Worker startup omits memory writing rules`, async () => {
    const launch = await buildOarLaunch({ provider, binding: binding('worker', 'A'), indexText: '', argv: [] });
    assertNoMemoryWritingRules(systemPrompt(launch));
  });
}

// Fingerprints of selected 12-word windows from the local Claude Code 2.1.331
// references. The test carries no source excerpts or dependency on local files.
const proprietaryWindows = new Set([
  '3f05cdd9dad75bffeaf637f187098f9de810e262ff5a744ec43efc2a8f32cdbf',
  '1d26f8794a638eab28d7b24c558acb6917e7b95da662597865c902dbc96d0c16',
  '98fb92328b78d245de25d12c363f1b58d986ff7084a642461a0356badbc46ef4',
  '75e03b1d507b0e18a1d744e232cf15cec1c14fa2270d9e948f4379a29fe58c5a',
  '1768e42e147d19615231ed17ff7d30a91c89bac48595894fb4a4f89adf1be722',
  '6a69f79f576e03621bbd49220c650884e87767d6beaade978b09547e459b2e9c',
  '67b32204e932252748840ae30872664e95780e9a022b90ec39856cbee8a0eef6',
  '3523ce4346612a1e64c27c984f2c54fb7d9024732d1f8b45a1a8dbd089401477',
]);

function assertMemoryWritingRules(prompt) {
  assert.ok(typeof prompt === 'string' && prompt.trim(), 'startup carries memory writing instructions even with an empty index');
  const words = prompt.toLowerCase().match(/[a-z]+/g) ?? [];
  for (let i = 0; i + 12 <= words.length; i++) {
    const fingerprint = createHash('sha256').update(words.slice(i, i + 12).join(' ')).digest('hex');
    assert.ok(!proprietaryWindows.has(fingerprint), 'startup repeats a proprietary source passage');
  }
  for (const [rule, pattern] of Object.entries({
    'write for future sessions': /durable|persistent|future sessions?|长期|后续会话|跨会话/iu,
    'user memory': /\buser\b/iu,
    'feedback memory': /\bfeedback\b/iu,
    'project memory': /\bproject\b/iu,
    'reference memory': /\breference\b/iu,
    'exclude code structure': /code(?:base)? (?:structure|layout)|代码结构/iu,
    'exclude Git history': /git history|git\s*历史/iu,
    'exclude existing repository content': /already (?:documented|in the (?:repo|repository))|(?:仓库|项目)(?:中|里)?(?:已有|已记录|已记载)/iu,
    'exclude current-conversation details': /current (?:turn|conversation)|single[- ]turn|当前(?:轮|对话)|单轮/iu,
    'check for duplicates before writing': /deduplicat|duplicate|查重|重复条目/iu,
    'revise the existing entry': /update (?:the )?existing|revise (?:the )?existing|更新(?:原|现有|已有)|优先(?:修订|更新)/iu,
    'correct outdated memory': /stale|outdated|obsolete|过时|失效/iu,
    'explain why': /\bWhy\b/u,
    'explain how to apply it': /\bHow to apply\b/iu,
    'write command': /\bloom mem write\b/u,
    'update command': /\bloom mem update\b/u,
    'invalidate command': /\bloom mem invalidate\b/u,
  })) assert.match(prompt, pattern, rule);
}

function assertNoMemoryWritingRules(prompt) {
  assert.doesNotMatch(prompt || '', /\bloom mem (?:write|update|invalidate)\b|\bHow to apply\b/iu);
}

for (const role of ['leader', 'auditor']) {
  test(`6e.1 agy ${role} first briefing teaches memory writing`, async t => {
    const f = fixture(t);
    const { session, deliveryId: first } = await f.spawn(role, 'agy', 'First briefing');
    await f.tick();
    const inputs = f.inputs(session);
    assert.equal(inputs.length, 1);
    assert.equal(deliveryId(inputs[0]), first);
    assertMemoryWritingRules(inputs[0]);
  });
}

test('5c agy: the first existing briefing contains the authorized startup index', async t => {
  const f = fixture(t);
  f.publish(item(shared, f.project));
  f.publish(item(ruling, null, { layer: 'user', kind: 'ruling' }));
  f.publish(item('MEM-HIDDEN', 'other-project'));
  const { session, deliveryId: first } = await f.spawn('leader', 'agy', 'First briefing');
  await f.tick();
  const inputs = f.inputs(session);
  assert.equal(inputs.length, 1);
  assert.equal(deliveryId(inputs[0]), first);
  assert.match(inputs[0], /First briefing/);
  assert.match(inputs[0], /MEM-SHARED/);
  assert.match(inputs[0], /MEM-USER-RULING/);
  assert.doesNotMatch(inputs[0], /MEM-HIDDEN/);
});

test('5c R18 and R22: startup visibility and user-layer write authorization', async () => {
  const entries = [
    item(shared, 'A'), item(ruling, null, { layer: 'user', kind: 'ruling' }),
    item(preference, null, { layer: 'user', kind: 'preference' }),
    item('MEM-USER-LESSON', null, { layer: 'user' }),
    item('MEM-SUPER-PRIVATE', null, { layer: 'private', owner: 'super' }),
    item('MEM-AUDITOR-PRIVATE', 'A', { layer: 'private', owner: 'auditor' }),
    item('MEM-OTHER-PROJECT', 'B'),
  ];
  const access = createAccess({ entries, now });
  const query = createIndexQuery({ access });
  for (const role of ['super', 'auditor', 'leader', 'worker']) {
    const actor = binding(role, 'A', { attachments: [shared] });
    const expected = {
      super: entries.map(entry => entry.id), auditor: [ruling, preference, shared, 'MEM-AUDITOR-PRIVATE'],
      leader: [ruling, preference, shared], worker: [],
    }[role];
    assert.deepEqual(rows(await query.index(actor)).sort(), expected.sort(), role);
    if (role === 'auditor' || role === 'leader') {
      for (const entry of entries.slice(1, 3)) {
        assert.equal((await access.show(actor, entry.id)).item.id, entry.id);
        assert.equal(access.canWrite(actor, entry), false);
        assert.equal(access.canRevise(actor, entry), false);
      }
    }
  }
});

for (const [name, count, title] of [['line', 203, 'Short title'], ['UTF-8 byte', 90, '界'.repeat(145)]]) {
  test(`5c startup: ${name} budget counts the entire index and reports the exact omission count`, async () => {
    const visible = Array.from({ length: count }, (_, i) => item('MEM-' + i, 'A', { title }));
    const hidden = item('MEM-HIDDEN', 'B', { importance: 99 });
    // Isolate these hard ceilings from any pre-existing token estimator.
    const query = createIndexQuery({ access: createAccess({ entries: [...visible, hidden], now }), countTokens: () => 0 });
    const index = await query.index(binding('leader', 'A'));
    const lines = index.text.trimEnd().split('\n');
    assert.ok(lines.length <= 200, `got ${lines.length} lines`);
    assert.ok(Buffer.byteLength(index.text, 'utf8') <= 25_000, 'index exceeds 25 KB');
    assert.ok(index.rows.length > 0 && index.rows.length < count);
    assert.equal(lines.at(-1), `另有 ${count - index.rows.length} 条未加载`);
    assert.doesNotMatch(index.text, /MEM-HIDDEN/);
    for (const row of index.rows) assert.ok(lines.includes(row.line), 'truncation keeps a whole row');
  });
}

test('5c startup: reference-note guidance is scoped to non-rulings', async () => {
  const decision = item(ruling, null, { layer: 'user', kind: 'ruling' });
  const note = item(shared, 'A');
  const query = createIndexQuery({ access: createAccess({ entries: [decision, note], now }) });
  const { text, rows: [decisionRow, noteRow] } = await query.index(binding('leader', 'A'));
  const notice = text.indexOf('参考笔记') >= 0 ? text.indexOf('参考笔记') : text.indexOf('仅供参考');
  assert.ok(notice >= 0 && text.includes(decisionRow.line) && text.includes(noteRow.line));
  assert.ok((text.indexOf(decisionRow.line) < notice && notice < text.indexOf(noteRow.line)) ||
    /(?:裁决|rulings?).{0,30}(?:除外|例外|except)/iu.test(text), 'reference notice also qualifies the ruling');
});

for (const [budget, title] of [['30 entries', 'Fixture'], ['3,000 characters', '界'.repeat(145)]]) {
  test(`5c delta: ${budget} ceiling, ordered revisions and withdrawal on existing sends`, async t => {
    const f = fixture(t);
    const revise = item('MEM-REVISE', f.project, { title: 'Obsolete fixture title' });
    const withdraw = item('MEM-WITHDRAW', f.project, { title: 'Withdrawn fixture title' });
    f.publish(revise);
    f.publish(withdraw);
    const { session } = await f.spawn('leader', 'codex', 'Start delta probe');
    await f.tick();
    assert.equal(f.inputs(session).length, 1);
    f.publish(item('MEM-ADD', f.project, { title: 'New fixture title' }));
    f.publish({ ...revise, revision: 2, title: 'Revised fixture title' }, 'update');
    f.publish({ ...withdraw, revision: 2, status: 'forgotten' }, 'withdraw');
    const overflow = Array.from({ length: 32 }, (_, i) => 'MEM-BATCH-' + String(i).padStart(2, '0'));
    for (const id of overflow) f.publish(item(id, f.project, { title }));
    f.publish(item('MEM-HIDDEN', 'other-project'));
    await f.tick();
    assert.equal(f.inputs(session).length, 1, 'changes alone never open a turn');
    const first = await f.deliver(session, 'Please continue fixture A.');
    assert.match(first, /MEM-ADD[^\n]*New fixture title[\s\S]*MEM-REVISE[^\n]*Revised fixture title[\s\S]*MEM-WITHDRAW/);
    assert.ok(first.split('\n').some(line => line.includes('MEM-WITHDRAW') &&
      /withdraw|forget|撤回|作废|遗忘/iu.test(line.replace('MEM-WITHDRAW', ''))), 'withdrawal is explicit');
    assert.doesNotMatch(first, /Obsolete fixture title|Withdrawn fixture title|MEM-HIDDEN/);
    assert.match(first, /截断|省略|剩余|truncat|remaining/iu);
    const ids = text => text.match(/MEM-(?:ADD|REVISE|WITHDRAW|BATCH-\d{2})/g) ?? [];
    assert.ok(ids(first).length <= 30);
    assert.ok([...first].length <= 3000);
    const second = await f.deliver(session, 'Please continue fixture B.');
    assert.ok(ids(second).length > 0);
    const expected = ['MEM-ADD', 'MEM-REVISE', 'MEM-WITHDRAW', ...overflow];
    const seen = [...ids(first), ...ids(second)];
    assert.deepEqual(seen, expected.slice(0, seen.length), 'next delivery resumes at the confirmed cursor');
  });
}

for (const count of [1, 5, 30]) {
  test(`7b delta renders ${count} superseded memories in one readable withdrawal line`, async t => {
    const f = fixture(t);
    const makeId = key => 'memory-event-' + createHash('sha256').update(key).digest('hex');
    const entries = Array.from({ length: count }, (_, i) => item(makeId(`superseded-${i}`), f.project, {
      title: `Release window ${String(i + 1).padStart(2, '0')}`,
    }));
    for (const entry of entries) f.publish(entry);
    const { session } = await f.spawn('leader', 'codex', 'Review the release windows.');
    await f.tick();
    assert.equal(f.inputs(session).length, 1, 'startup took the cursor before the withdrawals');

    for (const entry of entries) {
      f.publish({ ...entry, revision: 2, status: 'superseded', supersededBy: [makeId('current-window')] }, 'withdraw');
    }
    const delta = await f.deliver(session, 'Check which release windows have changed.');
    const withdrawals = delta.split('\n').filter(line => /withdraw|撤回/iu.test(line));
    assert.equal(withdrawals.length, 1, `one withdrawal line for the entire delivery: ${delta}`);
    const [line] = withdrawals;
    assert.doesNotMatch(delta, /memory-event-[a-f\d]{64}/iu, 'full event IDs never appear in the withdrawal notice');
    assert.match(line, /supersed|replac|取代|替换|替代/iu, 'the reason is readable');
    assert.ok(entries.some(({ id, title }) => line.includes(title) &&
      new RegExp(`\\b${id.slice('memory-event-'.length, 'memory-event-'.length + 8)}\\b`, 'iu').test(line)),
    'the notice identifies a real withdrawn memory by its title and short ID');
    if (count > 1) assert.match(line, new RegExp(`\\b${count}\\b`, 'u'), 'the summary includes the withdrawal count');

    const next = await f.deliver(session, 'Continue with the active release window.');
    assert.doesNotMatch(next, /withdraw|撤回/iu, 'confirmed delivery advances past every summarized withdrawal');
  });
}

test('7b delta summarizes 105 withdrawals and delivers additions and revisions in the same send', async t => {
  const f = fixture(t);
  const entries = Array.from({ length: 105 }, (_, i) => item(
    'memory-event-' + createHash('sha256').update(`retired-window-${i}`).digest('hex'),
    f.project, { title: `Retired release window ${i + 1}` },
  ));
  const original = item('MEM-RELEASE-CHECK', f.project, { title: 'Original release checklist' });
  for (const entry of [...entries, original]) f.publish(entry);
  const { session } = await f.spawn('leader', 'codex', 'Review release procedures.');
  await f.tick();
  assert.equal(f.inputs(session).length, 1, 'startup took the cursor before the mixed batch');

  const added = item('MEM-RELEASE-REPORT', f.project, { title: 'New release report procedure' });
  for (const [i, entry] of entries.entries()) {
    f.publish({ ...entry, revision: 2, status: 'superseded', supersededBy: [added.id] }, 'withdraw');
    if (i === 49) f.publish(added);
  }
  const revisedTitle = 'Revised release checklist';
  f.publish({ ...original, revision: 2, title: revisedTitle }, 'update');

  const first = await f.deliver(session, 'Check the latest release changes.');
  const next = await f.deliver(session, 'Continue the release review.');
  const withdrawals = first.split('\n').filter(line => /withdraw|撤回/iu.test(line));
  assert.deepEqual({
    withdrawalLines: withdrawals.length,
    reportsFullCount: withdrawals.some(line => /\b105\b/u.test(line)),
    deliversAddition: first.includes(added.title),
    deliversRevision: first.includes(revisedTitle),
    replaysWithdrawals: /withdraw|撤回/iu.test(next),
  }, {
    withdrawalLines: 1,
    reportsFullCount: true,
    deliversAddition: true,
    deliversRevision: true,
    replaysWithdrawals: false,
  });
});

const deltaRulings = [
  ['R29 审计员按门禁证据裁决', '阶段边界由 Auditor 核对门禁证据。'],
  ['R30 固定 OpenCode 模型', '统一使用 deepseek/deepseek-flash。'],
  ['R31 一卡一 worker', ''],
  ['R32 项目记忆由 Auditor 批准', '整理员只出提案。'],
  ['R33 合入 main 前先验证门禁', '复核 HARDEN-PS-1 的集成结果。'],
  ['R34 合入 pilot-2 时在隔离目录为最终候选版本保留可复现的证据，复核已知豁免及其适用范围，再确认发布清单和回归测试结果',
    '核验隔离环境中的最终 SHA。'],
];

for (const [label, rulings] of [['one new ruling', [deltaRulings[5]]], ['six new rulings', deltaRulings]]) {
  test('8a delta renders readable add lines for ' + label, async t => {
    const f = fixture(t);
    const { session } = await f.spawn('leader', 'codex', 'Review the current release procedures.');
    await f.tick();
    const remainder = '后续证据只在正文中提供。'.repeat(23);
    const additions = rulings.map(([title, hook]) => {
      const hash = createHash('sha256').update(title).digest('hex');
      const body = hook ? title + '\nHow to apply: ' + hook + ' ' + remainder : title;
      f.publish(item('memory-event-' + hash, f.project, { kind: 'ruling', title, body }));
      return { id: hash.slice(0, 8), title, hook };
    });

    const delta = await f.deliver(session, 'Review newly published rulings.');
    const lines = delta.split('\n').filter(line => line.startsWith('[add] '));
    assert.equal(lines.length, additions.length, delta);
    const rendered = lines.map((line, i) => {
      const row = /^\[add\] - \[([^\]]+)\]\(([a-f\d]{8})\)(?: — (\S.*))?$/u.exec(line);
      const [, title = '', id, hook = ''] = row ?? [];
      const original = additions[i].title;
      const titleMatches = [...original].length <= 60 ? title === original :
        title.startsWith('R34 合入 pilot-2 时在隔离目录') && original.startsWith(title.replace(/…$/u, ''));
      return { id, hook, titleFits: [...title].length <= 60,
        titleMatches,
        lineFits: [...line].length <= 150,
        clean: !/memory-event-[a-f\d]{64}|See the entry for details\.|后续证据只在正文中提供/iu.test(line) };
    });
    assert.deepEqual(rendered, additions.map(({ id, hook }) => ({
      id, hook, titleFits: true, titleMatches: true, lineFits: true, clean: true,
    })), delta);
  });
}

test('7b delta keeps forgotten and unreadable titles out of individual and grouped withdrawals', async t => {
  const f = fixture(t);
  const makeEntry = (key, title, fields = {}) => item(
    'memory-event-' + createHash('sha256').update(key).digest('hex'), f.project, { title, ...fields },
  );
  const privateFields = { layer: 'private', owner: 'another-principal' };
  const forgotten = makeEntry('forgotten', 'FORGOTTEN-SINGLE-TITLE');
  const unreadable = makeEntry('unreadable', 'UNREADABLE-SINGLE-TITLE', privateFields);
  const groupedForgotten = makeEntry('grouped-forgotten', 'FORGOTTEN-GROUPED-TITLE');
  const groupedUnreadable = makeEntry('grouped-unreadable', 'UNREADABLE-GROUPED-TITLE', privateFields);
  const visible = makeEntry('visible-retired', 'Retired staging checklist');
  const replacement = makeEntry('visible-replacement', 'Current staging checklist');
  for (const entry of [forgotten, unreadable, groupedForgotten, groupedUnreadable, visible, replacement]) f.publish(entry);
  const { session } = await f.spawn('leader', 'codex', 'Review the staging procedures.');
  await f.tick();

  const withdraw = (entry, status) => f.publish({
    ...entry, revision: 2, status, ...(status === 'superseded' && { supersededBy: [replacement.id] }),
  }, 'withdraw');
  withdraw(forgotten, 'forgotten');
  const single = await f.deliver(session, 'Check the latest staging change.');
  withdraw(unreadable, 'superseded');
  const privateOnly = await f.deliver(session, 'Continue the staging review.');
  withdraw(groupedForgotten, 'forgotten');
  withdraw(groupedUnreadable, 'superseded');
  withdraw(visible, 'superseded');
  const grouped = await f.deliver(session, 'Check the remaining staging changes.');

  for (const delta of [single, privateOnly, grouped]) {
    assert.doesNotMatch(delta, /(?:FORGOTTEN|UNREADABLE)-(?:SINGLE|GROUPED)-TITLE/u);
  }
  const withdrawalLines = delta => delta.split('\n').filter(line => /withdraw|撤回/iu.test(line));
  assert.equal(withdrawalLines(single).length, 1, 'the individual forgotten withdrawal is delivered');
  assert.equal(withdrawalLines(grouped).length, 1, 'the grouped notice covers the visible withdrawals');
});

test('5c Claude launch config omits the settings flag', async () => {
  const launch = await buildTuiLaunch({ provider: 'claude', binding: binding('leader', 'A'), indexText });
  assert.equal(launch.argv.includes('--settings'), false, 'Claude under CCP must not inject hooks in --settings');
});

for (const cli of ['claude', 'codex', 'opencode', 'agy']) {
  test(`5c ${cli}: a completed compaction restores the current index once on the next send`, async t => {
    const f = fixture(t);
    const before = item('MEM-BEFORE-COMPACT', f.project);
    f.publish(before);
    const { session } = await f.spawn('leader', cli, 'Start compaction probe');
    await f.tick();
    assert.doesNotMatch(await f.deliver(session, 'Before compaction.'), /MEM-BEFORE-COMPACT/);
    // Change the snapshot without publishing a delta. Only a refreshed index can carry this marker.
    f.publish({ ...before, title: 'Current snapshot marker' }, null);
    const emit = f.native.get(session.addr);
    emit('compaction_started', {});
    await f.tick();
    assert.equal(f.inputs(session).length, 2);
    emit('compaction_ended', { outcome: { kind: 'completed' } });
    await f.tick();
    assert.equal(f.inputs(session).length, 2, 'compaction never opens a turn');
    assert.match(await f.deliver(session, 'After compaction.'), /Current snapshot marker/);
    assert.doesNotMatch(await f.deliver(session, 'One more ordinary delivery.'), /Current snapshot marker/);
  });
}

test('5c R22: worker spawn attaches deterministic path, topic and keyword matches', async t => {
  const f = fixture(t);
  const matches = [
    item('MEM-CARD-PATH', f.project, { paths: ['src/relay/**'] }),
    item('MEM-CARD-TOPIC', f.project, { topics: ['dispatch'] }),
    item('MEM-CARD-KEYWORD', f.project, { keywords: ['takeover'] }),
  ];
  const excluded = [
    item('MEM-CARD-OTHER', f.project, { paths: ['src/relays/**'] }),
    item('MEM-CARD-PRIVATE', f.project, { layer: 'private', keywords: ['takeover'], owner: 'leader' }),
    item('MEM-CARD-USER', null, { layer: 'user', kind: 'ruling', keywords: ['takeover'] }),
    item('MEM-CARD-STALE', f.project, { status: 'stale', keywords: ['takeover'] }),
    item('MEM-CARD-FOREIGN', 'B', { keywords: ['takeover'] }),
  ];
  for (const entry of [...matches, ...excluded]) f.publish(entry);
  const { session: leader } = await f.spawn('leader', 'codex', 'Dispatch fixture cards');
  const card = 'Writable paths: src/relay/inbox.mjs\nTopic: dispatch\nKeywords: takeover';
  async function attachments(task) {
    const { session, deliveryId: first } = await f.spawn('worker', 'codex', card, leader.addr, task);
    await f.tick();
    const inputs = f.inputs(session);
    assert.equal(inputs.length, 1);
    assert.equal(deliveryId(inputs[0]), first);
    assert.ok(inputs[0].includes(card));
    assertNoMemoryWritingRules(inputs[0]);
    return inputs[0].match(/MEM-CARD-[A-Z]+/g) ?? [];
  }
  const first = await attachments('CARD-A');
  assert.deepEqual([...new Set(first)].sort(), matches.map(entry => entry.id).sort());
  for (const entry of [...excluded, ...matches].reverse()) f.publish(entry);
  assert.deepEqual(await attachments('CARD-B'), first, 'storage order does not change attachment order');
});

for (const [role, wide] of [['leader', false], ['auditor', true]]) {
  test(`6e.4 ${role} startup renders readable, ruling-first short-ID rows within both budgets`, async t => {
    const f = nativeFixture(t);
    const hashId = label => 'memory-event-' + createHash('sha256').update(label).digest('hex');
    const count = 220;
    for (let i = 0; i < count; i++) {
      f.publish(item(hashId('fixture-' + i), f.project, {
        title: 'Release checklist ' + i, importance: 10,
        body: wide ? '验'.repeat(122) + '。' : 'Verify the manifest before publishing.',
      }));
    }
    f.publish(item(hashId('ruling'), null, {
      layer: 'user', kind: 'ruling', importance: 0, title: 'Require approval', body: 'Wait for manifest sign-off.',
    }));
    f.publish(item(hashId('blank'), f.project, { title: '   ', importance: 99 }));
    await f.spawn(role, 'claude', 'Startup format probe');
    const [{ system }] = nativeLaunches(f, 'claude');
    const lines = system.trimEnd().split('\n');
    const start = lines.findIndex(line => /^- (?:\[|memory-event-)/u.test(line));
    assert.ok(start >= 0, 'startup contains a memory index');
    const index = lines.slice(start);
    const entries = index.filter(line => line.startsWith('- '));
    assert.ok(entries.length > 1 && entries.length < count + 2, 'loads and caps the seeded entries');
    assert.ok(index.length <= 200);
    assert.ok(Buffer.byteLength(index.join('\n'), 'utf8') <= 25_000);
    const links = [];
    for (const line of entries) {
      const row = /^- \[([^\]\n]+)\]\(([a-z0-9]{8})\) — (\S.*)$/iu.exec(line);
      assert.ok(row?.[1].trim(), `expected title, eight-character ID and hook: ${line}`);
      assert.ok([...line].length <= 150);
      assert.doesNotMatch(line, /[a-f0-9]{64}/iu);
      links.push(row[2]);
    }
    assert.equal(new Set(links).size, links.length, 'short IDs still distinguish entries');
    assert.match(entries[0], /^- \[Require approval\].* — Wait for manifest sign-off\./u);
    assert.ok(entries.slice(1).some(line => /Release checklist \d+.* — (?:Verify the manifest|验)/u.test(line)));
  });
}

for (const [name, title, body, check] of [
  ['caps the title at 60 characters', '发布前核对签名清单记录'.repeat(9), 'Record the manifest digest.', label => {
    assert.ok(Array.from(label).length <= 60, `title has ${Array.from(label).length} characters`);
  }],
  ['uses supplemental text when the body opens by repeating the title', 'Verify release signatures',
    'Verify release signatures. Compare the manifest digest with the published checksum.', (label, hook) => {
      assert.equal(label, 'Verify release signatures');
      assert.ok(!hook.toLowerCase().includes(label.toLowerCase()), 'the hook does not repeat the title');
      assert.match(hook, /manifest digest|published checksum/iu, 'the hook carries a distinct detail from the body');
    }],
]) {
  test(`7c startup index ${name}`, async t => {
    const f = nativeFixture(t);
    const id = 'memory-event-' + createHash('sha256').update(name).digest('hex');
    f.publish(item(id, f.project, { kind: 'ruling', title, body }));
    await f.spawn('leader', 'claude', 'Review the release index.');
    const [{ system }] = nativeLaunches(f, 'claude');
    const row = /^- \[([^\]\n]+)\]\([a-f0-9]{8}\) — (\S[^\n]*)$/imu.exec(system);
    assert.ok(row, 'startup renders the entry as a title, short ID and hook');
    check(row[1], row[2]);
  });
}

test('5c R22: a worker can show an attachment and cannot search or directly maintain entries', async () => {
  const attached = item('MEM-ATTACHED', 'A', { keywords: ['takeover'] });
  const detached = item('MEM-DETACHED', 'A', { keywords: ['takeover'] });
  const worker = binding('worker', 'A', { cardId: 'CARD-A', attachments: [attached.id] });
  const access = createAccess({ now, entries: [attached, detached] });
  assert.deepEqual(rows(await access.search(worker, { query: 'takeover' })), []);
  assert.equal((await access.show(worker, attached.id)).item.id, attached.id);
  assert.deepEqual(await access.show(worker, detached.id), await access.show(worker, 'unknown'));
  assert.equal(access.canWrite(worker, attached), false);
  assert.equal(access.canRevise(worker, attached), false);
});

const codexKeys = ['features.memories', 'memories.generate_memories', 'memories.use_memories'];
test('5d MEM-ISO-1: Codex launch arguments carry all three overrides', () => {
  assertCodexOverrides(codexMemoryArgs());
});

for (const [mode, build] of [['TUI', buildTuiLaunch], ['OAR', buildOarLaunch],
  ['resume', buildResumeLaunch], ['switch', buildSwitchLaunch]]) {
  for (const provider of ['claude', 'codex', 'opencode', 'agy']) {
    test(`5d MEM-ISO-1 ${mode}/${provider}: launch-only isolation preserves user and repo files`, async t => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), 'loom-memory-iso-'));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const cwd = join(root, 'repo');
      const home = join(root, 'home');
      mkdirSync(cwd);
      mkdirSync(join(home, '.claude'), { recursive: true });
      mkdirSync(join(home, '.codex'));
      const originals = new Map([
        [join(cwd, 'AGENTS.md'), 'Normal project instructions\n'],
        [join(cwd, 'CLAUDE.md'), 'Normal Claude instructions\n'],
        [join(home, '.claude/settings.json'), '{"autoMemoryEnabled":true}\n'],
        [join(home, '.codex/config.toml'), '[features]\nmemories=true\n[memories]\ngenerate_memories=true\nuse_memories=true\n'],
      ]);
      for (const [file, contents] of originals) writeFileSync(file, contents);
      const options = {
        provider, cwd, home, binding: binding('auditor', 'A'),
        previousProvider: provider === 'codex' ? 'claude' : 'codex',
        env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '0' },
        argv: provider === 'codex' ? codexKeys.flatMap(key => ['-c', key + '=true']) : [],
        threadConfig: provider === 'codex' ? Object.fromEntries(codexKeys.map(key => [key, true])) : {},
      };
      const originalOptions = structuredClone(options);
      const launch = await build(options, { readFile: path => readFileSync(path, 'utf8'), readDir: () => [] });
      assert.deepEqual(options, originalOptions);
      for (const [file, contents] of originals) assert.equal(readFileSync(file, 'utf8'), contents);
      const instruction = { claude: 'CLAUDE.md', codex: 'AGENTS.md', opencode: 'AGENTS.md' }[provider];
      if (instruction) assert.ok(launch.instructionFiles.includes(join(cwd, instruction)));
      if (provider === 'claude') {
        assert.equal(launch.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
        assert.equal(launch.env.CLAUDE_CODE_ENTRYPOINT, 'loom');
      } else if (provider === 'codex') {
        for (const key of codexKeys) {
          assert.equal(launch.argv.filter(arg => arg.startsWith(key + '=')).at(-1), key + '=false');
          if (mode !== 'TUI') assert.equal(launch.threadConfig[key], false);
        }
      } else if (provider === 'opencode') {
        assert.equal(launch.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS, '1');
        assert.equal(launch.coverage, 'not needed');
      } else {
        assert.equal(launch.coverage, 'not covered');
      }
    });
  }
}
