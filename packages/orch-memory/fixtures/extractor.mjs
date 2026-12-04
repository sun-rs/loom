import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemory } from '../index.mjs';
import { classifySensitive } from '../lib/classifier.mjs';
import { indexSubstantiveRatio } from '../memory/index-row.mjs';
import { createProjectLibrary } from '../memory/project.mjs';
import { extractorMetrics } from '../organizer/memory-extractor-state.mjs';

export const fixtureMarker = 'synthetic-test-value';
export const model = 'fixture-extractor';
export const turnUsage = { input: 13, output: 7 };
const activeFixtures = new Map();
export const simulatedStage = (_, root) => activeFixtures.get(root).stage;
export const activeItems = project => library(project).activeItems();
export const searchMemory = (project, query) => library(project).searchMemory(query);
export const writeMemory = (project, item) => library(project).writeMemory(item);

function library(project) {
  return createProjectLibrary({ storageDir: join(project, 'legacy'), evidence: { root: project,
    hasSource: path => ['.project/inbox/state.json', '.project/loomd/notifications.json'].includes(path) },
    now: activeFixtures.get(join(project, '..')).now });
}

export function fixture(t, { config = {}, runStage, statusFor = () => 200, proposals = () => [],
  usage = turnUsage, beforeResponse, networkError = false, arrayResult = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-memory-organizer-'));
  const project = join(root, 'project');
  const runtime = join(project, '.project');
  const prompts = [];
  const messages = [];
  const events = [];
  const sessions = new Map();
  const requests = [];
  const addresses = [];
  const logs = [];
  const reports = [];
  const stageInputs = [];
  let clock = Date.UTC(2026, 10, 26, 12);
  const now = () => clock;
  activeFixtures.set(root, { now, stage: { exchange() {
    if (!stageInputs.length) throw Object.assign(new Error('No callback invocation'), { code: 'ENOENT' });
    return { input: stageInputs.at(-1) };
  } } });
  t.after(() => {
    activeFixtures.delete(root);
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(project, 'fixture.txt'), 'file-content-sentinel');

  function sensitive(text) {
    const result = classifySensitive(text);
    for (const match of text.matchAll(new RegExp(fixtureMarker, 'gu'))) {
      result.spans.push({ start: match.index, end: match.index + fixtureMarker.length });
    }
    return result;
  }

  async function run({ messages, maxTokens, model }, stage) {
    addresses.push(stage ? 'stage' : 'turn');
    if (networkError) throw new Error('Simulated connection reset ' + fixtureMarker);
    const request = { model, messages, max_tokens: maxTokens };
    const raw = JSON.stringify(request);
    const status = statusFor(requests.length + 1);
    const values = proposals(requests.length + 1);
    const responseBody = status === 200 ? JSON.stringify({ proposals: values }) : fixtureMarker;
    requests.push({ raw, status, responseBody });
    const counts = typeof usage === 'function' ? usage(request, requests.length) : usage;
    if (beforeResponse) await beforeResponse(request);
    if (status !== 200) return { failure: 'provider-http', status };
    if (arrayResult) return values;
    return { proposals: values, inputTokens: counts.input, tokens: counts.input + counts.output };
  }

  const make = () => createMemory({
    project, storageDir: project, now, sensitive, evidence: { root: project },
    extractors: {
      turn: request => run(request, false),
      stage: request => {
        stageInputs.push(request.input);
        return runStage ? runStage(request.input) : run(request, true);
      },
    },
    report: detail => logs.push(detail),
    enqueueReview(id, text, routedTo) {
      const user = [...sessions.values()].find(row => row.role === 'super');
      if (!user || routedTo === user.addr) return;
      sendMessage(user.addr, text, { memoryReview: id });
      return user.addr;
    },
  });
  let memory = make();

  async function tick() {
    await memory.extract({ rows: [...sessions.values()], messages, events, config: { model, ...config },
      ledger: readFixture('rulings.md'), readTurns: row => row.turns });
  }

  function readFixture(path) {
    try { return readFileSync(join(runtime, path), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  function sendMessage(addr, text, options = {}) {
    const row = sessions.get(addr);
    assert.ok(row, 'fixture session exists');
    const { sender, startup, ...metadata } = options;
    const id = randomUUID();
    const message = { id, target: { addr }, text: startup ? '## Context\n\n## Startup request\n' + text : text,
      ...(startup && { startup }), ...(sender ? { from: { addr: sender } } : { superPriority: true }), ...metadata };
    messages.push(message);
    row.pending.push(message);
    prompts.push({ addr, input: `[loom:${id}]\n${message.text}` });
    return { id };
  }

  async function spawn(role, prompt, caller, { task = 'FIXTURE' } = {}) {
    const addr = randomUUID();
    const row = { addr, sessionId: randomUUID(), role, project, task, pending: [], turns: [],
      binding: { sessionId: addr, role, principal: role, project, cardId: role === 'worker' ? task : null } };
    sessions.set(addr, row);
    sendMessage(addr, prompt, { sender: caller, startup: true });
    await tick();
    return addr;
  }

  function finishTurn(addr, reply, { tools = false } = {}) {
    const row = sessions.get(addr);
    assert.ok(row, 'fixture session exists');
    const deliveryIds = row.pending.splice(0).map(message => message.id);
    const id = randomUUID();
    row.turns.push({ index: row.turns.length + 1, tools: tools ? [{ tool: 'file', name: 'read_file' }] : [],
      turn: { id, status: 'completed', reply, startedAt: clock, endedAt: clock, deliveryIds } });
    return id;
  }

  function read(path) {
    if (path === '.project/inbox/state.json') return JSON.stringify({ messages });
    if (path === '.project/loomd/notifications.json') return JSON.stringify(events);
    return readFileSync(join(project, path.replace(/^\.project\/memory\//u, 'legacy/')), 'utf8');
  }

  async function handle(command, args, addr) {
    const binding = sessions.get(addr)?.binding;
    if (command === 'state') return { active: sessions.has(args.target) };
    if (command === 'send') return sendMessage(args.target, args.text, { sender: addr, ...args.metadata });
    if (command === 'notifications') {
      const type = args.gateComplete ? 'gate-completed' : args.phase ? 'project-completed' : 'needs-decision';
      const event = { id: randomUUID(), type, at: clock, project, addr,
        text: args.gateComplete ?? args.complete ?? args.decision, gate: args.gateComplete, phase: args.phase };
      events.push(event);
      return { notifications: events };
    }
    if (command === 'gate-pack') {
      const auditor = [...sessions.values()].find(row => row.role === 'auditor');
      const actor = auditor?.binding ?? { ...binding, role: 'auditor' };
      const { proposals } = await memory.proposals(actor, { decision: 'list' });
      const path = join(root, args.gate + '.md');
      writeFileSync(path, JSON.stringify(proposals));
      const deliveryId = auditor && sendMessage(auditor.addr, args.gate, { gatePacket: true }).id;
      return { path, fullPath: path, deliveryId };
    }
    if (command === 'memory-review') return memory.proposals(binding, { ...args, strictScope: true });
    if (command === 'memory-index') return memory.index(binding, { project: null });
    if (command === 'memory-show') return memory.get(binding, args.id);
    if (command === 'mem') {
      if (args.action === 'write') return memory.write(binding, args);
      if (args.action === 'show') return memory.get(binding, args.target);
      if (args.action === 'search') return memory.search(binding, args.target);
    }
    throw new Error('Unknown fixture operation ' + command);
  }

  function metrics() {
    const memoryExtractor = extractorMetrics(project, now());
    const entries = JSON.parse(readFixture('../memory-v1.json') ?? '{}').entries ?? [];
    return { memoryExtractor, memoryPilot: { proposalPassRate: memoryExtractor.proposalPassRate,
      diagnostics: memoryExtractor.diagnostics, indexSubstantiveRatio: indexSubstantiveRatio(entries, project) } };
  }

  return { root, project, requests, addresses, logs, reports, prompts, tick, spawn, read, finishTurn,
    daemon: { tick, handle }, cost: metrics, status: metrics,
    advance: (ms = 86_400_000) => { clock += ms; },
    event(fields) { events.push({ id: randomUUID(), at: clock, project, ...fields }); },
    async finish(addr, reply, options) { const id = finishTurn(addr, reply, options); await tick(); return id; },
    async send(addr, text) { const result = sendMessage(addr, text); await tick(); return result; },
    async restart() { memory = make(); await tick(); },
  };
}
