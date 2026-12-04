import { randomUUID } from 'node:crypto';
import { relative } from 'node:path';
import { createMemory } from '@loom/app-memory';
import { readMailTurns } from '../../app-memory/src/history.ts';

export function createResearchMemory({ storageDir, project, workspace, app, history, log, limits, provider }) {
  let metrics, pending;
  const { model, extract, accounting } = provider;
  const injections = [];
  const roles = new Map();
  const binding = role => ({ sessionId: role.key?.nativeId ?? role.id, principal: role.id, role: role.role, project });
  const memory = createMemory({ storageDir, project, evidence: { root: workspace },
    extractors: { turn: extract, stage: extract } });
  let signature = '';
  async function tick() {
    const rows = app.roles.show().map(role => ({ role: role.role, addr: role.key.nativeId,
      sessionId: role.key.nativeId, project, binding: binding(role), key: role.key }));
    for (const row of rows) roles.set(row.role, row.binding);
    const turns = new Map(rows.map(row => [row.addr, readMailTurns(history, row.key, app.core)]));
    const messages = rows.flatMap(row => turns.get(row.addr).map(({ turn }) => {
      const id = turn.deliveryIds[0], message = app.core.getMessageById(id);
      if (message?.from_handle !== 'user' || message?.type === 'decision_gate') return undefined;
      return { id, target: { addr: row.addr }, text: message.body, kind: 'user', superPriority: true,
        received: true, completion: { nativeTurnId: turn.id } };
    }).filter(Boolean));
    const events = [];
    for (let after = 0, page; (page = app.core.events.read(after)).length; after = page.at(-1).sequence) {
      for (const event of page) {
        if (event.type !== 'gate.resolved' || event.status !== 'resolved') continue;
        const gate = app.core.getGate(event.objectId);
        events.push({ id: event.objectId, type: 'gate-completed', project, at: event.at,
          phase: 'research', verdict: gate?.resolution?.split(' ')[0] });
      }
    }
    const next = JSON.stringify([messages.map(({ id }) => id), events.map(({ id }) => id)]);
    if (next === signature) return;
    metrics = await memory.extract({ rows, readTurns: row => turns.get(row.addr) ?? [], messages, events,
      config: { model, limits: { dailyCalls: limits.memoryCalls, dailyTokens: limits.memoryTokens, maxInputBytes: 5200, maxInputTokens: 2000, maxOutputTokens: 512 } } });
    signature = next;
    log('memory.tick', { calls: metrics.calls, stageCalls: metrics.stageCalls, stopped: metrics.stopReason });
  }
  const process = () => pending ??= tick().catch(error => log('memory.error', { error: error.code ?? error.name }))
    .finally(() => { pending = undefined; });
  return {
    tick: process,
    async startup(role) {
      const result = await memory.recall(binding(role), { mode: 'startup' });
      const text = result.prompt ?? '';
      injections.push({ role: role.role, bytes: Buffer.byteLength(text),
        estimatedTokens: Math.ceil(Buffer.byteLength(text) / 4) });
      return text;
    },
    async command(actor, action, args) {
      const identity = binding(actor);
      if (action === 'search') return memory.search(identity, args.join(' '));
      if (action === 'show') return memory.get(identity, args[0]);
      if (action === 'index') return memory.index(identity);
      if (action === 'write') {
        const [title, body, evidencePath] = args;
        return memory.write(identity, { requestId: randomUUID(), entry: { layer: 'shared', kind: actor.role === 'auditor' ? 'ruling' : 'lesson', title,
          body, checkedAt: new Date().toISOString(), source: { path: relative(workspace, evidencePath) } } });
      }
      if (!['list', 'approve', 'reject'].includes(action) || actor.role !== 'auditor')
        throw new Error('项目记忆提案由 Auditor 审核');
      return memory.proposals(identity, { decision: action, id: args[0], reason: args[1] });
    },
    async close() {
      await pending;
      await process();
      await memory.shutdown();
      const auditor = roles.get('auditor');
      const proposals = auditor ? (await memory.proposals(auditor, { decision: 'list' })).proposals : [];
      return { injections, ...accounting?.(), metrics, proposals };
    },
  };
}
