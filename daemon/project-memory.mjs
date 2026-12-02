import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { historyReader } from '../cli/history.mjs';
import { projectOwnsSession, runtimeDirectory } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { turnTools } from '../cli/turns.mjs';
import { projectDocument } from '../handover/organization.mjs';
import { createMemory } from '../lib/agent-memory/index.mjs';
import { MemoryError, validateMemoryCommand } from '../lib/agent-memory/lib/commands.mjs';
import { stageBoundary } from '../lib/agent-memory/organizer/memory-extractor-input.mjs';
import { legacyMemoryDirectory, legacyMemoryEvidence } from '../lib/project-memory-library.mjs';
import { eventPath } from './io.mjs';
import { memoryProvider, memoryProviderEndpoint } from './memory-provider.mjs';
import { sessionMemoryBinding } from './session-memory-injection.mjs';

const exec = promisify(execFile);
const stamp = path => {
  const file = path && statSync(path, { throwIfNoEntry: false });
  return file ? `${file.ino}:${file.size}:${file.mtimeMs}` : '';
};

export function createProjectMemory(project, { sessions, now, options = {}, providerOptions, report, enqueueReview, events }) {
  let policy;
  const provider = memoryProvider({ policy: () => policy, options: providerOptions });
  const histories = new Map();
  const memory = createMemory({
    now, report, enqueueReview, ...options,
    project, storageDir: runtimeDirectory(project), legacyStorageDir: legacyMemoryDirectory(project),
    extractors: provider,
    evidence: {
      ...legacyMemoryEvidence(project),
      async hasCommit(sha) {
        await exec('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: project, timeout: 10_000 });
        return true;
      },
      ...options.evidence,
    },
  });
  let syncedLedger;
  let active;
  let initialBoundaries = [];

  function callerBinding(row) {
    const binding = sessionMemoryBinding(row, sessions.jobs.get(row?.addr));
    if (!binding || row.endedAt !== null || !projectOwnsSession(project, row)) throw new CommandError('forbidden', 'Memory access is forbidden');
    return { ...binding, project };
  }

  async function prepareLibrary() {
    try {
      const { text } = await projectDocument(project, 'rulings');
      if (text === syncedLedger) return;
      await memory.extract({ config: null, ledger: text });
      syncedLedger = text;
    } catch { report('Loom could not synchronize the memory rulings ledger'); }
  }

  function tick(currentPolicy, messages) {
    if (active) return active;
    policy = currentPolicy;
    const selected = policy.memory?.extractor;
    const config = memoryProviderEndpoint(selected) ? selected : null;
    const rows = sessions.rows().filter(row => sessions.jobs.has(row.addr))
      .map(row => ({ ...row, binding: sessionMemoryBinding(row, sessions.jobs.get(row.addr)) }));
    const history = historyReader(project);
    const completions = new Map();
    for (const message of messages) {
      if (message.completion) completions.set(message.target.addr, message.completion);
    }
    active = memory.extract({ config, rows, messages, events: events(), initialBoundaries,
      readTurns(row) {
        const signature = [row.sessionId, stamp(row.transcriptPath), stamp(eventPath(project, row.addr))].join('\0');
        const completion = completions.get(row.addr);
        const cached = histories.get(row.addr);
        if (!config && cached?.signature === signature && cached.completion === completion) return cached.items;
        const items = history.sessionHistory(row).items;
        if (config) return items.map(item => ({ ...item, tools: turnTools(row.cli, item.turn, item.rows)
          .concat(item.observation && !item.journalOnly ? turnTools(row.cli, item.turn, item.observation.rows) : []) }));
        const normalized = items.map(({ turn: { id, status, reply, endedAt }, observation, completion }) => ({
          turn: { id, status, reply, endedAt }, observation: { end: { unconfirmed: observation?.end?.unconfirmed } },
          completion: { unconfirmed: completion?.unconfirmed, body: Boolean(completion?.body) },
        }));
        histories.set(row.addr, { signature, completion, items: normalized });
        return normalized;
      },
    }).catch(() => report('Loom memory extractor state is unavailable')).finally(() => {
      provider.clearCredential();
      active = undefined;
    });
    return active;
  }

  async function handle(command, args, caller) {
    const binding = callerBinding(caller && sessions.rowFor(caller));
    if (command === 'mem') {
      validateMemoryCommand(args);
      const { action, target, entry, requestId, expectedRevision } = args;
      const change = { entry, requestId, expectedRevision };
      switch (action) {
        case 'search': return memory.search(binding, target);
        case 'show': return memory.get(binding, target);
        case 'write': return memory.write(binding, change);
        case 'update': return memory.update(binding, target, change);
        case 'invalidate': return memory.invalidate(binding, target, change);
      }
    }
    if (command === 'memory-proposals' || command === 'memory-review') {
      return memory.proposals(binding, { ...args, strictScope: command === 'memory-review' });
    }
    if (binding.role !== 'super' || binding.project !== project) throw new CommandError('forbidden', 'User memory access is forbidden');
    if (command === 'memory-index') {
      if (args.scope !== 'user') throw new CommandError('invalid-arguments', 'Expected user memory scope');
      return memory.index(binding, { project: null });
    }
    if (typeof args.id !== 'string') throw new CommandError('invalid-arguments', 'Expected a memory ID');
    return memory.recall(binding, { mode: 'show', id: args.id, project: null });
  }

  return {
    memory, prepareLibrary, tick, shutdown: memory.shutdown,
    captureBoundaries() { initialBoundaries = events().filter(stageBoundary).map(event => event.id); },
    async gateText(auditor) {
      const signer = sessionMemoryBinding(auditor, sessions.jobs.get(auditor.addr) ?? {});
      const { proposals } = await memory.proposals(signer, { decision: 'list' });
      return proposals.filter(item => item.scope === 'project').map(({ id, action, source, title, body, target, targets }) =>
        JSON.stringify({ id, action, source, title, body, target, targets })).join('\n');
    },
    async handle(command, args, caller) {
      try { return await handle(command, args, caller); }
      catch (error) {
        if (error instanceof CommandError) throw error;
        if (error instanceof MemoryError || ['not-found', 'ambiguous'].includes(error.code)) {
          throw new CommandError(error.code, error.message);
        }
        report('Loom project memory is unavailable');
        throw new CommandError('unavailable', 'Project memory is unavailable');
      }
    },
  };
}
