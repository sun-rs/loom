import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemory } from '../index.mjs';
import { validateMemoryCommand, validateProposalCommand } from '../lib/commands.mjs';
import { deliveryMemoryReminder, memoryStartupPrompt } from '../memory/prompts.mjs';
import { renderMemoryDelta } from '../memory/delta.mjs';
import { createProjectLibrary } from '../memory/project.mjs';
import { extractorMetrics, extractorStatePath, readExtractorState } from '../organizer/memory-extractor-state.mjs';

export const initialTime = Date.parse('2026-11-26T12:00:00Z');
export const syntheticSecret = 'SYNTHETIC_MEMORY_SECRET';
export const classifySensitive = text => ({
  reliable: true,
  spans: [...text.matchAll(new RegExp(syntheticSecret, 'g'))]
    .map(({ index }) => ({ start: index, end: index + syntheticSecret.length })),
});
export const draft = (title, fields = {}) => ({
  kind: 'ruling', layer: 'shared', title, body: 'Verify the signed release manifest.',
  checkedAt: new Date(initialTime).toISOString(), source: { path: 'proof.txt' }, ...fields,
});

export function activeItems(project) {
  return createProjectLibrary({ storageDir: join(project, 'legacy'), evidence: { root: project,
    hasSource: path => ['.project/inbox/state.json', '.project/loomd/notifications.json'].includes(path) },
  }).activeItems();
}

export function fixture(t, { proposals = [], classifySensitive: sensitive = classifySensitive,
  now = () => initialTime, receiptTtlMs, allocateId, statePath } = {}) {
  const project = mkdtempSync(join(tmpdir(), 'agent-memory-wiring-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const storageDir = statePath ? dirname(statePath) : project;
  const sessions = new Map();
  const opens = [];
  const prompts = [];
  const launchIndexes = new Map();
  const write = (path, body) => {
    const target = join(project, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  };
  const read = path => readFileSync(join(project, path), 'utf8');
  write('proof.txt', 'Signed manifest fixture\n');
  if (proposals.length) {
    writeFileSync(extractorStatePath(storageDir), JSON.stringify({ ...readExtractorState(storageDir),
      proposals: Object.fromEntries(proposals.map(proposal => [proposal.id, proposal])),
    }));
  }
  const snapshot = () => {
    try { return JSON.parse(readFileSync(join(storageDir, 'memory-v1.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const readRaw = addr => [...sessions.values()].filter(row => !addr || row.addr === addr)
    .flatMap(row => row.turns.map(({ turn }) => ({
      id: turn.id, body: turn.reply, title: 'Fixture turn', project, layer: 'shared', role: row.role,
      cardId: row.task, sessionId: row.addr,
    })));
  const start = () => createMemory({ storageDir, project, sensitive, now, receiptTtlMs, allocateId,
    evidence: { root: project }, readRaw });
  let memory = start();

  async function tick() {
    let ledger;
    try { ledger = read('rulings.md'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await memory.extract({ rows: [...sessions.values()], ledger, readTurns: row => row.turns });
  }

  async function send(target, body, { startup = false, fromUser = false, gateRejection = false } = {}) {
    const row = sessions.get(target);
    const id = randomUUID();
    const delta = startup ? { rows: [] } : await memory.recall(row.binding, { mode: 'delta', cursor: row.cursor });
    if (delta.endCursor !== undefined) row.cursor = delta.endCursor;
    const reminder = deliveryMemoryReminder({ role: row.role, text: body, fromUser, gateRejection });
    const text = [body, reminder, delta.rows.length && renderMemoryDelta(delta).trim()].filter(Boolean).join('\n\n');
    prompts.push({ addr: target, input: `[loom:${id}]\n${text}` });
    return { id, deliveryId: id };
  }

  async function spawn(role, { prompt = 'Begin fixture work', task = role.toUpperCase() } = {}) {
    const addr = randomUUID();
    const onCard = role === 'worker';
    const binding = { sessionId: addr, role, principal: role, project, cardId: onCard ? task : null };
    const row = { addr, sessionId: addr, binding, role, project, task, turns: [], cursor: snapshot()?.seq ?? 0 };
    sessions.set(addr, row);
    opens.push(addr);
    const { text, rows } = await memory.index(binding, { startup: true });
    launchIndexes.set(addr, memoryStartupPrompt(role, rows.length ? text : ''));
    await send(addr, prompt, { startup: true });
    return addr;
  }

  async function handle(command, args, caller, context) {
    const binding = sessions.get(caller)?.binding;
    switch (command) {
      case 'send':
        return send(args.target, args.text, { fromUser: context?.external || binding?.role === 'super' });
      case 'stop':
        return;
      case 'memory-review':
        return memory.proposals(binding, { ...args, strictScope: true });
      case 'memory-index':
        return memory.index(binding, { project: null });
      case 'memory-show':
        return memory.get(binding, args.id);
      default:
        throw new Error('Unknown fixture operation ' + command);
    }
  }

  async function cli(caller, group, action, target, ...flags) {
    const binding = sessions.get(caller)?.binding;
    try {
      if (group === 'hist') {
        const { rows } = await memory.recall(binding, { mode: 'history', sessionId: action });
        return { turns: rows.map(row => ({ id: row.id, reply: row.body })) };
      }
      if (group !== 'mem') throw new Error('Unknown fixture command group ' + group);
      if (action === 'proposals') {
        const [id, , reason] = flags;
        const args = { decision: target, id, reason };
        validateProposalCommand(args);
        return await memory.proposals(binding, args);
      }
      const args = target?.startsWith('--') ? [target, ...flags] : flags;
      const request = { action, target: args === flags ? target : undefined };
      for (let i = 0; i < args.length; i += 2) {
        const [flag, value] = args.slice(i, i + 2);
        if (flag === '--entry') request.entry = JSON.parse(value);
        if (flag === '--request-id') request.requestId = value;
        if (flag === '--expected-revision') request.expectedRevision = value === 'null' ? null : Number(value);
      }
      validateMemoryCommand(request);
      const options = { requestId: request.requestId, expectedRevision: request.expectedRevision, entry: request.entry };
      if (action === 'write') return await memory.write(binding, options);
      if (action === 'update') return await memory.update(binding, request.target, options);
      if (action === 'invalidate') return await memory.invalidate(binding, request.target, options);
      if (action === 'search') return await memory.search(binding, request.target);
      if (action === 'show') return await memory.get(binding, request.target);
    } catch (error) {
      error.stdout = JSON.stringify({ ok: false, error: { code: error.code, message: error.message } });
      throw error;
    }
  }

  return { project, storageDir, write, read, snapshot, spawn, handle, cli, prompts, opens, launchIndexes, tick,
    metrics: () => extractorMetrics(storageDir, now()),
    finish(addr, reply) {
      const row = sessions.get(addr);
      const id = randomUUID();
      row.turns.push({ turn: { id, reply, status: 'completed', endedAt: now() } });
      return id;
    },
    restart() { memory = start(); },
  };
}
