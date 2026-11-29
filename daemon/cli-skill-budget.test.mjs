import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mkdtempSync } from '../fixtures/test-process.mjs';
import { deliveryId } from '../inbox/message.mjs';
import { roleCore } from '../lib/role-skill.mjs';
import { estimateTokens } from '../lib/token-budget.mjs';
import { createSupervisor } from './supervisor.mjs';

// f17cdf64, including the shared rules as assembled for injection by roleCore.
// The design estimates a reduction of 300–500 tokens for each core.
const before = {
  worker: { bytes: 2991, tokens: 1059, commands: 2 },
  leader: { bytes: 3238, tokens: 1153, commands: 8 },
  auditor: { bytes: 4144, tokens: 1499, commands: 7 },
  super: { bytes: 3345, tokens: 1209, commands: 10 },
};

for (const [role, baseline] of Object.entries(before)) {
  test(`${role} injected core shrinks from its byte and token baseline and stays within budget`, () => {
    const core = roleCore(role);
    const after = { bytes: Buffer.byteLength(core), tokens: estimateTokens(core) };
    const comparison = JSON.stringify({ before: { bytes: baseline.bytes, tokens: baseline.tokens }, after });
    assert.ok(after.tokens <= baseline.tokens - 300, comparison);
    assert.ok(after.bytes < baseline.bytes, comparison);
  });
}

const newCommands = {
  worker: ['card check', 'card handoff'],
  leader: ['send', 'card start', 'card show', 'card resume', 'card reassign', 'gate pack', 'gate escalate', 'todo'],
  auditor: ['send', 'card show', 'gate show', 'gate pass', 'gate reject', 'gate finding', 'todo'],
  super: ['send', 'project up', 'project recover', 'role resume', 'todo'],
};

function taughtCommands(core, role) {
  const guide = core.split(`# ${role[0].toUpperCase() + role.slice(1)}\n`)[1];
  const usages = Array.from(guide.matchAll(/\x60(?:loom|"\$LOOM_BIN") ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g));
  const grouped = new Set(['admin', 'card', 'gate', 'grant', 'mem', 'project', 'role', 'rule', 'todo']);
  return new Set(usages.map(([, group, action]) => grouped.has(group) && action ? group + ' ' + action : group));
}

for (const [role, expected] of Object.entries(newCommands)) {
  test(`${role} core teaches the new minimum command set`, () => {
    const core = roleCore(role);
    assert.doesNotMatch(core,
      /(?:\bloom|"\$LOOM_BIN") (?:worker-check|worker-handoff|spawn|assign|notifications|audit-findings|rotate|rotation-policy|hist|senior-tool|recover)\b/);
    const commands = taughtCommands(core, role);
    assert.deepEqual([...commands].filter(command => expected.includes(command)).sort(), expected.toSorted());
    assert.equal(commands.size, before[role].commands);
  });
}

test('invariant egress CLI guidance rides existing deliveries with zero extra model submissions or external notifications', async t => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'lc-skill-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, '.project', 'loomd'), { recursive: true });
  writeFileSync(join(project, '.project', 'policy.json'), '{}');
  const prompts = [];
  const external = [];
  const daemon = createSupervisor(project, {
    report: () => {},
    externalNotification: async (...args) => external.push(args),
    sessionOptions: {
      async open() {
        const id = randomUUID();
        const transcript = join(project, id + '.jsonl');
        writeFileSync(transcript, '');
        let observer;
        let seq = 0;
        return {
          id, records: () => [], status: () => ({ value: { kind: 'idle' } }),
          nativeSessionFile: async () => transcript,
          events(notify) { observer = notify; return () => { observer = undefined; }; },
          async dispose() {},
          async prompt(input) {
            prompts.push(input);
            const requestId = randomUUID();
            const emit = (kind, fields) => observer?.({
              kind, ...fields, seq: seq++, spanId: requestId, agentPath: [], sessionId: id, receivedAt: Date.now(),
            });
            emit('turn_started', { requestId, input });
            emit('turn_active', { inputId: deliveryId(input) });
            emit('turn_ended', { inputId: deliveryId(input), outcome: { kind: 'completed' } });
            return { kind: 'accepted', requestId, seq: seq - 1 };
          },
        };
      },
    },
  });
  t.after(daemon.shutdown);
  const prompt = 'Start the fixture';
  const { session, deliveryId: startup } = await daemon.handle('spawn', {
    role: 'leader', cwd: project, project, cli: 'codex', model: 'fixture', effort: 'high', mode: 'headless', prompt,
  }, undefined, { external: true });
  await daemon.tick();
  await daemon.tick();
  assert.deepEqual(prompts.map(deliveryId), [startup]);
  assert.equal(prompts[0].split(roleCore('leader')).length - 1, 1);
  const request = 'Review the fixture';
  const { id } = await daemon.handle('send', { target: session.addr, mode: 'queue', text: request },
    undefined, { external: true });
  await daemon.tick();
  await daemon.tick();
  assert.deepEqual(prompts.map(deliveryId), [startup, id]);
  assert.ok(prompts[1].includes(request));
  assert.deepEqual(external, []);
});
