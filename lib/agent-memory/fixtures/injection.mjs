import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccess } from '../memory/access.mjs';
import { memoryLaunch } from '../memory/launch-config.mjs';
import { createMemoryInjection, sessionMemoryBinding } from '../organizer/memory-injection.mjs';

export function injectionFixture(t, now) {
  const project = mkdtempSync(join(realpathSync(tmpdir()), 'agent-memory-injection-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const state = { entries: [], changes: [], seq: 0 };
  const access = createAccess({ now, readState: () => state });
  const injection = createMemoryInjection(project, access);
  const jobs = new Map();
  const deliveries = [];
  const prompts = [];
  const native = new Map();
  const launches = new Map();

  async function deliverMessage(job, text, startup, id = randomUUID()) {
    const message = { id, target: job.row, startup };
    const actor = sessionMemoryBinding(job.row, job);
    const memory = await injection.decorate(job, actor, message, deliveries, job.events);
    message.memoryRecipient = actor.sessionId;
    Object.assign(message, memory);
    await injection.requireVisible(actor, message);
    prompts.push({ addr: job.row.addr, input: `[loom:${id}]\n${text}${memory.text ? '\n\n' + memory.text : ''}` });
    message.received = true;
    deliveries.push(message);
    return memory.text;
  }

  async function spawn(role, cli, prompt, caller, task = 'FIXTURE') {
    const row = { addr: 'addr-' + jobs.size, sessionId: randomUUID(), role, cli, project, cwd: project, task };
    const job = { row, events: [] };
    jobs.set(row.addr, job);
    const parent = jobs.get(caller);
    await injection.prepare(job, prompt, parent && sessionMemoryBinding(parent.row, parent));
    const launch = await injection.launch(job, sessionMemoryBinding(row, job));
    const options = memoryLaunch(cli, launch);
    const systemFlag = options.argv.indexOf('--append-system-prompt');
    const system = systemFlag < 0 ? '' : options.argv[systemFlag + 1];
    launches.set(cli, [...(launches.get(cli) ?? []), { ...options, system }]);
    native.set(row.addr, (type, fields) => job.events.push({ type, eventId: randomUUID(), ...fields }));
    const deliveryId = randomUUID();
    await deliverMessage(job, prompt, true, deliveryId);
    return { session: row, deliveryId };
  }

  function publish(entry, operation = 'add') {
    state.entries = state.entries.filter(previous => previous.id !== entry.id).concat(entry);
    if (operation === null) return;
    const { id, revision, body, ...metadata } = entry;
    if (operation === 'withdraw') delete metadata.title;
    state.changes.push({ seq: ++state.seq, id, revision, operation, entry: { id, revision, ...metadata } });
  }

  return { project, spawn, publish, native, launches, tick() {},
    inputs: session => prompts.filter(record => record.addr === session.addr).map(record => record.input),
    deliver: (session, body) => deliverMessage(jobs.get(session.addr), body, false),
  };
}
