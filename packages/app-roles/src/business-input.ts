import type { RawEvent } from '@botiverse/oar';
import type { DeliveryInput } from '@loom/orch';
import { roleCore, skillModules } from '../lib/role-skill.mjs';

function eventName(json: string | null | undefined) {
  try { return JSON.parse(json ?? '{}')?.event; } catch { return undefined; }
}

function modulesFor(role: string, event: DeliveryInput) {
  if (event.kind === 'task') {
    const { task, dispatch } = event.start;
    const template = task.spec.startsWith('{"card":1,') ? task.spec.split('\n', 2)[1] : undefined;
    return [eventName(template) === 'integration' && 'worker-integration', dispatch.retry_of_dispatch_id && 'worker-resume'];
  }
  const { message } = event;
  switch (eventName(message.payload)) {
    case 'reject': return ['reject-routing'];
    case 'decision': return ['needs-decision'];
    case 'delivery-uncertain': return ['delivery-uncertain'];
    case 'worker-denied': return ['worker-denied'];
    case 'containment': return ['containment'];
    case 'recovery': return ['senior-recovery'];
    case 'compaction': return ['post-compaction'];
    case 'close': return ['close'];
  }
  switch (message.type) {
    case 'decision_gate': return role === 'auditor' ? ['gate-judgment'] : ['gate-pack'];
    case 'merge_ready': return ['gate-pack'];
    case 'escalation': return ['needs-decision', 'escalation'];
    default: return [];
  }
}

function cardActions(event: DeliveryInput | undefined) {
  if (event?.kind !== 'task' || !event.start.task.spec.startsWith('{"card":1,')) return;
  return '首检用 `card check`，回执用 `card report`。任务与派发 ID 取消息头，三行正文交给 `--receipt`。';
}

function refusedBeforeWrite(runtime: string, body: Extract<RawEvent, { kind: 'response' }>['body']) {
  if (body.kind !== 'rejected') return false;
  const proof = body.native as { code?: unknown; write?: { paste?: { outcome?: string }; submit?: { outcome?: string } } } | undefined;
  if (proof?.write) return proof.write.paste?.outcome === 'zero' && proof.write.submit?.outcome === 'zero';
  return body.code === 'busy' || body.code === 'unsupported' ||
    ((runtime === 'codex' || runtime === 'codex-hosted') && body.code === 'runtime_refused' && typeof proof?.code === 'number');
}

export function businessInput(role: string, runtime: string, records: Iterable<{ source: string; body: unknown }>) {
  const core = roleCore(role);
  const marker = `[loom-role:${role}]\n`;
  const pending = new Map<string, string>();
  let first: string | undefined;
  for (const row of records) {
    const record = row.source === 'oar-record' ? row.body as RawEvent : undefined;
    if (!record || record.agentPath.length) continue;
    if (record.kind === 'request' && (record.body.kind === 'prompt' || record.body.kind === 'queue') &&
        (record.body.input.startsWith(core + '\n\n') || record.body.input.includes('\n\n' + marker + core))) {
      pending.set(record.id, record.body.inputId ?? record.id);
    }
    if (record.kind === 'response' && pending.has(record.requestId)) {
      if (!refusedBeforeWrite(runtime, record.body)) first ??= pending.get(record.requestId);
      pending.delete(record.requestId);
    }
  }
  first ??= pending.values().next().value;
  return {
    format(prompt: string, inputId: string, event?: DeliveryInput) {
      const initial = !first;
      first ??= inputId;
      const modules = event && skillModules(modulesFor(role, event)).text;
      const body = [prompt, initial && marker + core, cardActions(event), modules].filter(Boolean).join('\n\n');
      return !event && initial ? core + '\n\n' + prompt : body;
    },
    refused(inputId: string) { if (first === inputId) first = undefined; },
  };
}
