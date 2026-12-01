import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mkdtempSync } from '../fixtures/test-process.mjs';
import { legacySpelling } from '../cli/surface.mjs';
import { deliveryId } from '../inbox/message.mjs';
import { coreByteLimits, coreTokenLimits, roleCore, skillRoot } from '../lib/role-skill.mjs';
import { estimateTokens } from '../lib/agent-memory/lib/token-budget.mjs';
import { createSupervisor } from './supervisor.mjs';

for (const [role, bytes] of Object.entries(coreByteLimits)) {
  test(`${role} injected core stays within its byte and token budget`, () => {
    const core = roleCore(role);
    const actual = { bytes: Buffer.byteLength(core), tokens: estimateTokens(core) };
    const limit = { bytes, tokens: coreTokenLimits[role] };
    const comparison = JSON.stringify({ actual, limit });
    assert.ok(actual.tokens <= limit.tokens, comparison);
    assert.ok(actual.bytes <= limit.bytes, comparison);
  });
}

// The former role-guide commands stay discoverable by role alongside the transition commands.
const newCommands = {
  worker: ['card check', 'card handoff'],
  leader: ['card start', 'log', 'status', 'send', 'gate escalate', 'mem search',
    'todo add', 'todo', 'gate pack', 'card resume', 'card keep', 'card release', 'card reassign', 'grant host', 'gate pass'],
  auditor: ['log', 'gate finding', 'send', 'status', 'mem search', 'role mark', 'grant tool', 'grant host'],
  super: ['admin daemon', 'role spawn', 'todo', 'internal notifications', 'send', 'todo add',
    'up', 'project recover', 'project up', 'role resume'],
};

function taughtCommands(guide) {
  const usages = guide.matchAll(/`(?:(?:LOOM_EXTERNAL_SUPER=1 )?loom |"\$LOOM_BIN" )([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g);
  const grouped = new Set(['admin', 'card', 'gate', 'grant', 'internal', 'mem', 'project', 'role', 'rule', 'todo']);
  return new Set(Array.from(usages, ([, group, action]) => grouped.has(group) && action ? group + ' ' + action : group));
}

const quickref = readFileSync(join(skillRoot, 'references/role-quickref.md'), 'utf8');
const sections = Object.fromEntries(Array.from(quickref.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm),
  ([, title, guide]) => [title.toLowerCase(), guide]));

for (const [role, expected] of Object.entries(newCommands)) {
  test(`${role} finds the migrated baseline commands in the quick reference`, () => {
    assert.match(roleCore(role), /references\/role-quickref\.md/);
    assert.deepEqual(taughtCommands(sections['共用']), new Set(['todo add', 'todo']));
    assert.deepEqual(taughtCommands(sections[role]), new Set(expected));
    const invocations = quickref.matchAll(/`(?:LOOM_EXTERNAL_SUPER=1 loom |loom |"\$LOOM_BIN" )([^`]+)`/g);
    assert.deepEqual(Array.from(invocations, ([, args]) => legacySpelling(args.split(/\s+/))).filter(Boolean), []);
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
