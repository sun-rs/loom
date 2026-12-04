import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { OrchestrationDb } from '../../orch-core/dist/index.js';
import { startResearch } from '../src/research.mjs';
import { command, researchRoles, waitFor } from './fixtures/research-replay/roles.mjs';
import { scriptedTerminal } from './fixtures/research-replay/terminal.mjs';

const replayOptions = { timeout: 55_000, skip: process.platform !== 'darwin' };
test('research composition replays receipts, gate, recall and unattended stop', replayOptions, t => replay(t));
test('project defaults deliver the research goal through a protected Sol high hosted Leader', replayOptions, t => replay(t, true));
test('all-Codex research opens distinct hosted Leader and Auditor threads without agy', replayOptions, t => replay(t, 'both'));

async function replay(t, hosted = false) {
  const root = realpathSync(mkdtempSync('/tmp/loom-e2e-'));
  const originalUmask = process.umask(), originalExit = process.exitCode;
  let core;
  const pilotProject = fileURLToPath(new URL('../../../scripts/pilot/project.json', import.meta.url));
  const environment = { HOME: join(root, 'home'), PILOT_PROJECT_CONFIG: hosted === true ? pilotProject : join(root, 'project.json'),
    MOCK_AUTO_COMPLETE: 'yes', PILOT_AGY_USED: '0', PILOT_CODEX_USED: '0', PILOT_DEADLINE: 'Infinity' };
  const previous = Object.keys(environment).map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    core?.close();
    process.umask(originalUmask);
    process.exitCode = originalExit;
    rmSync(root, { recursive: true, force: true });
  });
  Object.assign(process.env, environment);
  mkdirSync(environment.HOME);
  const target = join(root, 'target'), workspace = join(root, 'workspace'), project = 'fixture-research';
  mkdirSync(target);
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: target, env: {}, encoding: 'utf8' }).trim();
  git('init', '-q', '--template=', '--initial-branch=fixture');
  writeFileSync(join(target, 'rows.txt'), 'alpha\nbeta\ngamma\n');
  git('add', 'rows.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture rows');
  const base = git('rev-parse', 'HEAD'), observe = { errors: [] };
  const config = environment.PILOT_PROJECT_CONFIG, codex = join(root, 'fixture-codex');
  const settings = join(root, 'settings.json'), agyExecutable = join(root, 'fixture-agy');
  writeFileSync(settings, '{}');
  writeFileSync(agyExecutable, `#!/bin/sh
set -eu
hooks=$(/usr/bin/readlink "$GEMINI_HOME/config/hooks.json")
test -s "$hooks"
dir=$(/usr/bin/dirname "$(/usr/bin/dirname "$(/usr/bin/dirname "$hooks")")")
printf '{}' | CUBE_HOOK_EVENT=SessionStart /bin/sh "$dir/hook.sh"
printf '%s\\n' "$hooks"
`, { mode: 0o700 });
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const worker = fileURLToPath(new URL('./fixtures/research-replay/worker.mjs', import.meta.url));
  const backend = fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
  writeFileSync(codex, `#!/bin/sh
if [ "$1" = --version ]; then echo 'codex 0.173.0'; exit; fi
if [ "$2" = --listen ]; then exec ${quote(process.execPath)} ${quote(backend)} "$@"; fi
exec ${quote(process.execPath)} ${quote(worker)} "$@"
`, { mode: 0o700 });
  if (!hosted) writeFileSync(config, JSON.stringify({ leader: { permissionMode: 'native' }, auditor: { permissionMode: 'native' } }));
  if (hosted === 'both') writeFileSync(config, JSON.stringify({ leader: { runtime: 'codex-hosted', effort: 'high' },
    auditor: { runtime: 'codex-hosted', effort: 'medium' } }));
  const terminal = scriptedTerminal(t, { observe, core: () => core, turn: researchRoles({ workspace, target, base, observe }) });
  const read = file => readFileSync(join(workspace, '.pilot', file), 'utf8');
  const proxy = new URL('../../../scripts/pilot/codex-proxy.mjs', import.meta.url);
  const running = startResearch({ showTabs: false, defaultProjectConfig: config, codex, proxy,
    ...(hosted === 'both' ? {} : { settings, agyExecutable, agyModel: 'fixture-agy' }),
    project, target, workspace, gateTaskId: 'REVIEW', goal: 'Check the fixture row count.', codexModel: 'gpt-6.2-sol',
    createMemoryProvider: () => ({ model: 'fixture', extract: async () => ({ proposals: [], tokens: 1 }) }),
    limits: { wallMs: hosted ? 10_000 : 30_000, agy: 20, codex: 12, memoryCalls: 8, memoryTokens: 24_000, passGraceMs: 6000, refreshMs: 100 },
  }, terminal.adapter);
  if (hosted) {
    const readEvents = () => existsSync(join(workspace, '.pilot', 'events.jsonl')) ? read('events.jsonl').trim().split('\n').map(JSON.parse) : [];
    try {
      await waitFor(() => readEvents().some(event => event.label === 'orch.turn.completed' && event.id === 'pilot-user-goal'),
        'Hosted Leader did not complete the goal prompt', 8000);
      assert.equal((await command(join(workspace, '.pilot', 'rpc-leader'), 'role', 'rotate', 'self')).status, 'scheduled');
    } finally { await running; }
    const events = readEvents();
    assert.deepEqual(events.filter(event => event.label === 'app.error'), []);
    const leaders = events.filter(event => event.label === 'role.ready' && event.role === 'leader');
    assert.deepEqual(leaders.map(event => event.key.runtime), ['codex-hosted', 'codex-hosted']);
    assert.notEqual(leaders[0].key.nativeId, leaders[1].key.nativeId);
    const auditor = events.find(event => event.label === 'role.ready' && event.role === 'auditor');
    assert.equal(auditor?.key.runtime, hosted === 'both' ? 'codex-hosted' : 'tui');
    assert.ok(leaders.every(event => event.key.nativeId !== auditor.key.nativeId));
    assert.ok(events.some(event => event.label === 'orch.turn.completed' && event.id === 'pilot-leader-recall:' + leaders[1].key.nativeId));
    assert.equal(terminal.hooks.size, hosted === 'both' ? 0 : 1);
    return;
  }
  try {
    core = new OrchestrationDb(join(workspace, '.pilot', 'orch.sqlite'));
    const recall = await waitFor(() => {
      if (observe.errors.length) throw observe.errors[0];
      return observe.recall && core.events.read().some(event => event.type === 'turn.completed' && event.objectId === observe.recall.id) && observe.recall;
    }, 'Leader did not complete startup recall', 24_000);
    assert.match(JSON.stringify(recall.usage), /Google\/leader/);
    assert.match(JSON.stringify(recall.usage), /Google\/auditor/);
    assert.match(JSON.stringify(recall.usage), /OpenAI\/worker/);
    const runId = core.getMessageById('pilot-user-goal').run_id;
    core.transaction(() => {
      for (const id of ['fixture-draft', 'fixture-queued']) core.insertMessage({ id, runId, from: 'fixture-service', to: `run:${runId}`,
        type: 'status', subject: id, body: 'Delivery fault probe' });
    });
  } catch (error) {
    await running;
    assert.fail(`${error.stack}\n${read('events.jsonl')}`);
  }
  await running;
  const events = read('events.jsonl').trim().split('\n').map(JSON.parse);
  const final = JSON.parse(read('final.json'));
  const withLabel = label => events.filter(event => event.label === label);
  const one = (label, id) => {
    const matches = withLabel(label).filter(event => id === undefined || event.id === id);
    assert.equal(matches.length, 1, `${label} ${id ?? ''}`);
    return events.indexOf(matches[0]);
  };
  const received = id => {
    const order = ['mail.queued', 'mail.accepted', 'mail.received', 'turn.started', 'turn.completed'].map(label => one('orch.' + label, id));
    assert.deepEqual(order, order.toSorted((a, b) => a - b), id);
  };
  received('pilot-user-goal');
  for (const id of ['EVIDENCE', 'SYNTHESIS', 'AUDIT']) {
    const task = final.tasks.find(task => task.id === id);
    assert.equal(task.card.closeReason, 'accepted');
    assert.match(task.result, new RegExp(`^DONE ${id}\\n`));
    one('card.start', id);
    assert.ok(one('card.check', id) < one('card.report', id) && one('card.report', id) < one('card.accept', id));
    for (const label of ['dispatch.claimed', 'dispatch.started', 'dispatch.settled']) one('orch.' + label, task.dispatch.id);
    received(withLabel('orch.mail.queued').find(event => event.id.startsWith(`pilot-receipt:${task.dispatch.id}:`)).id);
    assert.equal(final.usage.turns.filter(turn => turn.role === 'worker' && turn.slot === id).length, 1, `${id} was reawakened`);
    assert.equal(withLabel('turn.admitted').filter(event => event.slot === id).length, 1, `${id} admitted another prompt`);
  }
  const gate = withLabel('orch.gate.opened')[0].id;
  received(gate);
  received('pilot-gate-result:' + gate);
  received(observe.recall.id);
  assert.ok(one('card.accept', 'SYNTHESIS') < one('orch.gate.opened', gate));
  assert.ok(one('card.accept', 'AUDIT') < one('gate.pass'));
  one('orch.gate.resolved', gate);
  one('app.stop');
  assert.equal(withLabel('app.stop')[0].reason, 'Auditor gate passed');
  assert.equal(final.usage.byVendor.find(row => row.vendor === 'OpenAI' && row.role === 'worker').requests, 3);
  assert.deepEqual([observe.approval.bytes, observe.approval.read, observe.approval.deliveredAt], [0, 0, null]);
  assert.match(observe.approval.decision.text, /Fixture harmless command/);
  assert.equal(withLabel('oa.reminder').filter(event => event.id === observe.approval.decision.id && event.type === 'closed').length, 1);
  assert.equal(final.info.decisions.count, 0);
  one('orch.mail.stalled', 'fixture-draft');
  assert.ok(observe.draft.paste.written > 0 && observe.draft.submit.written === 0 && observe.draft.draft);
  assert.equal(withLabel('orch.mail.accepted').some(event => ['fixture-draft', 'fixture-queued'].includes(event.id)), false);
  assert.equal(core.getMessageById('fixture-queued').delivered_at, null);
  assert.equal([...terminal.hosts.values()].filter(host => host.role === 'leader').length, 2);
  assert.equal(new Set(terminal.hooks.values()).size, 3);
  assert.equal([...terminal.hosts.values()].reduce((count, host) => count + host.writes.filter(write => write.kind === 'submit').length, 0), 7);
  const firstReports = withLabel('oa.incident.super');
  assert.equal(firstReports.filter(event => event.kind === 'delivery-failed').length, 1);
  for (const kind of new Set(firstReports.map(event => event.kind))) assert.equal(firstReports.filter(event => event.kind === kind).length, 1);
  assert.deepEqual([...observe.errors, ...withLabel('app.error'), ...withLabel('user.proxy'), ...withLabel('herdr.tab')], []);
  assert.ok(withLabel('target.git-check').length);
  assert.ok(withLabel('target.git-check').every(row => row.clean && row.baseUnchanged));
}
