import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { relative } from 'node:path';
import { promisify } from 'node:util';
import { createMemory } from '../../packages/app-memory/index.mjs';
import { readMailTurns } from '../../packages/app-memory/src/history.ts';
import { limits, workspace } from './config.mjs';

const exec = promisify(execFile);
const model = 'deepseek-flash';
const service = 'loom-memory-extractor-deepseek';

export function createPilotMemory({ storageDir, project, app, history, log }) {
  let metrics, pending, sent = 0;
  const injections = [];
  const usage = { input: 0, output: 0, cachedInput: 0, measured: 0 };
  const roles = new Map();
  async function extract({ input, messages, maxTokens }) {
    let key;
    try {
      const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'loom', '-w'],
        { timeout: 5000, maxBuffer: 8192 });
      key = stdout.trim();
    } catch {
      log('memory.provider', { outcome: 'keychain-unavailable' });
      return { failure: 'keychain-unavailable', skipped: true, transient: true };
    }
    if (!key || /[\r\n]/u.test(key)) return { failure: 'invalid-keychain-entry', skipped: true, transient: true };
    const redact = text => text.replaceAll(key, '[redacted]');
    const body = JSON.stringify({ model, max_tokens: maxTokens, response_format: { type: 'json_object' },
      messages: messages.map(message => ({ ...message, content: redact(message.content.replace(JSON.stringify(input),
        JSON.stringify(input, (_, value) => typeof value === 'string' ? redact(value) : value))) })) });
    sent++;
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(25_000), headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body });
      if (!response.ok) {
        await response.body?.cancel();
        log('memory.provider', { outcome: 'http', status: response.status });
        return { failure: 'provider-http', status: response.status };
      }
      const payload = await response.json();
      const { prompt_tokens: inputTokens, completion_tokens: output, prompt_cache_hit_tokens: hit } = payload.usage ?? {};
      const measured = [inputTokens, output].every(n => Number.isSafeInteger(n) && n >= 0);
      if (measured) {
        usage.input += inputTokens;
        usage.output += output;
        usage.cachedInput += hit ?? 0;
        usage.measured++;
      }
      const accounting = measured ? { inputTokens, tokens: inputTokens + output } : {};
      let proposals;
      try { proposals = JSON.parse(redact(payload.choices?.[0]?.message?.content ?? '')).proposals; } catch {}
      log('memory.provider', { outcome: Array.isArray(proposals) ? 'ok' : 'invalid-output', inputTokens, output, model });
      return Array.isArray(proposals) ? { ...accounting, proposals } : { ...accounting, failure: 'invalid-output' };
    } catch {
      log('memory.provider', { outcome: 'transport' });
      return { failure: 'provider-transport' };
    }
  }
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
    const events = app.core.listGates({ status: 'resolved' }).map(gate => ({ id: gate.id, type: 'gate-completed',
      project, at: Date.parse(gate.resolved_at + 'Z'), phase: 'research', verdict: gate.resolution?.split(' ')[0] }));
    const next = JSON.stringify([messages.map(({ id }) => id), events.map(({ id }) => id)]);
    if (next === signature) return;
    signature = next;
    metrics = await memory.extract({ rows, readTurns: row => turns.get(row.addr) ?? [], messages, events,
      config: { model, limits: { dailyCalls: limits.memoryCalls, dailyTokens: limits.memoryTokens, maxInputBytes: 5200, maxInputTokens: 2000, maxOutputTokens: 512 } } });
    log('memory.tick', { calls: metrics.calls, stageCalls: metrics.stageCalls, stopped: metrics.stopped });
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
        return memory.write(identity, { requestId: randomUUID(), entry: { layer: 'project', kind: actor.role === 'auditor' ? 'ruling' : 'experience', title,
          body, checkedAt: new Date().toISOString(), source: { path: relative(workspace, evidencePath) } } });
      }
      if (!['list', 'approve', 'reject'].includes(action) || actor.role !== 'auditor')
        throw new Error('项目记忆提案由 Auditor 审核');
      return memory.proposals(identity, { decision: action, id: args[0], reason: args[1], strictScope: true });
    },
    async close() {
      await process();
      await memory.shutdown();
      const auditor = roles.get('auditor');
      const proposals = auditor ? (await memory.proposals(auditor, { decision: 'list' })).proposals : [];
      return { injections, sent, usage, metrics, proposals };
    },
  };
}
