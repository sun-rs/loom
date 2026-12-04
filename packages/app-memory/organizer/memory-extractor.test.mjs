import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { fixture, fixtureMarker, model, turnUsage, simulatedStage, activeItems, searchMemory, writeMemory }
  from '../fixtures/extractor.mjs';
import { deliveryId } from '../lib/delivery.mjs';
import { estimateTokens } from '../lib/token-budget.mjs';
import { substantiveIndexRow } from '../memory/index-row.mjs';
import { memoryStartupPrompt, observationRules, renderMemoryPrompt } from '../memory/prompts.mjs';
import { extractorStatePath, readExtractorState } from './memory-extractor-state.mjs';

function treeFiles(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true, throwIfNoEntry: false })?.flatMap(entry => {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) return [{ path, bytes: Buffer.alloc(0) }, ...treeFiles(root, path)];
    if (entry.isSymbolicLink()) return [{ path, bytes: readlinkSync(join(root, path), { encoding: 'buffer' }) }];
    return entry.isFile() ? [{ path, bytes: readFileSync(join(root, path)) }] : [];
  }) ?? [];
}


function assertNoFixtureKey(label, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(inspect(value, {
    depth: null, maxStringLength: null, maxArrayLength: null, getters: true,
  }));
  assert.ok(!bytes.includes(fixtureMarker), `synthetic extractor credential found in ${label}`);
}


async function assertStop(f, limit) {
  for (const [command, result] of [['status', await f.status()], ['cost', f.cost()]]) {
    assert.equal(result.memoryExtractor?.stopReason, limit, `loom ${command} must report the hard limit`);
  }
}

test('5e maxInputBytes: rejects a multibyte turn and accepts a small turn on the same day', async t => {
  const f = fixture(t, { config: { limits: { maxInputBytes: 2048 } } });
  const leader = await f.spawn('leader', 'oversized-delivery ' + '界'.repeat(900));
  await f.finish(leader, 'oversized-reply');
  assert.equal(f.addresses.length, 0, 'an oversized turn must not reach HTTP');
  await assertStop(f, 'maxInputBytes');
  await f.send(leader, 'small-delivery');
  await f.finish(leader, 'small-reply');
  assert.equal(f.addresses.length, 1);
  assert.equal(f.requests.length, 1);
  assert.match(f.requests[0].raw, /small-reply/);
  assert.doesNotMatch(f.requests[0].raw, /oversized-delivery|oversized-reply/);
});

for (const [label, reply] of [
  ['NOREPLY', 'NOREPLY'],
  ['NOREPLY followed by 已收到', 'NOREPLY\n\n已收到。'],
  ['NOREPLY followed by 继续等待', 'NOREPLY\n\n继续等待门禁结果。'],
  ['HANDOVER-ACK', 'HANDOVER-ACK 515d0bf2-78b5-4d3f-8248-20231c82ee33'],
  ['收到', '收到'],
  ['确认', '确认'],
  ['OK', 'OK'],
  ['ACK', 'ACK'],
]) {
  test('8b per-turn extractor skips ' + label + ' without spending quota', async t => {
    const f = fixture(t);
    const leader = await f.spawn('leader', 'Acknowledge receipt of this status update.');
    await f.finish(leader, reply);
    const { calls, tokens, today } = f.cost().memoryExtractor;
    assert.deepEqual({ requests: f.requests.length, attempts: f.addresses.length, calls, tokens, today }, {
      requests: 0, attempts: 0, calls: 0, tokens: 0, today: { calls: 0, chargedTokens: 0 },
    });
  });
}

test('8b per-turn extractor still processes substantive Leader and Auditor replies', async t => {
  const f = fixture(t);
  const leader = await f.spawn('leader', 'Review the architecture and retry behavior.');
  const auditor = await f.spawn('auditor', 'Review the release gate.');
  const replies = [
    'Keep publication and cursor updates in one transaction so a retry can safely resume.',
    'The retry duplicated deliveries after a crash; reserve the delivery ID before publishing.',
    'APPROVE release gate. Retain signed manifests as evidence and withhold release if a signature is missing.',
  ];
  await f.finish(leader, replies[0]);
  await f.send(leader, 'Record the retry failure and its mitigation.');
  await f.finish(leader, replies[1]);
  await f.finish(auditor, replies[2]);
  assert.deepEqual(f.requests.map(request => extractorRequestInput(request).reply), replies);
  const { calls, tokens } = f.cost().memoryExtractor;
  assert.deepEqual({ calls, tokens }, { calls: 3, tokens: 60 });
});

for (const reply of [
  '收到。根因是崩溃后重试重复发布了投递。',
  '确认：重试要先占投递 ID，再发布消息。',
  'OK, the root cause is that publication and cursor updates are in separate transactions.',
]) {
  test('8b per-turn extractor processes substantive reply: ' + reply, async t => {
    const f = fixture(t);
    const leader = await f.spawn('leader', 'Review the retry failure.');
    await f.finish(leader, reply);
    assert.deepEqual(f.requests.map(request => extractorRequestInput(request).reply), [reply]);
  });
}

test('8b per-turn extractor honors a policy call cap above the old default of 40', async t => {
  const dailyCalls = 42;
  const f = fixture(t, { config: { limits: { dailyCalls, dailyTokens: 600_000 } } });
  const leader = await f.spawn('leader', 'Review the first release procedure.');
  for (let i = 1; i <= dailyCalls; i++) {
    if (i > 1) await f.send(leader, 'Review the next release procedure, number ' + i + '.');
    await f.finish(leader, 'Record release procedure ' + i + ' only after verifying the signed manifest.');
    assert.equal(f.requests.length, i, 'policy must allow request ' + i);
  }
  await assertStop(f, 'dailyCalls');
  await f.send(leader, 'Review the next procedure after the daily cap.');
  await f.finish(leader, 'Require a signed rollback plan before deploying the release.');
  assert.equal(f.addresses.length, dailyCalls);
  assert.equal(f.cost().memoryExtractor.today.calls, dailyCalls);
  await assertStop(f, 'dailyCalls');
});

test('8b per-turn extractor spends up to the policy token cap and reports dailyTokens', async t => {
  const dailyTokens = 600_000;
  const previouslyCharged = 596_000;
  const f = fixture(t, { config: { limits: { dailyCalls: 300, dailyTokens } },
    usage: { input: 2976, output: 1024 } });
  await f.tick();
  const state = readExtractorState(f.project);
  state.days['2026-11-26'] = { calls: 250, tokens: previouslyCharged, stageCalls: 0, stageTokens: 0,
    charged: previouslyCharged, stopReason: null };
  writeFileSync(extractorStatePath(f.project), JSON.stringify(state));
  await f.restart();

  const leader = await f.spawn('leader', 'Review the next release procedure.');
  await f.finish(leader, 'Require the release manifest to be signed before deployment.');
  assert.equal(f.requests.length, 1, 'policy allows spending above the old 100,000-token cap');
  assert.deepEqual(f.cost().memoryExtractor.today, { calls: 251, chargedTokens: dailyTokens });
  await assertStop(f, 'dailyTokens');
  await f.send(leader, 'Review another release procedure.');
  await f.finish(leader, 'Publish the rollback plan with the release announcement.');
  assert.equal(f.addresses.length, 1);
  assert.deepEqual(f.cost().memoryExtractor.today, { calls: 251, chargedTokens: dailyTokens });
  await assertStop(f, 'dailyTokens');
});

for (const [limit, value, usage] of [['dailyCalls', 1, turnUsage], ['dailyTokens', 4096, { input: 4089, output: 7 }]]) {
  test(`5e ${limit}: counters survive restart and block requests until the next day`, async t => {
    const f = fixture(t, { config: { limits: { [limit]: value } }, usage });
    const leader = await f.spawn('leader', 'first-delivery');
    await f.finish(leader, 'first-reply');
    assert.equal(f.requests.length, 1, 'the first turn consumed the budget');
    for (const phase of ['before', 'after']) {
      if (phase === 'after') await f.restart();
      const { calls, tokens } = f.cost().memoryExtractor ?? {};
      assert.deepEqual({ calls, tokens }, { calls: 1, tokens: usage.input + usage.output }, `${phase} restart`);
    }
    await f.send(leader, 'over-budget-delivery');
    await f.finish(leader, 'over-budget-reply');
    assert.equal(f.addresses.length, 1, 'neither restart nor an over-budget turn attempts HTTP');
    await assertStop(f, limit);
    f.advance();
    await f.send(leader, 'next-day-delivery');
    await f.finish(leader, 'next-day-reply');
    assert.equal(f.addresses.length, 2, 'a fresh eligible turn may run again');
    assert.equal(f.requests.length, 2);
    assert.match(f.requests.at(-1).raw, /next-day-reply/);
    assert.doesNotMatch(f.requests.at(-1).raw, /over-budget-reply|first-reply/);
  });
}

test('5e failed HTTP turn is never replayed on idle ticks, restart or a new day', async t => {
  const f = fixture(t, { statusFor: attempt => attempt === 1 ? 503 : 200 });
  const leader = await f.spawn('leader', 'failed-delivery');
  await f.finish(leader, 'failed-turn-reply');
  await f.tick();
  const beforeRestart = f.addresses.length;
  await f.restart();
  const afterRestart = f.addresses.length;
  await f.send(leader, 'same-day-delivery');
  await f.finish(leader, 'same-day-reply');
  assert.equal(beforeRestart, 1, 'only one attempt for a failed turn');
  assert.equal(afterRestart, 1, 'no replay while reopening the same session');
  assert.equal(f.addresses.length, 2);
  f.advance();
  await f.send(leader, 'successful-delivery');
  await f.finish(leader, 'successful-turn-reply');
  assert.equal(f.addresses.length, 3);
  assert.equal(f.requests.length, 3);
  assert.match(f.requests[1].raw, /same-day-reply/);
  assert.match(f.requests[2].raw, /successful-turn-reply/);
  for (const { raw } of f.requests.slice(1)) assert.doesNotMatch(raw, /failed-delivery|failed-turn-reply/);
});

const projectLibrary = project => treeFiles(join(project, 'legacy'))
  .filter(({ path }) => path === 'INDEX.md' || path.startsWith('items/'));

test('5e nonempty turn proposals require scoped review before changing memory', async t => {
  let candidates = [];
  const f = fixture(t, { proposals: () => candidates });
  const leader = await f.spawn('leader', 'Use signed fixtures and standard labels. I prefer blue fixtures and compact reports. ' +
    'Merge merge-source into merge-target, invalidate obsolete-entry, and correct corrected-entry.');
  const auditor = await f.spawn('auditor', 'Review project memory.');
  const superAddr = await f.spawn('super', 'Review user memory.');
  const worker = await f.spawn('worker', 'Prepare fixture evidence.', leader);
  const source = { kind: 'delivery', id: deliveryId(f.prompts.find(prompt => prompt.addr === leader).input) };
  assert.ok(source.id, 'turn proposals cite the actual startup delivery');
  for (const id of ['merge-source', 'merge-target', 'obsolete-entry', 'corrected-entry']) {
    writeMemory(f.project, { id, scope: 'project', owner: 'leader', source: 'fixture.txt',
      verified: '2026-11-26', title: id, body: `Original ${id} content.` });
  }
  const proposal = (id, action, fields) => ({ id, action, scope: 'project', source, ...fields });
  candidates = [
    proposal('project-add', 'add', { title: 'signed-fixtures', body: 'Use signed fixtures.' }),
    proposal('project-merge', 'merge', { targets: ['merge-source'], target: 'merge-target', body: 'Consolidated fixture instructions.' }),
    proposal('project-invalidate', 'invalidate', { targets: ['obsolete-entry'] }),
    proposal('project-correct', 'correct', { target: 'corrected-entry', body: 'Corrected fixture instructions.' }),
    proposal('project-reject', 'add', { title: 'standard-labels', body: 'Use standard labels.' }),
    proposal('user-blue', 'add', { scope: 'user', title: 'color-preference', body: 'The user prefers blue fixtures.' }),
    proposal('user-compact', 'add', { scope: 'user', title: 'report-preference', body: 'The user prefers compact reports.' }),
  ];
  // Proposed daemon review and read commands. The caller comes from the bound session.
  const review = (caller, id, decision = 'approve') => f.daemon.handle('memory-review', { id, decision }, caller);
  const userIndex = () => f.daemon.handle('memory-index', { scope: 'user' }, superAddr);
  const show = id => f.daemon.handle('memory-show', { id }, superAddr);
  async function userLibrary() {
    const index = await userIndex();
    return { index, entries: await Promise.all(index.rows.map(({ id }) => show(id))) };
  }
  const before = projectLibrary(f.project);
  const [userBefore] = await Promise.allSettled([userLibrary()]);
  await f.finish(leader, 'Consolidated fixture instructions. Corrected fixture instructions.');
  assert.equal(f.requests.length, 1, 'fake service returned the nonempty proposal batch');
  assert.deepEqual(projectLibrary(f.project), before, 'extraction leaves the entire project library unchanged');
  if (userBefore.status === 'rejected') throw userBefore.reason;
  assert.deepEqual(await userLibrary(), userBefore.value, 'extraction leaves the entire user library unchanged');
  assert.doesNotMatch(JSON.stringify(userBefore.value), /color-preference|report-preference/);

  const packet = await f.daemon.handle('gate-pack', { gate: 'PROPOSAL-REVIEW' }, leader);
  await f.tick();
  const packetText = [packet.path, packet.fullPath].filter(Boolean).map(path => readFileSync(path, 'utf8')).join('\n');
  const { messages } = JSON.parse(f.read('.project/inbox/state.json'));
  assert.equal(messages.find(msg => msg.id === packet.deliveryId)?.target.addr, auditor);
  const userReview = JSON.stringify(messages.filter(msg => msg.target.addr === superAddr));
  for (const { id, scope } of candidates) {
    assert.ok((scope === 'project' ? packetText : userReview).includes(id), `${id} reaches its authorized reviewer`);
    assert.ok(!(scope === 'project' ? userReview : packetText).includes(id), `${id} stays out of the other review channel`);
  }
  assert.ok(packetText.includes(source.id) && userReview.includes(source.id), 'both review channels preserve provenance');
  for (const [caller, id] of [[worker, 'project-add'], [leader, 'project-merge'],
    [superAddr, 'project-invalidate'], [auditor, 'user-blue']]) {
    await assert.rejects(review(caller, id), { code: 'forbidden' });
  }
  assert.deepEqual(projectLibrary(f.project), before, 'routing and denied approvals leave every project file unchanged');
  assert.deepEqual(await userLibrary(), userBefore.value, 'routing and denied approvals leave the user library unchanged');

  for (const id of ['project-add', 'project-merge', 'project-invalidate', 'project-correct']) await review(auditor, id);
  await review(auditor, 'project-reject', 'reject');
  await review(superAddr, 'user-blue');
  await review(superAddr, 'user-compact', 'reject');
  await f.tick();
  const active = title => searchMemory(f.project, title).find(item => item.title === title);
  const body = title => f.read(active(title).path);
  assert.match(body('signed-fixtures'), /Use signed fixtures/);
  assert.equal(active('standard-labels'), undefined);
  assert.equal(active('merge-source'), undefined);
  assert.match(body('merge-target'), /Consolidated fixture instructions/);
  assert.equal(active('obsolete-entry'), undefined);
  assert.match(body('corrected-entry'), /Corrected fixture instructions/);
  assert.doesNotMatch(body('corrected-entry'), /Original corrected-entry content/);
  const approved = (await userIndex()).rows.find(row => row.line.includes('color-preference'));
  assert.ok(approved, 'the approved user preference is visible');
  assert.equal((await show(approved.id)).item?.body.trim(), 'The user prefers blue fixtures.');
  assert.doesNotMatch(JSON.stringify(await userIndex()), /report-preference|compact reports/);
});

test('5e stage extractor receives L1 only at gate and phase and routes valid staged proposals', async t => {
  const calls = [];
  const f = fixture(t, { runStage: async input => { calls.push(input); return candidates; } });
  const leader = await f.spawn('leader', 'stage-leader');
  const auditor = await f.spawn('auditor', 'stage-auditor');
  const superAddr = await f.spawn('super', 'stage-super');
  await f.finish(leader, 'Ready for stage input.');
  const receipt = await f.send(leader, 'The user prefers blue fixtures.');
  assert.match(f.prompts.at(-1).input, /The user prefers blue fixtures/);
  await f.finish(leader, 'Preference recorded for review.');
  const worker = await f.spawn('worker', 'stage-worker', leader, { task: 'STAGE-HISTORY' });
  await f.finish(worker, 'DONE FIXTURE stage-history', { tools: true });
  const source = { kind: 'delivery', id: receipt.id };
  const items = Array.from({ length: 10 }, (_, index) => 'item-' + index);
  for (const id of items) writeMemory(f.project, { id, scope: 'project', owner: 'leader',
    source: 'fixture.txt', verified: '2026-11-26', title: id, body: 'Existing project memory.' });
  const before = projectLibrary(f.project);
  const projectProposal = (id, fields) => ({ id, scope: 'project', source, ...fields });
  const candidates = [
    projectProposal('valid-merge', { action: 'merge', targets: items.slice(0, 1), target: items[1], body: 'Combined project memory.' }),
    projectProposal('valid-invalidate', { action: 'invalidate', targets: items.slice(2, 3) }),
    { id: 'valid-user', action: 'correct', scope: 'user', source, body: 'The user prefers blue fixtures.' },
    projectProposal('invalid-deletion', { action: 'invalidate', targets: items.slice(3, 6) }),
    projectProposal('invalid-length', { action: 'correct', target: items[6], body: '行\n'.repeat(201) }),
    projectProposal('invalid-source', { action: 'correct', target: items[7], source: { kind: 'delivery', id: 'missing' }, body: 'Update.' }),
    { id: 'invalid-fact', action: 'correct', scope: 'user', source, body: 'The user is allergic to blue dye.' },
  ];
  assert.equal(calls.length, 0, 'ordinary turns do not invoke stage cleanup');
  await f.daemon.handle('notifications', { gateComplete: 'G1' }, leader);
  await f.tick();
  assert.equal(calls.length, 1, 'gate completion invokes the injected headless stage runner');
  assert.ok(calls[0].workerSummaries.some(({ addr, summary }) => addr === worker && summary.includes('STAGE-HISTORY')));
  assert.match(JSON.stringify(calls[0]), /Existing project memory/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /tool-(?:output|argument)-sentinel|file-content-sentinel/);
  const packet = await f.daemon.handle('gate-pack', { gate: 'G2' }, leader);
  await f.tick();
  const inbox = JSON.parse(f.read('.project/inbox/state.json')).messages;
  assert.equal(inbox.find(msg => msg.id === packet.deliveryId)?.target.addr, auditor);
  const packetText = readFileSync(packet.path, 'utf8');
  const userReview = JSON.stringify(inbox.filter(msg => msg.target.addr === superAddr));
  assert.match(packetText, /valid-merge/);
  assert.match(packetText, /valid-invalidate/);
  assert.ok(packetText.includes(source.id), 'Auditor can trace proposal provenance');
  assert.match(userReview, /valid-user/);
  assert.ok(userReview.includes(source.id), 'Super can trace proposal provenance');
  assert.doesNotMatch(packetText, /valid-user|invalid-(?:deletion|length|source|fact)/);
  assert.doesNotMatch(userReview, /valid-merge|valid-invalidate|invalid-(?:deletion|length|source|fact)/);
  assert.deepEqual(projectLibrary(f.project), before, 'stage proposals leave the entire project library unchanged');
  await f.finish(auditor, 'phase-history', { tools: true });
  await f.daemon.handle('notifications', { complete: 'Phase complete', phase: 'P1' }, leader);
  await f.tick();
  assert.equal(calls.length, 2, 'phase completion also invokes stage cleanup');
  assert.match(JSON.stringify(calls[1]), /phase-history/);
  assert.ok(calls[1].workerSummaries.every(({ addr }) => addr !== worker), 'stage history advances after a boundary');
  assert.doesNotMatch(JSON.stringify(calls[1]), /tool-(?:output|argument)-sentinel|file-content-sentinel/);
});


function seedLegacyStageMemory(project) {
  writeMemory(project, { id: 'stage-existing', scope: 'project', owner: 'leader', source: 'fixture.txt',
    verified: '2026-11-26', title: 'Existing fixture memory', body: 'Keep fixture records.' });
}

async function completeStageGate(f, leader, gate) {
  const { notifications } = await f.daemon.handle('notifications', { gateComplete: gate, history: true }, leader);
  await f.tick();
  return notifications.find(event => event.gate === gate && event.type === 'gate-completed').id;
}

test('R23 stage callback and serialized request history exclude worker file contents', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the R23 stage.');
  await f.finish(leader, 'Retain this senior stage context.');
  const worker = await f.spawn('worker', 'Check the fixture. '.repeat(10) + 'WORKER_FILE_BODY_SENTINEL_R23_RECEIVED', leader);
  // hist L1 clips the reply preview, so put the file body past that preview.
  await f.finish(worker, 'DONE FIXTURE ' + 'Fixture steps completed. '.repeat(6) + 'WORKER_FILE_BODY_SENTINEL_R23_REPLY');
  assert.equal(f.requests.length, 1, 'only the Leader turn was sent before the gate');
  await completeStageGate(f, leader, 'R23-HISTORY');
  assert.equal(f.requests.length, 2, 'the stage request reached the fixture provider');
  const outbound = { child: JSON.stringify(runner.exchange().input), upstream: f.requests.at(-1).raw };
  const leaked = {};
  for (const [channel, payload] of Object.entries(outbound)) {
    assert.match(payload, /Retain this senior stage context/);
    leaked[channel] = payload.match(/WORKER_FILE_BODY_SENTINEL_R23_(?:RECEIVED|REPLY)/g) ?? [];
  }
  assert.deepEqual(leaked, { child: [], upstream: [] });
});

test('stage with an empty library preserves a targetless user correction after a failed attempt', async t => {
  const calls = [];
  const f = fixture(t, { runStage: async input => { calls.push(input); return candidates; } });
  let candidates = { failure: 'stage-provider' };
  const leader = await f.spawn('leader', 'Prepare to record a correction.');
  await f.finish(leader, 'Ready.');
  const body = 'I prefer compact fixture reports.';
  const delivery = await f.send(leader, body);
  await f.finish(leader, 'Acknowledged the correction.');
  const first = await completeStageGate(f, leader, 'EMPTY-RETRY');
  const afterEmpty = readExtractorState(f.project);
  const attemptedBeforeProposal = calls.length > 0;
  f.advance(1000);
  const source = { kind: 'delivery', id: delivery.id };
  candidates = [{ id: 'empty-user-correction', action: 'correct', scope: 'user', source, body }];
  await completeStageGate(f, leader, 'EMPTY-PROPOSAL');
  const proposal = readExtractorState(f.project).proposals['empty-user-correction'];
  assert.deepEqual({ attemptedBeforeProposal, boundaryProcessed: Object.hasOwn(afterEmpty.boundaries, first),
    stagedTurns: Object.keys(afterEmpty.stageTurns ?? {}).length, status: proposal?.status, body: proposal?.body,
    source: proposal?.source, target: proposal?.target }, {
    attemptedBeforeProposal: true, boundaryProcessed: false, stagedTurns: 0,
    status: 'pending', body, source, target: undefined,
  });
});

test('stage runs with only v1 shared project memory', async t => {
  const calls = [];
  const f = fixture(t, { runStage: async input => { calls.push(input); return []; } });
  const leader = await f.spawn('leader', 'Prepare with shared memory.');
  const auditor = await f.spawn('auditor', 'Write the shared fixture rule.');
  const { item } = await f.daemon.handle('mem', { action: 'write', requestId: 'stage-shared-only', expectedRevision: null,
    entry: { layer: 'shared', kind: 'ruling', title: 'Shared fixture rule', body: 'Verify the fixture manifest.',
      checkedAt: '2026-11-26T12:00:00.000Z', source: { path: 'fixture.txt' } } }, auditor);
  await f.finish(leader, 'Shared memory is ready for stage.');
  await completeStageGate(f, leader, 'SHARED-ONLY');
  assert.deepEqual(calls.map(({ existing: { project, reference } }) => ({ project, reference })), [{ project: [],
    reference: [{ id: item.id, title: item.title, body: item.body }] }]);
});


for (const stage of [false, true]) {
  test(`synthetic key echoed in a successful ${stage ? 'stage' : 'turn'} proposal is redacted`, async t => {
    let candidate;
    const f = fixture(t, { proposals: count => count === (stage ? 2 : 1) ? [candidate] : [] });
      const runner = stage ? simulatedStage(t, f.root) : undefined;
    if (stage) seedLegacyStageMemory(f.project);
    const leader = await f.spawn('leader', 'Retain the fixture procedure.');
    await f.spawn('auditor', 'Review the fixture procedure.');
    const source = { kind: 'delivery', id: deliveryId(f.prompts.find(prompt => prompt.addr === leader).input) };
    candidate = { id: 'echoed-fixture-key', scope: 'project', action: stage ? 'correct' : 'add', source,
      ...(stage ? { target: 'stage-existing' } : { title: 'Fixture procedure' }), body: `Fixture value was ${fixtureMarker}.` };
    await f.finish(leader, 'Fixture procedure ready.');
    if (stage) await completeStageGate(f, leader, 'STAGE-KEY-ECHO');
    const { status, responseBody } = f.requests.at(-1);
    assert.equal(f.requests.length, stage ? 2 : 1);
    assert.equal(status, 200);
    assert.ok(responseBody.includes(fixtureMarker), 'the fake upstream echoed its credential in the proposal');
    const stored = readExtractorState(f.project).proposals[candidate.id];
    assert.equal(stored?.status, 'pending');
    assertNoFixtureKey('persisted proposal', stored);
    assert.equal(stored.body, 'Fixture value was [REDACTED].');
    const packet = await f.daemon.handle('gate-pack', {
      gate: 'KEY-ECHO-REVIEW', question: 'Review the stored proposal and its provenance. '.repeat(10),
    }, leader);
    await f.tick();
    const review = [packet.path, packet.fullPath].map(path => readFileSync(path, 'utf8'));
    assert.match(review.join('\n'), /Fixture value was \[REDACTED\]/);
    assertNoFixtureKey('review and diagnostics', [packet, review, f.logs, f.reports, f.status(), f.cost()]);
    assertNoFixtureKey('upstream request bodies', f.requests.map(({ raw }) => raw));
    if (runner) assertNoFixtureKey('stage extractor input', runner.exchange().input);
    for (const { bytes } of treeFiles(f.root)) assertNoFixtureKey('fixture files', bytes);
  });
}


function extractorRequestInput({ raw }) {
  const content = JSON.parse(raw).messages[0].content;
  return JSON.parse(content.slice(content.lastIndexOf('\n') + 1));
}

// Observation filtering and the empty response convention are informed by
// claude-mem v17's observer/skip guidance (Apache-2.0).
function assertExtractionGuidance(instructions) {
  assert.ok(typeof instructions === 'string' && instructions.trim(), 'the upstream request includes instructions');
  for (const [rule, pattern] of Object.entries({
    user: /\buser\b/iu,
    feedback: /\bfeedback\b/iu,
    project: /\bproject\b/iu,
    reference: /\breference\b/iu,
    'exclude Git history': /git history|git\s*历史/iu,
    'exclude code structure': /code(?:base)? (?:structure|layout)|代码结构/iu,
    'exclude existing repository content': /already (?:documented|in the (?:repo|repository))|(?:仓库|项目)(?:中|里)?(?:已有|已记录|已记载)/iu,
    'exclude ephemeral details': /ephemeral|temporary|one[- ]off|current (?:turn|conversation)|一次性|临时|当前(?:轮|对话)/iu,
    'return an empty proposal array': /\[\s*\]|empty (?:proposal|array)|空(?:数组|提案)/iu,
  })) assert.match(instructions, pattern, rule);
}

function assertDurableWritingRules(instructions) {
  const missing = Object.entries({
    'user preferences or roles': /\buser\b[^。\n]{0,160}(?:preferences?[^。\n]{0,45}roles?|roles?[^。\n]{0,45}preferences?|偏好[^。\n]{0,30}角色|角色[^。\n]{0,30}偏好)/iu,
    'user corrections and confirmed practices': /\bfeedback\b[^。\n]{0,160}(?:correct\w*[^。\n]{0,70}confirm\w*|confirm\w*[^。\n]{0,70}correct\w*|纠正[^。\n]{0,50}确认|确认[^。\n]{0,50}纠正)/iu,
    'project decisions': /\bproject\b[^。\n]{0,160}(?:decisions?|决定|决策|裁决)/iu,
    'project deadlines': /\bproject\b[^。\n]{0,160}(?:deadlines?|期限|截止)/iu,
    'project constraints': /\bproject\b[^。\n]{0,160}(?:constraints?|约束|限制)/iu,
    'facts not inferable from code': /(?:cannot|can't|not)[^。\n]{0,45}(?:infer|deduc|deriv|obvious)[^。\n]{0,45}(?:code|repo)|(?:不可|不能|无法)[^。\n]{0,20}(?:代码|仓库)[^。\n]{0,20}(?:推|得知)/iu,
    'where to look up external information': /\breference\b[^。\n]{0,160}(?:external|outside|外部)[^。\n]{0,75}|\breference\b[^。\n]{0,80}(?:where to|在哪|何处)[^。\n]{0,70}(?:verify|look|find|查)/iu,
    'skip material already in Git or code': /(?:skip|exclude|do not (?:save|store)|禁止保存|不该存|不要存)[^。\n]{0,160}(?:git\s*历史|git history)/iu,
    Why: /\bWhy\b/u,
    'How to apply': /\bHow to apply\b/u,
    'look for duplicates before writing': /search for duplicates|check for duplicates|deduplicat|查重/iu,
    'update an outdated entry': /update[^。\n]{0,70}(?:existing|outdated)|(?:更新|修订)[^。\n]{0,25}(?:原|已有|现有|过时)|(?:原\s*ID|过时条目)[^。\n]{0,25}(?:更新|修订)/iu,
  }).filter(([, pattern]) => !pattern.test(instructions)).map(([rule]) => rule);
  for (const type of ['user', 'feedback', 'project', 'reference']) {
    if (!new RegExp(`\\b${type}\\b`, 'iu').test(instructions)) missing.push(`type ${type}`);
  }
  if (/默认不写/u.test(instructions)) missing.push('remove the default-no-write instruction');
  if (/\bruling\s+记录[^。\n]*\bpreference\s+记录[^。\n]*\blesson\s+记录[^。\n]*\bcandidate\b/iu.test(instructions) ||
      /\bruling\s*[/|、,]\s*preference\s*[/|、,]\s*lesson\s*[/|、,]\s*candidate\b/iu.test(instructions)) {
    missing.push('remove the competing writing taxonomy');
  }
  assert.deepEqual(missing, [], 'durable memory writing rules');
}

for (const [surface, instructions] of [
  ['Leader startup', memoryStartupPrompt('leader', '')],
  ['Auditor startup', memoryStartupPrompt('auditor', '')],
  ['rendered writing prompt', renderMemoryPrompt({ binding: { role: 'leader' } })],
  ['exported observation rules', observationRules],
]) {
  test(`8f ${surface} teaches the unified durable memory writing rules`, () => {
    assertDurableWritingRules(instructions);
  });
}

const noiseFacts = [
  ['commit-log', 'Git history', 'Commit a1b2c3d renamed the manifest helper.'],
  ['source-tree', 'Code structure', 'The release helper lives in src/release/index.mjs, as documented in the repository.'],
  ['progress-note', 'Current progress', 'The current command is waiting for its output.'],
];

test('6e.2 per-turn DeepSeek request includes the four-type observation and empty-output rules', async t => {
  const f = fixture(t);
  const leader = await f.spawn('leader', 'Review release fixture observations.');
  await f.finish(leader, 'Verify the manifest because a stale signature delayed the last release.');
  assert.equal(f.requests.length, 1);
  const [message] = JSON.parse(f.requests[0].raw).messages;
  const boundary = message.content.lastIndexOf('\n');
  assert.match(message.content.slice(boundary), /stale signature/);
  assert.deepEqual(readExtractorState(f.project).proposals, {}, 'empty output leaves the proposal queue empty');
  assertExtractionGuidance(message.content.slice(0, boundary));
  assertDurableWritingRules(message.content.slice(0, boundary));
});

test('6e.2 per-turn extractor rejects supported noise and queues a durable observation', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  mkdirSync(join(f.project, 'src', 'release'), { recursive: true });
  writeFileSync(join(f.project, 'src', 'release', 'index.mjs'), 'export {};\n');
  const leader = await f.spawn('leader', 'Assess what to retain from this turn.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  const durable = 'Why: A stale signature delayed release.\nHow to apply: Verify the manifest before publishing.';
  const recovery = 'Why: Manifest recovery can silently omit signatures.\n' +
    'How to apply: Require a signature check in src/release/index.mjs on every recovery.';
  const durableFacts = [
    ['manifest-policy', 'Verify manifest signatures', durable],
    ['recovery-policy', 'Verify recovered manifest signatures', recovery],
  ];
  proposals = [...noiseFacts, ...durableFacts].map(([id, title, body]) => ({
    id, action: 'add', scope: 'project', source, title, body,
  }));
  await f.finish(leader, proposals.map(({ body }) => body).join('\n'));
  assert.equal(f.requests.length, 1);
  const state = readExtractorState(f.project);
  for (const [id] of durableFacts) {
    assert.equal(state.proposals[id]?.status, 'pending', `${id} reaches review`);
  }
  assert.deepEqual(Object.keys(state.proposals).sort(), durableFacts.map(([id]) => id).sort(),
    'only durable observations reach review');
  proposals = [];
  await f.send(leader, 'Only a routine progress check.');
  await f.finish(leader, noiseFacts[2][2]);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(readExtractorState(f.project).proposals, state.proposals, 'an empty result adds no proposal');
});

function releaseProposal(id, source, overrides = {}) {
  return { id, action: 'add', scope: 'project', source, title: 'Verify the release manifest',
    body: 'Why: A stale signature delayed release.\nHow to apply: Verify the manifest before publishing.',
    ...overrides };
}

test('8f empty and mixed extractor turns accumulate diagnostics in cost and status across restart', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  async function snapshots() {
    const cost = f.cost();
    const status = await f.status();
    return {
      cost: cost.memoryExtractor.diagnostics,
      costPilot: cost.memoryPilot.diagnostics,
      status: status.memoryExtractor.diagnostics,
      statusPilot: status.memoryPilot.diagnostics,
    };
  }
  const leader = await f.spawn('leader', 'Review whether this release introduced a new policy.');
  await f.finish(leader, 'The review identified no lasting guidance.');
  const afterEmpty = await snapshots();

  const delivery = await f.send(leader, 'Correction: verify the signed manifest before publishing each release.');
  const source = { kind: 'delivery', id: delivery.id };
  proposals = [releaseProposal('manifest-evidence', source), releaseProposal('invalid-manifest-evidence', source, { body: '' })];
  await f.finish(leader, 'Verify the signed manifest before every release because stale signatures can block publication.');
  assert.equal(f.requests.length, 2);
  assert.deepEqual(Object.values(readExtractorState(f.project).proposals).map(({ id, status }) => [id, status]),
    [['manifest-evidence', 'pending']]);
  const afterMixed = await snapshots();

  f.advance(1000);
  await f.restart();
  const afterRestart = await snapshots();
  assert.equal(f.requests.length, 2, 'restart does not replay either extractor turn');
  assert.equal(readExtractorState(f.project).proposals['manifest-evidence']?.status, 'pending');

  const empty = { emptyResults: 1, filteredCandidates: 0, queuedProposals: 0, filterReasons: {} };
  const mixed = { emptyResults: 1, filteredCandidates: 1, queuedProposals: 1, filterReasons: { validation: 1 } };
  const expected = summary => ({ cost: summary, costPilot: summary, status: summary, statusPilot: summary });
  assert.deepEqual({ afterEmpty, afterMixed, afterRestart }, {
    afterEmpty: expected(empty), afterMixed: expected(mixed), afterRestart: expected(mixed),
  });
});

test('8f extractor attributes duplicates, noise, and unauthorized candidates to distinct filter reasons', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  const leader = await f.spawn('leader', 'Review the durable manifest procedure.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  const retained = releaseProposal('manifest-procedure', source);
  proposals = [
    retained, { ...retained },
    releaseProposal('progress-report', source, { title: 'Current progress', body: 'The current command is waiting.' }),
    releaseProposal('inferred-user-preference', source, { scope: 'user', body: 'The user prefers unsigned manifests.' }),
  ];
  await f.finish(leader, retained.body);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(Object.values(readExtractorState(f.project).proposals).map(({ id, status }) => [id, status]),
    [[retained.id, 'pending']]);
  assert.deepEqual(f.cost().memoryExtractor.diagnostics, {
    emptyResults: 0, filteredCandidates: 3, queuedProposals: 1,
    filterReasons: { duplicate: 1, noise: 1, unauthorized: 1 },
  });
});

test('6e.5 memoryPilot counts readable index rows and computes reviewed proposal acceptance', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  const auditor = await f.spawn('auditor', 'Review fixture memory.');
  const leader = await f.spawn('leader', 'Review durable release procedure.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  proposals = [
    ['approved-fixture', 'Verify signed releases', 'Why: Releases require traceability.\nHow to apply: Check the signed manifest.'],
    ['rejected-fixture', 'Record approval owner', 'Why: Approvals need an owner.\nHow to apply: Record the approver before release.'],
    ['pending-fixture', 'Archive approved manifests', 'Why: Audits need evidence.\nHow to apply: Archive the manifest after sign-off.'],
  ].map(([id, title, body]) => ({ id, action: 'add', scope: 'project', source, title, body }));
  await f.finish(leader, proposals.map(({ body }) => body).join('\n'));
  await f.daemon.handle('memory-review', { id: 'approved-fixture', decision: 'approve' }, auditor);
  await f.daemon.handle('memory-review', { id: 'rejected-fixture', decision: 'reject' }, auditor);
  const memoryPath = join(f.project, 'memory-v1.json');
  const at = '2026-11-26T12:00:00.000Z';
  const valid = {
    id: 'memory-240509da-af5b-4221-984d-0e40c41ef570', title: 'Release approval',
    body: 'Wait for manifest sign-off before publishing.', kind: 'ruling', layer: 'shared',
    project: f.project, role: 'auditor', author: 'auditor', revision: 1,
    status: 'active', checkedAt: at, updatedAt: at, effectiveAt: at, source: { path: 'fixture.txt' },
  };
  const seed = entries => writeFileSync(memoryPath, JSON.stringify({ entries, changes: [], seq: 0, files: {},
    receipts: [], grants: [], turns: [], nextId: 0 }));
  seed([valid]);
  const pilot = f.cost().memoryPilot;
  assert.equal(pilot.proposalPassRate, 0.5, 'one acceptance out of two reviewed proposals, with one pending');
  assert.equal(pilot.indexSubstantiveRatio, 1, 'a compliant summary gives a fully readable index');
  seed([valid, { ...valid, id: 'memory-a80c1dbb-5465-4a91-961f-db442622cafc', title: '' }]);
  const ratio = f.cost().memoryPilot.indexSubstantiveRatio;
  assert.ok(Number.isFinite(ratio) && ratio >= 0 && ratio < 1, 'an empty title lowers the readable fraction');
});

test('8a readable index metrics count titled short IDs with or without a hook', async t => {
  const f = fixture(t);
  const entry = (prefix, fields) => ({
    id: 'memory-event-' + prefix.repeat(64), status: 'active', kind: 'ruling',
    project: f.project, layer: 'shared', ...fields,
  });
  const examples = [
    [entry('1', { title: 'R1 测试先行。', body: '测试先行。' }), true],
    [entry('2', { title: 'R32 Approve project proposals', body: 'Review the proposal evidence before approval.' }), true],
    [entry('3', { title: '', body: 'Review the proposal evidence before approval.' }), false],
    [entry('4', { title: 'R34 Verify gate evidence', body: 'See the entry for details.' }), false],
    [entry('5', { id: '5'.repeat(64), title: '', body: '' }), false],
    [entry('6', { title: 'R7 验收须核对证据。', body: '验收须核对证据。' }), true],
  ];
  const runtime = f.project;
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'memory-v1.json'), JSON.stringify({ entries: examples.map(([row]) => row) }));

  assert.deepEqual({
    readable: examples.map(([row]) => substantiveIndexRow(row)),
    ratio: f.cost().memoryPilot.indexSubstantiveRatio,
  }, {
    readable: examples.map(([, readable]) => readable),
    ratio: 3 / examples.length,
  });
});

function r3bStageInputs(f, runner) {
  const { raw, status } = f.requests.at(-1);
  assert.equal(status, 200);
  return { child: runner.exchange().input, upstream: JSON.parse(JSON.parse(raw).messages[0].content) };
}

test('6e.2 stage upstream receives observation rules and queues nothing for an empty result', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Observe only the fixture progress check.');
  await f.finish(leader, noiseFacts[2][2]);
  await completeStageGate(f, leader, 'G6E-STAGE-GUIDANCE');
  assert.equal(f.requests.length, 2);
  const { child, upstream } = r3bStageInputs(f, runner);
  assert.equal(upstream.instructions, child.instructions, 'the stage passes the same rules to the upstream model');
  assert.deepEqual(readExtractorState(f.project).proposals, {});
  assertExtractionGuidance(upstream.instructions);
  assertDurableWritingRules(upstream.instructions);
});

test('6e.2 stage organizer rejects supported noise even when it names an existing memory', async t => {
  let proposed = [];
  const f = fixture(t, { proposals: count => count === 2 ? proposed : [] });
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Review the release notes for any lasting corrections.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  const durable = 'Why: The archive needs verifiable signatures.\nHow to apply: Save the signed manifest during each release.';
  proposed = [...noiseFacts, ['correct-fixture', 'Archive release manifests', durable]].map(([id, title, body]) => ({
    id, action: 'correct', scope: 'project', source, title, body, target: 'stage-existing',
  }));
  await f.finish(leader, [...noiseFacts.map(([, , body]) => body), durable].join('\n'));
  await completeStageGate(f, leader, 'G6E-STAGE-FILTER');
  assert.equal(f.requests.length, 2);
  const { upstream } = r3bStageInputs(f, runner);
  assert.ok(upstream.existing.project.some(({ id }) => id === 'stage-existing'));
  assert.deepEqual(Object.keys(readExtractorState(f.project).proposals), ['correct-fixture']);
});

test('6b R25: stored user preferences and rulings stay out of turn and stage requests', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Review the fixture records.');
  const superAddr = await f.spawn('super', 'Record the user fixture entries.');
  for (const kind of ['preference', 'ruling']) {
    const body = `G6B_USER_${kind.toUpperCase()}_BODY`;
    const { item } = await f.daemon.handle('mem', { action: 'write', requestId: `g6b-user-${kind}`,
      expectedRevision: null, entry: { layer: 'user', project: null, kind, title: `Fixture ${kind}`, body,
        checkedAt: '2026-11-26T12:00:00.000Z', source: { path: 'fixture.txt' } } }, superAddr);
    const { item: stored } = await f.daemon.handle('mem', { action: 'show', target: item.id }, superAddr);
    assert.deepEqual({ layer: stored.layer, kind: stored.kind, body: stored.body }, { layer: 'user', kind, body });
  }
  await f.finish(leader, 'Review complete for the fixture records.');
  assert.equal(f.requests.length, 1, 'the ordinary turn reached upstream');
  const [turn] = f.requests;
  assert.equal(extractorRequestInput(turn).reply, 'Review complete for the fixture records.');
  await completeStageGate(f, leader, 'G6B-USER-SCOPE');
  assert.equal(f.requests.length, 2, 'the stage reached upstream');
  const { child, upstream } = r3bStageInputs(f, runner);
  for (const input of [child, upstream]) {
    assert.ok(input.existing.project.some(({ id, body }) => id === 'stage-existing' && body.trim() === 'Keep fixture records.'));
  }
  const stage = f.requests.at(-1);
  const hits = payload => JSON.stringify(payload).match(/G6B_USER_(?:PREFERENCE|RULING)_BODY/g) ?? [];
  const requestFields = ({ path, method, headers, raw }) => ({ path, method, headers, raw });
  assert.deepEqual({ turn: hits(requestFields(turn)), child: hits(child), upstream: hits(requestFields(stage)) },
    { turn: [], child: [], upstream: [] });
});

test('6e.3 R25 and R23: synced ledger ruling is indexed locally and never sent to organizers', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const sentinel = 'SYNCED_LEDGER_RULING_BODY_SENTINEL';
  const body = `Require signed recovery manifests. ${sentinel}`;
  writeFileSync(join(f.project, '.project', 'rulings.md'), `# 裁决账本\nR42. ${body}\n`);
  const superAddr = await f.spawn('super', 'Record the user ruling.');
  await f.finish(superAddr, 'Recorded R42 in .project/rulings.md.');
  const leader = await f.spawn('leader', 'Review the fixture records.');
  const auditor = await f.spawn('auditor', 'Check the local ruling index.');
  for (const addr of [leader, auditor]) {
    const { rows } = await f.daemon.handle('mem', { action: 'search', target: sentinel }, addr);
    assert.equal(rows.length, 1);
    const { item } = await f.daemon.handle('mem', { action: 'show', target: rows[0].id }, addr);
    assert.equal(item.layer, 'user');
    assert.equal(item.kind, 'ruling');
    assert.ok(item.body.includes(body));
    assert.equal(item.source.path, '.project/rulings.md');
  }
  await f.finish(leader, 'Review complete for the fixture records.');
  assert.equal(f.requests.length, 1, 'the turn reached upstream');
  await completeStageGate(f, leader, 'SYNCED-LEDGER-SCOPE');
  assert.equal(f.requests.length, 2, 'the stage reached upstream');
  const [turn, stage] = f.requests;
  const requestFields = ({ path, method, headers, raw }) => ({ path, method, headers, raw });
  for (const [channel, payload] of Object.entries({
    turn: requestFields(turn), child: runner.exchange().input, stage: requestFields(stage),
  })) {
    assert.ok(!JSON.stringify(payload).includes(sentinel), `ruling source text leaked to ${channel}`);
  }
});

test('6b stage sends worker activity without any raw worker reply lines', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the worker activity fixture.');
  await f.finish(leader, 'Ready to review the worker activity.');
  const worker = await f.spawn('worker', 'Read the fixture record.', leader, { task: 'G6B-WORKER-ACTIVITY' });
  const headSentinel = 'WORKER_HEAD_RAW_SENTINEL_G6B';
  const tailSentinel = 'WORKER_TAIL_RAW_SENTINEL_G6B';
  await f.finish(worker, `${headSentinel}\n${tailSentinel}\nDONE FIXTURE`, { tools: true });
  await completeStageGate(f, leader, 'G6B-WORKER-PRIVACY');
  assert.equal(f.requests.length, 2, 'the stage reached upstream after the Leader turn');
  const { child, upstream } = r3bStageInputs(f, runner);
  for (const [channel, input] of Object.entries({ child, upstream })) {
    const [activity] = input.workerSummaries.filter(({ addr }) => addr === worker);
    assert.ok(activity, `${channel} includes the worker turn`);
    assert.match(activity.summary, /G6B-WORKER-ACTIVITY/);
    assert.match(activity.summary, /工具 [1-9]\d*\b/, `${channel} preserves a positive tool count`);
  }
  const { path, method, headers, raw } = f.requests.at(-1);
  const rawReplyHits = payload => [headSentinel, tailSentinel].filter(sentinel => JSON.stringify(payload).includes(sentinel));
  assert.deepEqual({ child: rawReplyHits(child), upstream: rawReplyHits({ path, method, headers, raw }) },
    { child: [], upstream: [] });
});

test('6b reserves the provider input estimate and maximum output within the remaining daily tokens', async t => {
  const dailyTokens = 2100;
  // This provider adds a fixed chat template before tokenizing the messages.
  const inputTokens = ({ messages }) => estimateTokens(JSON.stringify(messages)) + 1000;
  const usage = (request, number) => ({ input: inputTokens(request), output: number === 1 ? 7 : request.max_tokens });
  const f = fixture(t, { config: { limits: { dailyTokens } }, usage });
  const leader = await f.spawn('leader', 'Prepare the budget fixture.');
  await f.finish(leader, 'First budgeted turn.');
  assert.equal(f.requests.length, 1);
  const first = usage(JSON.parse(f.requests[0].raw), 1);
  const remaining = dailyTokens - first.input - first.output;
  assert.ok(remaining > 0 && remaining < 1024, 'the first settlement leaves less than a full output allowance');
  await f.send(leader, 'Check the remaining token budget.');
  await f.finish(leader, 'Second budgeted turn.');

  const second = f.requests[1] && JSON.parse(f.requests[1].raw);
  const required = second ? inputTokens(second) + second.max_tokens : 0;
  const [day] = Object.values(readExtractorState(f.project).days);
  const violations = [];
  if (required > remaining) violations.push(`sent a request for ${required} tokens with ${remaining} remaining`);
  if (day.charged > dailyTokens) violations.push(`charged ${day.charged} tokens against a cap of ${dailyTokens}`);
  if (day.tokens > dailyTokens) violations.push(`settled ${day.tokens} tokens against a cap of ${dailyTokens}`);
  assert.deepEqual(violations, []);
});

test('6b competing stage requests keep outstanding and settled tokens within the daily limit', async t => {
  const dailyTokens = 2000;
  const inputTokens = ({ messages }) => estimateTokens(JSON.stringify(messages));
  const firstRequest = Promise.withResolvers();
  const release = Promise.withResolvers();
  let outstanding = 0;
  let peak = 0;
  const reservations = [];
  const f = fixture(t, { config: { limits: { dailyTokens } },
    usage: request => ({ input: inputTokens(request), output: request.max_tokens }),
    async beforeResponse(request) {
      const required = inputTokens(request) + request.max_tokens;
      outstanding += required;
      peak = Math.max(peak, outstanding);
      reservations.push(Object.values(readExtractorState(f.project).days)[0].charged);
      firstRequest.resolve(request);
      await release.promise;
      outstanding -= required;
    },
  });
  simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the concurrent stage fixture.');
  const workers = [];
  for (const suffix of ['FIRST', 'SECOND']) {
    workers.push(await f.spawn('worker', 'Check the fixture.', leader, { task: `G6B-CONCURRENT-${suffix}` }));
  }
  for (const [index, gate] of ['G6B-CONCURRENT-FIRST', 'G6B-CONCURRENT-SECOND'].entries()) {
    f.advance(1000);
    f.finishTurn(workers[index], 'Fixture check complete.', { tools: true });
    await f.daemon.handle('notifications', { gateComplete: gate }, leader);
  }

  const firstTick = f.daemon.tick();
  let competingTick;
  try {
    const first = await Promise.race([firstRequest.promise, firstTick.then(() => assert.fail('no stage request reached the provider'))]);
    const fullRequest = inputTokens(first) + 1024;
    assert.ok(fullRequest <= dailyTokens && 2 * 1024 > dailyTokens,
      'the daily budget fits one full request and cannot fit two full output allowances');
    competingTick = f.daemon.tick();
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    release.resolve();
    await Promise.all([firstTick, competingTick]);
  }
  const [day] = Object.values(readExtractorState(f.project).days);
  const settled = f.requests.reduce((total, { raw }) => {
    const request = JSON.parse(raw);
    return total + inputTokens(request) + request.max_tokens;
  }, 0);
  assert.equal(day.stageTokens, settled, 'the ledger accounts for every stage response');
  assert.ok(Math.max(peak, ...reservations, settled, day.charged) <= dailyTokens,
    `daily cap ${dailyTokens}; outstanding peak ${peak}, reservations ${reservations.join(', ')}, settled ${settled}, charged ${day.charged}`);
});

test('6b stage catches up a daily-cap window at the next boundary exactly once', async t => {
  const f = fixture(t, { config: { limits: { dailyCalls: 2 } } });
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the daily-cap fixture.');
  const auditor = await f.spawn('auditor', 'Review the daily-cap fixture.');
  const skippedReplies = ['Leader history from the capped day.', 'Auditor history from the capped day.'];
  await f.finish(leader, skippedReplies[0]);
  f.advance(1000);
  await f.finish(auditor, skippedReplies[1]);
  assert.equal(f.addresses.length, 2, 'the ordinary turns exhaust the daily call allowance');
  await completeStageGate(f, leader, 'G6B-STAGE-DAILY-CAP');
  assert.equal(f.addresses.length, 2, 'the capped boundary sends no provider request');
  assert.throws(() => runner.exchange(), { code: 'ENOENT' }, 'the capped boundary launches no child');
  assert.equal(Object.values(readExtractorState(f.project).days)[0].stopReason, 'dailyCalls');

  f.advance();
  await f.tick();
  assert.equal(f.addresses.length, 2, 'rollover alone does not send the window');
  await completeStageGate(f, leader, 'G6B-STAGE-DAILY-RECOVERY');
  assert.equal(f.requests.length, 3, 'the first boundary after rollover reaches upstream');
  const stagedReplies = () => Object.values(r3bStageInputs(f, runner))
    .map(({ history }) => history.map(({ reply }) => reply));
  assert.deepEqual(stagedReplies(), [skippedReplies, skippedReplies], 'both targets receive the retained window');

  f.advance();
  await f.send(leader, 'Prepare new history after recovery.');
  const freshReply = 'Fresh history after the recovered window.';
  await f.finish(leader, freshReply);
  await completeStageGate(f, leader, 'G6B-STAGE-DAILY-NEXT');
  assert.equal(f.requests.length, 5, 'the next boundary also reaches upstream');
  assert.deepEqual(stagedReplies(), [[freshReply], [freshReply]], 'the recovered history is sent only once');
});

function stageRequestsSince(f, offset) {
  return f.requests.slice(offset).flatMap(({ raw, status }) => {
    const { messages: [{ content }] } = JSON.parse(raw);
    if (!content.startsWith('{')) return [];
    const { history } = JSON.parse(content);
    return [{ status, bytes: Buffer.byteLength(raw), replies: history.map(({ reply }) => reply) }];
  });
}

function assertStageBatches(requests, expectedReplies, maxInputBytes) {
  assert.deepEqual(requests.flatMap(({ replies }) => replies), expectedReplies,
    'stage requests deliver each expected reply in chronological order exactly once');
  for (const { status, bytes } of requests) {
    assert.equal(status, 200);
    assert.ok(bytes <= maxInputBytes, `stage request is ${bytes} bytes (limit ${maxInputBytes})`);
  }
}

test('6b stage splits a single boundary over maxInputBytes and continues at the next boundary', async t => {
  const maxInputBytes = 4200;
  const f = fixture(t, { config: { limits: { maxInputBytes } } });
  simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the bounded stage fixture.');
  const replies = ['First', 'Second', 'Third'].map(order => `${order} stage reply. ${'界'.repeat(490)}`);
  assert.ok(Buffer.byteLength(replies.join('')) > maxInputBytes, 'the replies alone exceed the window limit');
  for (const [index, reply] of replies.entries()) {
    f.advance(1000);
    if (index) await f.send(leader, 'Add another turn to the same stage window.');
    await f.finish(leader, reply);
  }
  const { enrolledAt } = readExtractorState(f.project);
  const firstOffset = f.requests.length;
  await completeStageGate(f, leader, 'G6B-STAGE-BYTES');
  const batches = stageRequestsSince(f, firstOffset);
  assert.ok(batches.length > 1, 'the oversized window is split across multiple requests');
  assertStageBatches(batches, replies, maxInputBytes);
  assert.equal(readExtractorState(f.project).stageAt, enrolledAt + 3000);

  f.advance(1000);
  await f.send(leader, 'Add history for the following boundary.');
  const freshReply = 'Fresh reply after splitting the window.';
  await f.finish(leader, freshReply);
  const nextOffset = f.requests.length;
  await completeStageGate(f, leader, 'G6B-STAGE-BYTES-NEXT');
  assertStageBatches(stageRequestsSince(f, nextOffset), [freshReply], maxInputBytes);
  assert.equal(readExtractorState(f.project).stageAt, enrolledAt + 4000);
});

test('6b stage batches an accumulated window over maxInputBytes after consecutive upstream failures', async t => {
  const maxInputBytes = 4200;
  let status = 200;
  const f = fixture(t, { config: { limits: { maxInputBytes } }, statusFor: () => status });
  simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the accumulated stage fixture.');
  const failedReplies = ['First', 'Second'].map(order => `${order} failed-stage reply. ${'界'.repeat(180)}`);
  for (const [index, reply] of failedReplies.entries()) {
    f.advance(1000);
    if (index) await f.send(leader, 'Add one turn to the pending stage window.');
    await f.finish(leader, reply);

    const offset = f.requests.length;
    status = 503;
    await completeStageGate(f, leader, `G6B-STAGE-BYTES-FAILURE-${index + 1}`);
    status = 200;
    const attempts = stageRequestsSince(f, offset);
    assert.deepEqual(attempts.map(({ status }) => status), [503], `boundary ${index + 1} fails at upstream`);
    assert.ok(attempts[0].replies.includes(reply), 'the failing request reaches upstream with the new turn');
    assert.equal(readExtractorState(f.project).stageAt, undefined, 'failures leave the stage cursor unadvanced');
  }
  const recoveryReplies = ['Third', 'Fourth', 'Fifth'].map(order => `${order} recovery reply. ${'界'.repeat(360)}`);
  for (const reply of recoveryReplies) {
    f.advance(1000);
    await f.send(leader, 'Add history before the first boundary after upstream recovery.');
    await f.finish(leader, reply);
  }
  const replies = [...failedReplies, ...recoveryReplies];
  assert.ok(Buffer.byteLength(replies.join('')) > maxInputBytes, 'the accumulated replies alone exceed the limit');
  const { enrolledAt } = readExtractorState(f.project);
  const recoveryOffset = f.requests.length;
  await completeStageGate(f, leader, 'G6B-STAGE-BYTES-RECOVERY');
  const batches = stageRequestsSince(f, recoveryOffset);
  assert.ok(batches.length > 1, 'recovery splits the accumulated window across multiple requests');
  assertStageBatches(batches, replies, maxInputBytes);
  assert.equal(readExtractorState(f.project).stageAt, enrolledAt + 5000);

  f.advance(1000);
  await f.send(leader, 'Add history after the recovered stage.');
  const freshReply = 'Fresh reply after recovery.';
  await f.finish(leader, freshReply);
  const nextOffset = f.requests.length;
  await completeStageGate(f, leader, 'G6B-STAGE-BYTES-AFTER-RECOVERY');
  assertStageBatches(stageRequestsSince(f, nextOffset), [freshReply], maxInputBytes);
  assert.equal(readExtractorState(f.project).stageAt, enrolledAt + 6000);
});

test('6b stage warns and skips a single turn over maxInputBytes while processing later history', async t => {
  const maxInputBytes = 4200;
  const f = fixture(t, { config: { limits: { maxInputBytes } } });
  simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the oversized turn fixture.');
  const oversizedReply = `Oversized stage reply. ${'界'.repeat(1500)}`;
  assert.ok(Buffer.byteLength(JSON.stringify(oversizedReply)) > maxInputBytes, 'one reply alone exceeds the limit');
  await f.finish(leader, oversizedReply);
  f.advance(1000);
  await f.send(leader, 'Add a normal turn after the oversized one.');
  const normalReply = 'Normal reply after the oversized turn.';
  await f.finish(leader, normalReply);

  const { enrolledAt } = readExtractorState(f.project);
  const requestOffset = f.requests.length;
  const logOffset = f.logs.length;
  await completeStageGate(f, leader, 'G6B-STAGE-BYTES-SKIP');
  const requests = stageRequestsSince(f, requestOffset);
  assert.deepEqual({
    warned: f.logs.slice(logOffset).some(message => /maxInputBytes|oversize|byte limit/i.test(message)),
    replies: requests.flatMap(({ replies }) => replies),
    stageAt: readExtractorState(f.project).stageAt,
  }, { warned: true, replies: [normalReply], stageAt: enrolledAt + 1000 });
  assertStageBatches(requests, [normalReply], maxInputBytes);
});

for (const { name, itemCount, libraryExceedsLimit } of [
  { name: 'library alone exceeds maxInputBytes', itemCount: 9, libraryExceedsLimit: true },
  { name: 'library and one normal turn together exceed maxInputBytes', itemCount: 7, libraryExceedsLimit: false },
]) {
  test(`6b stage preserves a normal turn when the ${name}`, async t => {
    const maxInputBytes = 4200;
    const f = fixture(t, { config: { limits: { maxInputBytes } } });
    simulatedStage(t, f.root);
    for (let index = 1; index <= itemCount; index++) {
      writeMemory(f.project, { id: `budget-item-${index}`, scope: 'project', owner: 'leader', source: 'fixture.txt',
        verified: '2026-11-26', title: `Fixture procedure ${index}`,
        body: 'Review fixture records before closing the gate. '.repeat(10).trimEnd() });
    }
    const project = activeItems(f.project).map(({ meta, title, body }) => ({ id: meta.id, title, body }));
    assert.equal(project.length, itemCount, 'every seeded item is active');
    const existing = { project, reference: [] };
    const libraryBytes = Buffer.byteLength(JSON.stringify(existing));
    const reply = 'Normal stage turn. ' + 'Keep fixture history available. '.repeat(25).trimEnd();
    if (libraryExceedsLimit) {
      assert.ok(libraryBytes > maxInputBytes, 'the serialized library alone exceeds the request limit');
    } else {
      assert.ok(libraryBytes < maxInputBytes, 'the serialized library alone fits the request limit');
      assert.ok(libraryBytes + Buffer.byteLength(reply) > maxInputBytes,
        'the serialized library and the reply exceed the limit before request framing');
    }

    const leader = await f.spawn('leader', 'Prepare a normal turn with a populated project library.');
    f.advance(1000);
    await f.finish(leader, reply);
    assert.equal(f.requests.length, 1, 'the normal turn reaches the per-turn provider');
    assert.equal(extractorRequestInput(f.requests[0]).reply, reply);
    assert.ok(Buffer.byteLength(f.requests[0].raw) <= maxInputBytes, 'the normal per-turn request fits');

    const requestOffset = f.requests.length;
    const logOffset = f.logs.length;
    const boundary = await completeStageGate(f, leader, 'G6B-STAGE-LIBRARY-BYTES');
    const requests = stageRequestsSince(f, requestOffset);
    const { boundaries, turns, stageTurns } = readExtractorState(f.project);
    const [turnKey] = Object.keys(turns);
    assert.deepEqual({
      sentTurn: requests.some(({ replies }) => replies.includes(reply)),
      skipped: f.logs.slice(logOffset).some(message => /skipped oversized stage/i.test(message)),
      processedTurn: stageTurns?.[turnKey],
      processedBoundary: boundaries[boundary],
    }, { sentTurn: true, skipped: false, processedTurn: true, processedBoundary: true });
    assertStageBatches(requests, [reply], maxInputBytes);
  });
}

test('6b stage recovers a failed history window at the next boundary after an upstream error', async t => {
    let available = true;
    const f = fixture(t, { statusFor: () => available ? 200 : 503 });
    const runner = simulatedStage(t, f.root);
    seedLegacyStageMemory(f.project);
    const leader = await f.spawn('leader', 'Prepare the retry fixture.');
    const priorReply = 'History from the first stage window.';
    await f.finish(leader, priorReply);
    assert.equal(f.requests.length, 1);

    available = false;
    await completeStageGate(f, leader, 'G6B-STAGE-FAILURE');
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests.at(-1).status, 503);
    assert.match(f.requests.at(-1).raw, /History from the first stage window/);

    available = true;
    const count = f.requests.length;
    await f.restart();
    assert.equal(f.requests.length, count, 'restart without a new boundary does not resend the window');
    f.advance(1000);
    await f.send(leader, 'Prepare the next stage window.');
    const nextReply = 'History from the next stage window.';
    await f.finish(leader, nextReply);
    assert.equal(f.requests.length, count + 1, 'only the per-turn request runs before the next boundary');
    await completeStageGate(f, leader, 'G6B-STAGE-RECOVERY');
    assert.equal(f.requests.length, count + 2);
    const stagedReplies = Object.fromEntries(Object.entries(r3bStageInputs(f, runner))
      .map(([channel, { history }]) => [channel, history.map(({ reply }) => reply)]));
    assert.deepEqual(stagedReplies, { child: [priorReply, nextReply], upstream: [priorReply, nextReply] });
});

for (const queued of [false, true]) {
  test(`6b stage never resends a successful window ${queued ? 'after queueing a correction' : 'with an empty library and no correction'}`, async t => {
    const stages = [];
    let proposals = [];
    const f = fixture(t, { runStage: async input => { stages.push(input); return proposals; } });
    const leader = await f.spawn('leader', 'Prepare the stage replay fixture.');
    await f.finish(leader, 'Ready for the first round.');
    const body = 'I prefer compact fixture reports.';
    const { id } = await f.send(leader, body);
    const oldReply = 'First stage window acknowledged.';
    await f.finish(leader, oldReply);
    if (queued) proposals = [{ id: 'g6b-replay-correction', action: 'correct', scope: 'user', body,
      source: { kind: 'delivery', id } }];
    await completeStageGate(f, leader, 'G6B-STAGE-ONCE');
    assert.equal(stages.length, 1);
    assert.ok(stages[0].history.some(({ reply }) => reply === oldReply));
    const items = Object.values(readExtractorState(f.project).proposals);
    assert.deepEqual(items.map(({ id, status }) => [id, status]), queued ? [['g6b-replay-correction', 'pending']] : []);

    proposals = [];
    await f.restart();
    assert.equal(stages.length, 1, 'restart alone does not resend completed history');
    f.advance(1000);
    await f.send(leader, 'I prefer fixture reports with dates.');
    const newReply = 'Second stage window acknowledged.';
    await f.finish(leader, newReply);
    await completeStageGate(f, leader, 'G6B-STAGE-NEXT');
    assert.deepEqual(stages.slice(1).map(({ history }) => history.map(({ reply }) => reply)), [[newReply]]);
  });
}


test('T100 reference pointers are not misclassified as noise while repo source paths remain filtered', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  mkdirSync(join(f.project, 'src'), { recursive: true });
  writeFileSync(join(f.project, 'src', 'auth.mjs'), 'export const auth = () => true;\n');
  const leader = await f.spawn('leader', 'Record external reference pointers from this turn.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  const references = [
    ['ref-linear', 'Architecture decisions pointer', 'Architecture decisions can be found in Linear project INGEST.'],
    ['ref-grafana', 'Ingest latency dashboard', 'Dashboard lives in grafana/prod-ingest，用于排查线上吞吐抖动。'],
    ['ref-runbook', 'On-call runbook location', 'The on-call escalation guide can be found in wiki/ops/oncall-runbook.'],
  ];
  const repoNoise = ['repo-source-noise', 'Auth handler location', 'The auth handler lives in src/auth.mjs:42.'];
  proposals = [...references, repoNoise].map(([id, title, body]) => ({
    id, action: 'add', scope: 'project', source, title, body,
  }));
  await f.finish(leader, proposals.map(({ body }) => body).join('\n'));
  assert.equal(f.requests.length, 1);
  const state = readExtractorState(f.project);
  assert.deepEqual(Object.keys(state.proposals).sort(), references.map(([id]) => id).sort(),
    'valid external/document reference pointers must reach review even without English Why/How to apply labels');
  for (const [id] of references) {
    assert.equal(state.proposals[id]?.status, 'pending', `${id} must be queued for review`);
  }
  assert.equal(state.proposals[repoNoise[0]], undefined, 'real repository source path noise must still be filtered');
  assert.deepEqual(f.cost().memoryExtractor.diagnostics.filterReasons, { noise: 1 });
});

test('T100 per-turn extractor runs on NOREPLY turns when received includes a Super or user message and skips worker-only NOREPLY', async t => {
  const f = fixture(t);
  f.advance(Math.max(0, Date.now() - Date.UTC(2026, 10, 26, 12)) + 60_000);
  const leader = await f.spawn('leader', 'Prepare Leader for correction turns.');
  const auditor = await f.spawn('auditor', 'Prepare Auditor for ruling turns.');
  const superAddr = await f.spawn('super', 'Prepare Super oversight.');
  await f.finish(leader, 'Leader initialized.');
  await f.finish(auditor, 'Auditor initialized.');
  const baseline = f.requests.length;

  const userCorrection = 'Correction: never push directly to main without explicit approval.';
  await f.send(leader, userCorrection);
  await f.finish(leader, 'NOREPLY');
  assert.equal(f.requests.length, baseline + 1, 'NOREPLY turn with direct user correction must invoke extractor');
  const userTurn = extractorRequestInput(f.requests.at(-1));
  assert.equal(userTurn.reply, 'NOREPLY');
  assert.ok(userTurn.received.some(item => item.text.includes(userCorrection)));

  const superRuling = 'Super 裁决：以后所有门禁必须附带隔离沙箱测试结果。';
  await f.daemon.handle('send', { target: auditor, mode: 'queue', text: superRuling }, superAddr);
  await f.tick();
  await f.finish(auditor, '收到');
  assert.equal(f.requests.length, baseline + 2, 'ack-only turn with Super ruling must invoke extractor');
  const superTurn = extractorRequestInput(f.requests.at(-1));
  assert.equal(superTurn.reply, '收到');
  assert.ok(superTurn.received.some(item => item.text.includes(superRuling)));

  const worker = await f.spawn('worker', 'Run routine worker task.', leader, { deliver: 'stream' });
  await f.daemon.handle('send', { target: leader, mode: 'queue', text: 'Routine worker ping.' }, worker);
  await f.tick();
  await f.finish(leader, 'NOREPLY');
  assert.equal(f.requests.length, baseline + 2, 'NOREPLY turn with only worker/non-user message must still be skipped');
});

test('T103 isNoise filters real repo directories without extensions and allows arbitrary non-repo external pointers without keyword allowlists', async t => {
  let proposals = [];
  const f = fixture(t, { proposals: () => proposals });
  mkdirSync(join(f.project, 'daemon', 'subpkg'), { recursive: true });
  mkdirSync(join(f.project, 'docs', 'architecture'), { recursive: true });
  writeFileSync(join(f.project, 'daemon', 'memory-extractor.mjs'), 'export const extractor = () => true;\n');
  const leader = await f.spawn('leader', 'Record external pointers and ignore repo layout details.');
  const source = { kind: 'delivery', id: deliveryId(f.prompts.at(-1).input) };
  const externalPointers = [
    ['ref-metabase', 'Release KPI dashboard', 'Release metrics dashboard lives in metabase/prod-release-kpi.'],
    ['ref-notion', 'Sev1 incident playbook', 'Incident playbooks can be found in notion/eng-ops/sev1-checklist.'],
  ];
  const repoNoise = [
    ['repo-dir-daemon', 'Scheduler module directory', 'The scheduler modules live in daemon/subpkg.'],
    ['repo-dir-docs', 'Architecture docs directory', 'Design notes are located in docs/architecture.'],
    ['repo-file-no-line', 'Extractor implementation file', 'Extractor logic is located in daemon/memory-extractor.mjs.'],
  ];
  proposals = [...externalPointers, ...repoNoise].map(([id, title, body]) => ({
    id, action: 'add', scope: 'project', source, title, body,
  }));
  await f.finish(leader, proposals.map(({ body }) => body).join('\n'));
  assert.equal(f.requests.length, 1);
  const state = readExtractorState(f.project);
  assert.deepEqual(Object.keys(state.proposals).sort(), externalPointers.map(([id]) => id).sort(),
    'arbitrary non-repo external pointers must pass without keyword allowlists while real repo directories/files are filtered');
  for (const [id] of externalPointers) {
    assert.equal(state.proposals[id]?.status, 'pending', `${id} must be queued for review`);
  }
  for (const [id] of repoNoise) {
    assert.equal(state.proposals[id], undefined, `${id} pointing to real repo path must be filtered as noise`);
  }
  assert.deepEqual(f.cost().memoryExtractor.diagnostics.filterReasons, { noise: 3 });
});

test('T108 defect 1: stage library trimming prioritizes rulings and newer entries over alphabetical id order', async t => {
  const stages = [];
  const f = fixture(t, {
    config: { limits: { maxInputBytes: 2800 } },
    runStage: async input => { stages.push(input); return []; },
  });
  const pad = 'Keep stage fixture records concise and verified. '.repeat(4);
  for (let i = 1; i <= 4; i++) {
    writeMemory(f.project, {
      id: `a-old-lesson-${i}`, scope: 'project', owner: 'leader', kind: 'lesson',
      source: 'fixture.txt', verified: `2025-01-0${i}`,
      title: `Old lesson ${i}`, body: `OLD_LESSON_${i}_BODY ${pad}`,
    });
  }
  writeMemory(f.project, {
    id: 'm-recent-lesson', scope: 'project', owner: 'leader', kind: 'lesson',
    source: 'fixture.txt', verified: '2026-11-25',
    title: 'Recent project lesson', body: `RECENT_LESSON_BODY ${pad}`,
  });
  writeMemory(f.project, {
    id: 'z-ruling-critical', scope: 'project', owner: 'auditor', kind: 'ruling',
    source: 'fixture.txt', verified: '2026-11-26',
    title: 'Ruling: critical release gate', body: `CRITICAL_RULING_BODY ${pad}`,
  });
  const leader = await f.spawn('leader', 'Prepare stage trimming fixture.');
  await f.finish(leader, 'Completed stage trimming fixture turn.');
  await completeStageGate(f, leader, 'G-T108-TRIM');
  assert.ok(stages.length >= 1, 'stage organizer must run for the boundary');
  const projectEntries = stages[0].existing.project;
  const zRuling = projectEntries.find(item => item.id === 'z-ruling-critical');
  const mRecent = projectEntries.find(item => item.id === 'm-recent-lesson');
  const aOldest = projectEntries.find(item => item.id === 'a-old-lesson-1');
  assert.ok(zRuling && typeof zRuling.body === 'string' && zRuling.body.includes('CRITICAL_RULING_BODY'),
    'high-importance newer ruling must retain its full body under tight library budget');
  assert.ok(mRecent && typeof mRecent.body === 'string' && mRecent.body.includes('RECENT_LESSON_BODY'),
    'newer lesson must retain its full body ahead of older lessons');
  assert.ok(!aOldest || aOldest.body === undefined,
    'oldest low-importance lesson must be downgraded or truncated before newer/higher-importance entries');
});

test('T108 defect 2a: extractor skips HTTP request when remaining dailyTokens cannot fit minimal valid JSON output', async t => {
  const dailyTokens = 4000;
  const f = fixture(t, { config: { limits: { dailyTokens } } });
  const leader = await f.spawn('leader', 'Budget probe A.');
  await f.finish(leader, 'Budget reply A.');
  assert.equal(f.requests.length, 1);
  const firstBytes = Buffer.byteLength(f.requests[0].raw);
  const state = readExtractorState(f.project);
  const [dayKey, day] = Object.entries(state.days)[0];
  // Leave ~16 tokens after input framing (strictly >= 1 and < 64) so valid JSON cannot fit.
  day.charged = dailyTokens - (firstBytes + 32) - 16;
  writeFileSync(extractorStatePath(f.project), JSON.stringify(state) + '\n');
  await f.restart();

  await f.send(leader, 'Budget probe B.');
  await f.finish(leader, 'Budget reply B.');
  const afterDay = readExtractorState(f.project).days[dayKey];
  assert.equal(f.requests.length, 1, 'extractor must not send an HTTP request when remaining output tokens < 64');
  assert.equal(afterDay.calls, 1, 'daily call counter must not increment when skipped before HTTP');
  assert.equal(afterDay.stopReason, 'dailyTokens', 'stopReason must record dailyTokens');
});

test('T108 defect 2b: failed HTTP calls without usage do not permanently lock the pessimistic output reserve in day.charged', async t => {
  let failUpstream = true;
  const dailyTokens = 5100;
  const f = fixture(t, {
    config: { limits: { dailyTokens } },
    statusFor: () => failUpstream ? 503 : 200,
  });
  const leader = await f.spawn('leader', 'Failure reserve probe 1.');
  await f.finish(leader, 'First failed extractor turn.');
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].status, 503);
  const firstInputBudget = Buffer.byteLength(f.requests[0].raw) + 32;
  const [dayKey, dayAfterFirst] = Object.entries(readExtractorState(f.project).days)[0];
  assert.ok(dayAfterFirst.charged <= firstInputBudget,
    `failed 503 call charged ${dayAfterFirst.charged} > inputBudget ${firstInputBudget} (pessimistic output reserve leaked)`);

  await f.send(leader, 'Failure reserve probe 2.');
  await f.finish(leader, 'Second failed extractor turn.');
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].status, 503);

  failUpstream = false;
  await f.send(leader, 'Healthy probe after failures.');
  await f.finish(leader, 'Third healthy extractor turn.');
  const dayAfterThird = readExtractorState(f.project).days[dayKey];
  assert.equal(f.requests.length, 3, 'healthy turn after two 503 failures must not be starved by leaked output reserves');
  assert.equal(f.requests[2].status, 200);
  assert.equal(dayAfterThird.stopReason, null);
});

test('T108 defect 3: stage organizer dead-letters a poison batch after consecutive failures and advances to subsequent healthy history', async t => {
  let poisonAttempts = 0;
  const healthyStages = [];
  const f = fixture(t, {
    runStage: async input => {
      if (input.history.some(turn => turn.reply.includes('POISON_STAGE_TURN'))) {
        poisonAttempts++;
        return { failure: 'provider-http' };
      }
      healthyStages.push(input);
      return [];
    },
  });
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare poison batch fixture.');
  await f.finish(leader, 'POISON_STAGE_TURN causing repeated upstream 5xx.');

  for (let attempt = 1; attempt <= 3; attempt++) {
    f.advance(1000);
    await completeStageGate(f, leader, `G-T108-POISON-${attempt}`);
  }

  f.advance(1000);
  await f.send(leader, 'Proceed with healthy work after poison batch.');
  const healthyReply = 'HEALTHY_STAGE_TURN after dead-lettered poison batch.';
  await f.finish(leader, healthyReply);
  await completeStageGate(f, leader, 'G-T108-HEALTHY');

  const state = readExtractorState(f.project);
  assert.ok(poisonAttempts >= 1 && poisonAttempts <= 3,
    `poison batch should stop retrying at cap (observed ${poisonAttempts} attempts)`);
  assert.ok(healthyStages.some(stage => stage.history.some(turn => turn.reply === healthyReply)),
    'subsequent healthy history must be staged once the poison batch is dead-lettered');
  assert.ok(healthyStages.every(stage => stage.history.every(turn => !turn.reply.includes('POISON_STAGE_TURN'))),
    'dead-lettered poison turn must not keep blocking later batches');
  assert.ok(Object.keys(state.stageTurns ?? {}).length >= 2,
    'stageTurns cursor must advance past both the dead-lettered poison turn and the healthy turn');
  assert.ok(f.logs.some(line => /skip|dead.?letter|poison|drop/iu.test(line)),
    'extractor must log a warning when dead-letter skipping a poison stage batch');
});

test('T108 defect 4: extractor state bounds turns, stageTurns, boundaries, and days by evicting oldest entries', async t => {
  const f = fixture(t, { runStage: async () => [] });
  seedLegacyStageMemory(f.project);
  const seeded = {
    enrolledAt: Date.UTC(2026, 10, 26, 12),
    turns: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`old-turn-${String(i).padStart(4, '0')}`, true])),
    stageTurns: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`old-stage-${String(i).padStart(4, '0')}`, true])),
    boundaries: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`old-boundary-${String(i).padStart(4, '0')}`, true])),
    proposals: {},
    days: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [
      new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      { calls: 1, tokens: 10, stageCalls: 0, stageTokens: 0, charged: 10 },
    ])),
    diagnostics: { emptyResults: 0, filteredCandidates: 0, queuedProposals: 0, filterReasons: {} },
  };
  mkdirSync(join(f.project, '.project', 'loomd'), { recursive: true });
  writeFileSync(extractorStatePath(f.project), JSON.stringify(seeded) + '\n');
  await f.restart();

  const leader = await f.spawn('leader', 'Trigger extractor state compaction.');
  await f.finish(leader, 'Fresh turn to persist bounded extractor state.');
  const boundaryId = await completeStageGate(f, leader, 'G-T108-BOUNDED');

  const after = readExtractorState(f.project);
  const turnKeys = Object.keys(after.turns ?? {});
  const stageTurnKeys = Object.keys(after.stageTurns ?? {});
  const boundaryKeys = Object.keys(after.boundaries ?? {});
  const dayKeys = Object.keys(after.days ?? {});

  assert.ok(turnKeys.length > 0 && turnKeys.length < 5000, `turns must be bounded (got ${turnKeys.length})`);
  assert.ok(!Object.hasOwn(after.turns, 'old-turn-0000'), 'oldest turn fingerprint must be evicted');
  assert.ok(turnKeys.some(key => !key.startsWith('old-turn-')), 'newest turn fingerprint must be retained');

  assert.ok(stageTurnKeys.length > 0 && stageTurnKeys.length < 5000, `stageTurns must be bounded (got ${stageTurnKeys.length})`);
  assert.ok(!Object.hasOwn(after.stageTurns, 'old-stage-0000'), 'oldest stageTurn fingerprint must be evicted');
  assert.ok(stageTurnKeys.some(key => !key.startsWith('old-stage-')), 'newest stageTurn fingerprint must be retained');

  assert.ok(boundaryKeys.length > 0 && boundaryKeys.length < 5000, `boundaries must be bounded (got ${boundaryKeys.length})`);
  assert.ok(!Object.hasOwn(after.boundaries, 'old-boundary-0000'), 'oldest boundary must be evicted');
  assert.ok(Object.hasOwn(after.boundaries, boundaryId), 'newest boundary must be retained');

  assert.ok(dayKeys.length > 0 && dayKeys.length < 400, `days must be bounded (got ${dayKeys.length})`);
  assert.ok(!Object.hasOwn(after.days, '2024-01-01'), 'oldest day entry must be evicted');
  assert.ok(Object.hasOwn(after.days, '2026-11-26'), 'current day entry must be retained');
});

test('T127 r2 case 1: evicting >2000 senior turns in one module lifetime does not replay evicted turns on next tick', async t => {
  const f = fixture(t, { config: { limits: { dailyCalls: 100, dailyTokens: 1_000_000 } } });
  const leader = await f.spawn('leader', 'Seed substantive turn before exceeding 2000 turns.');
  await f.finish(leader, 'Substantive architectural decision recorded on turn zero.');
  assert.equal(f.requests.length, 1, 'initial substantive turn must trigger exactly one extractor request');

  for (let i = 1; i <= 2005; i++) {
    f.advance(1000);
    f.finishTurn(leader, 'OK');
  }

  // First tick ingests the 2005 non-substantive turns and evicts turn zero from state.turns (cap 2000).
  await f.daemon.tick();
  const stateAfterEviction = readExtractorState(f.project);
  assert.equal(Object.keys(stateAfterEviction.turns ?? {}).length, 2000,
    'state.turns must be bounded to 2000 after processing >2000 senior turns');
  const requestsBefore = f.requests.length;

  // Next tick in the same daemon lifetime must not replay the evicted turn zero.
  await f.daemon.tick();
  assert.equal(f.requests.length - requestsBefore, 0,
    'evicted senior turns must not trigger additional model requests on subsequent ticks');
});

test('T127 r2 case 2: backlogged stage boundaries count at most 1 failure per batch in a single tick without skipping stageAt', async t => {
  let stageAttempts = 0;
  const f = fixture(t, {
    runStage: async () => {
      stageAttempts++;
      return { failure: 'provider-output' };
    },
  });
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare backlogged stage boundary fixture.');
  await f.finish(leader, 'BACKLOG_STAGE_TURN waiting for stage organization.');

  // Enqueue 3 stage boundaries before running a single tick.
  for (let i = 1; i <= 3; i++) {
    f.advance(1000);
    await f.daemon.handle('notifications', { gateComplete: `G-T127-BACKLOG-${i}`, history: true }, leader);
  }

  await f.daemon.tick();
  const state = readExtractorState(f.project);
  assert.equal(stageAttempts, 1,
    `a single tick must count at most 1 failure for the same stage batch across backlogged boundaries (got ${stageAttempts})`);
  assert.equal(state.stageFailure?.count, 1,
    'stageFailure count must be 1 after a single tick with backlogged boundaries');
  assert.equal(state.stageAt, undefined,
    'a single tick must not advance stageAt to dead-letter skip the failed batch');
  assert.equal(Object.keys(state.stageTurns ?? {}).length, 0,
    'a single tick must not mark the failed batch turn as staged');
});

test('T127 r2 case 3: dead-letter skipping a poison stage batch after 3 content failures increments diagnostics counter', async t => {
  let stageAttempts = 0;
  const f = fixture(t, {
    runStage: async () => {
      stageAttempts++;
      return { failure: 'provider-output' };
    },
  });
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare poison diagnostics fixture.');
  await f.finish(leader, 'POISON_DIAGNOSTICS_TURN causing repeated content failures.');

  for (let attempt = 1; attempt <= 3; attempt++) {
    f.advance(1000);
    await completeStageGate(f, leader, `G-T127-DIAG-${attempt}`);
  }

  const state = readExtractorState(f.project);
  const status = await f.status();
  assert.equal(stageAttempts, 3, 'poison batch must be attempted 3 times across 3 independent ticks');
  assert.notEqual(state.stageAt, undefined, 'poison batch must advance stageAt once dead-lettered');
  assert.equal(state.diagnostics?.stageSkippedBatches, 1,
    'extractor state diagnostics must record stageSkippedBatches = 1 after dead-letter skip');
  assert.equal(status.memoryExtractor?.diagnostics?.stageSkippedBatches, 1,
    'status() memoryExtractor.diagnostics must expose stageSkippedBatches = 1');
});

test('T127 r2 case 4: transient 429, 5xx, and ECONNRESET errors across 3 ticks do not dead-letter skip the stage batch', async t => {
  const f = fixture(t, {
    statusFor: attempt => (attempt === 1 ? 200 : attempt === 2 ? 429 : attempt === 3 ? 503 : 200),
    beforeResponse: async () => {
      // 4th HTTP attempt (3rd stage attempt) simulates a transient network reset.
      if (f.requests.length === 4) {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('Connection reset by peer'), { code: 'ECONNRESET' }),
        });
      }
    },
  });
  simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare transient stage error fixture.');
  await f.finish(leader, 'TRANSIENT_STAGE_TURN that must not be dead-lettered on 429/5xx/ECONNRESET.');
  assert.equal(f.requests.length, 1, 'per-turn extractor request must succeed before stage ticks');

  for (let attempt = 1; attempt <= 3; attempt++) {
    f.advance(1000);
    await completeStageGate(f, leader, `G-T127-TRANSIENT-${attempt}`);
  }

  const state = readExtractorState(f.project);
  const status = await f.status();
  assert.equal(f.requests.length, 4, 'all 3 transient stage attempts must have been sent');
  assert.equal(state.stageAt, undefined,
    'transient 429/5xx/ECONNRESET failures must not advance stageAt to skip the batch');
  assert.equal(Object.keys(state.stageTurns ?? {}).length, 0,
    'transient failures must not mark the batch turn as staged');
  assert.equal(status.memoryExtractor?.diagnostics?.stageSkippedBatches ?? 0, 0,
    'transient failures must not increment dead-letter skipped batch diagnostics');
  assert.ok(!f.logs.some(line => /dead.?letter|poison/iu.test(line)),
    'transient failures must not log dead-letter poison skip');
});



for (const scenario of [200, 401, 503, 'network error']) {
  test(`5e fixture marker stays out of state, diagnostics and reviews after ${scenario}`, async t => {
    const f = fixture(t, { networkError: scenario === 'network error', statusFor: () => scenario });
    const leader = await f.spawn('leader', 'Check fixture redaction.');
    await f.spawn('auditor', 'Review fixture redaction.');
    await f.finish(leader, 'Fixture turn complete. ' + fixtureMarker);
    await f.tick();
    assertNoFixtureKey('results and diagnostics', [f.status(), f.cost(), f.logs, f.reports]);
    for (const { path, bytes } of treeFiles(f.root)) {
      assertNoFixtureKey('state path', path);
      assertNoFixtureKey('state snapshot', bytes);
    }
    const packet = await f.daemon.handle('gate-pack', { gate: 'REDACTION-CHECK' }, leader);
    assertNoFixtureKey('review summary', readFileSync(packet.path));
    assert.equal(f.addresses.length, 1, 'one eligible turn reached the executor');
    if (scenario === 'network error') assert.equal(f.requests.length, 0);
    else {
      assert.equal(f.requests.length, 1);
      assert.equal(f.requests[0].status, scenario);
      if (scenario !== 200) assert.ok(f.requests[0].responseBody.includes(fixtureMarker));
    }
  });
}

for (const arrayResult of [false, true]) {
  test(`5e ${arrayResult ? 'array' : 'accounted'} extractor results preserve redaction and senior-turn isolation`, async t => {
    const f = fixture(t, { arrayResult, config: { redact: false } });
    const leader = await f.spawn('leader', 'leader-delivery <private>first-private-sentinel\nsecond-private-sentinel</private>\n' +
      'api_key=' + fixtureMarker);
    const auditor = await f.spawn('auditor', 'auditor-delivery');
    const worker = await f.spawn('worker', 'worker-delivery', leader);
    const superAddr = await f.spawn('super', 'super-delivery');
    assert.equal(f.requests.length, 0, 'open turns must not be sent');
    await f.finish(worker, 'DONE FIXTURE worker-reply');
    await f.finish(superAddr, 'super-reply');
    assert.equal(f.requests.length, 0, 'Worker and Super turns must not be sent');
    await f.daemon.handle('notifications', { decision: 'decision-sentinel' }, leader);
    await f.daemon.handle('notifications', { gateComplete: 'GATE-SENTINEL' }, leader);
    await f.finish(leader, 'leader-reply <private>reply-private-sentinel</private> visible-after-close ' +
      '<private>unclosed-private-sentinel\ncontinuation-private-sentinel', { tools: true });
    await f.finish(auditor, 'auditor-reply');
    await f.send(leader, 'fresh-delivery');
    await f.finish(leader, 'fresh-reply');

    assert.equal(f.requests.length, 3, 'one request per completed Leader/Auditor turn');
    for (const { raw } of f.requests) {
      const body = JSON.parse(raw);
      assert.equal(body.model, model);
      assert.ok(Array.isArray(body.messages));
      assert.doesNotMatch(raw, /private-sentinel|<private>|tool-(?:output|argument)-sentinel|file-content-sentinel|worker-reply|super-reply/);
      assertNoFixtureKey('executor request', raw);
    }
    const [first, second, third] = f.requests.map(req => req.raw);
    for (const text of ['leader-delivery', 'leader-reply', 'visible-after-close', 'decision-sentinel', 'GATE-SENTINEL', 'read_file']) {
      assert.ok(first.includes(text), `missing current-turn signal: ${text}`);
    }
    assert.match(second, /auditor-delivery.*auditor-reply/s);
    assert.match(third, /fresh-delivery.*fresh-reply/s);
    assert.doesNotMatch(third, /leader-delivery|leader-reply|auditor-delivery|auditor-reply/);
    assert.equal(f.addresses.length, 3, 'each turn invokes exactly one executor');
    assertNoFixtureKey('reported diagnostics', f.logs);
  });
}

test('R3B extractor only forwards inbox bodies from allowlisted sources', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Review the fixture.');
  const auditor = await f.spawn('auditor', 'Coordinate the fixture.');
  const superAddr = await f.spawn('super', 'Observe the fixture.');
  const reviewer = await f.spawn('reviewer', 'Retired role fixture.');
  const worker = await f.spawn('worker', 'Run the fixture.', leader);
  await f.finish(leader, 'Leader ready.');
  await f.finish(worker, 'Worker private activity one.');
  await f.finish(worker, 'Worker private activity two.');
  const examples = [
    [reviewer, { }, false], [worker, { }, false], [leader, { waveBatch: true }, false],
    [auditor, { replyKey: 'fixture-reply', replyTo: 'fixture-source' }, false],
    [undefined, { }, true], [superAddr, { }, true], [auditor, { }, true], [leader, { }, true],
  ];
  const deliveries = [];
  for (const [i, [sender, metadata, allowed]] of examples.entries()) {
    const sentinel = 'source-marker-' + i;
    const text = allowed ? `${sentinel} ${fixtureMarker}` : sentinel;
    const { id } = await f.daemon.handle('send', { target: leader, text, metadata }, sender);
    const count = f.requests.length;
    const reply = 'Completed inbox test ' + i;
    await f.finish(leader, reply);
    assert.equal(f.requests.length, count + 1);
    const request = f.requests.at(-1);
    const input = extractorRequestInput(request);
    assert.equal(input.reply, reply);
    deliveries.push({ id, text, allowed, input, reply, sentinel, raw: request.raw });
  }
  const count = f.requests.length;
  await completeStageGate(f, leader, 'INBOX-ALLOWLIST');
  assert.equal(f.requests.length, count + 1);
  const withheld = new Set();
  function check(received, delivery) {
    const text = received.find(({ source }) => source.id === delivery.id)?.text;
    if (delivery.allowed) assert.equal(text, delivery.text.replace(fixtureMarker, '[REDACTED]'));
    else {
      assert.ok(text?.trim());
      withheld.add(text);
    }
  }
  for (const delivery of deliveries) check(delivery.input.received, delivery);
  for (const { workerSummaries, history } of Object.values(r3bStageInputs(f, runner))) {
    assert.equal(workerSummaries.filter(({ addr }) => addr === worker).length, 2);
    for (const delivery of deliveries) {
      const turn = history.find(({ reply }) => reply === delivery.reply);
      assert.ok(turn);
      check(turn.received, delivery);
    }
  }
  const serialized = JSON.stringify([deliveries.map(({ raw }) => raw), r3bStageInputs(f, runner)]);
  for (const delivery of deliveries.filter(x => !x.allowed)) assert.ok(!serialized.includes(delivery.sentinel));
  assert.equal(withheld.size, 1);
  assertNoFixtureKey('all extractor inputs', serialized);
});

test('R3B extractor excludes raw red escalation evidence from outbound requests', async t => {
  const f = fixture(t);
  const runner = simulatedStage(t, f.root);
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Start the escalation fixture.');
  const text = 'RAW_ESCALATION_EVIDENCE_SENTINEL';
  f.event({ type: 'red-escalation', addr: leader, text });
  const reply = 'Escalation fixture complete.';
  await f.finish(leader, reply);
  assert.equal(f.requests.length, 1);
  const perTurn = extractorRequestInput(f.requests[0]);
  assert.equal(perTurn.reply, reply);
  assert.ok(perTurn.events.some(event => event.text === '[Escalation evidence withheld]'));
  await completeStageGate(f, leader, 'ESCALATION-BATCH');
  assert.equal(f.requests.length, 2);
  for (const stage of Object.values(r3bStageInputs(f, runner))) {
    assert.ok(stage.history.some(turn => turn.reply === reply));
    assert.ok(stage.events.some(event => event.text === '[Escalation evidence withheld]'));
  }
  assert.ok(!JSON.stringify([f.requests.map(({ raw }) => raw), r3bStageInputs(f, runner)]).includes(text));
});

for (const outcome of [
  { failure: 'provider-http', status: 401 },
  { failure: 'provider-http', status: 429 },
  { failure: 'provider-http', status: 503 },
  { failure: 'provider-request' },
  { failure: 'provider-output' },
]) {
  const contentFailure = outcome.failure === 'provider-output';
  test(`invariant [retry] stage executor ${outcome.status ?? outcome.failure} ${contentFailure ? 'dead-letters' : 'retains'} the batch`, async t => {
    const observed = [];
    const f = fixture(t, { runStage(input) {
      observed.push(input.history.map(turn => turn.reply));
      if (outcome.failure === 'provider-request') throw new Error('Fixture connection reset');
      return outcome;
    } });
    seedLegacyStageMemory(f.project);
    const leader = await f.spawn('leader', 'Prepare the retry fixture.');
    const reply = 'One stage batch remains pending until handled.';
    await f.finish(leader, reply);
    const attempts = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      f.advance(1000);
      await completeStageGate(f, leader, 'RETRY-BATCH-' + attempt);
      assert.equal(observed.length, attempt);
      assert.deepEqual(observed.at(-1), [reply]);
      const { stageFailure, stageAt, stageTurns, diagnostics } = readExtractorState(f.project);
      attempts.push({ failures: stageFailure?.count ?? 0, advanced: stageAt !== undefined,
        stagedTurns: Object.keys(stageTurns ?? {}).length, discarded: diagnostics.stageSkippedBatches ?? 0 });
    }
    const discarded = Number(contentFailure);
    assert.deepEqual(attempts, [
      { failures: discarded, advanced: false, stagedTurns: 0, discarded: 0 },
      { failures: 2 * discarded, advanced: false, stagedTurns: 0, discarded: 0 },
      { failures: 0, advanced: contentFailure, stagedTurns: discarded, discarded },
    ]);
    assert.equal(f.status().memoryExtractor.diagnostics.stageSkippedBatches ?? 0, discarded);
  });
}

test('5f module metrics count extractor usage and unreviewed proposals across reopening', async t => {
  const f = fixture(t);
  const first = await f.spawn('leader', 'Prepare the first review.');
  await f.finish(first, 'Document the durable release policy.');
  f.advance(1000);
  const second = await f.spawn('leader', 'Prepare the follow-up review.');
  await f.finish(second, 'Verify the signature before publication.');
  await f.restart();
  const { calls, tokens, proposalPassRate } = f.cost().memoryExtractor;
  assert.deepEqual({ calls, tokens, proposalPassRate, requests: f.requests.length },
    { calls: 2, tokens: 40, proposalPassRate: null, requests: 2 });
});

test('invariant [retry] an unavailable stage executor retains the window for the next boundary', async t => {
  const sent = [];
  let ready = false;
  const f = fixture(t, { runStage(input) {
    if (!ready) return { failure: 'stage-provider' };
    sent.push(input);
    return [];
  } });
  seedLegacyStageMemory(f.project);
  const leader = await f.spawn('leader', 'Prepare the stage history.');
  await f.finish(leader, 'Keep this stage history pending.');
  const first = await completeStageGate(f, leader, 'UNAVAILABLE-STAGE');
  assert.equal(sent.length, 0);
  assert.equal(readExtractorState(f.project).boundaries[first], undefined);
  await f.restart();
  assert.equal(sent.length, 0);
  ready = true;
  f.advance(1000);
  await completeStageGate(f, leader, 'AVAILABLE-STAGE');
  assert.deepEqual(sent.flatMap(({ history }) => history.map(({ reply }) => reply)), ['Keep this stage history pending.']);
});

test('pilot trims an oversized recorded turn before one metered extraction', async t => {
  const f = fixture(t, { config: { limits: { maxInputBytes: 5200, maxInputTokens: 2000, maxOutputTokens: 512 } } });
  const leader = await f.spawn('leader', '保留用户目标 ' + '界'.repeat(2400));
  await f.finish(leader, '已确定两个候选 ' + '结'.repeat(1800));
  assert.equal(f.requests.length, 1);
  assert.ok(Buffer.byteLength(f.requests[0].raw) + 32 <= 2000);
  assert.equal(JSON.parse(f.requests[0].raw).max_tokens, 512);
  assert.match(f.requests[0].raw, /保留用户目标/);
  assert.match(f.requests[0].raw, /已确定两个候选/);
  assert.equal(f.cost().memoryExtractor.calls, 1);
  assert.ok(f.cost().memoryExtractor.tokens > 0);
});
