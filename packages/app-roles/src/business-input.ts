import type { RawEvent } from '@botiverse/oar';
import type { DeliveryInput } from '@loom/orch';
import { roleCore, skillModules } from '../lib/role-skill.mjs';

export const cardError = (message: string): never => { throw Object.assign(new Error(message), { name: 'CardCommandError' }); };
export function parseCardTemplate(spec: string): Record<string, unknown> {
  let fields: Record<string, unknown>;
  try { fields = JSON.parse(spec); } catch { throw cardError('新卡 --spec 需要 JSON 卡面。'); }
  if (fields && Object.hasOwn(fields, 'event') && fields.event !== 'integration') cardError('卡面 event 仅支持 integration。');
  return fields;
}

function eventName(json: string | null | undefined) {
  try { return JSON.parse(json ?? '{}')?.event; } catch { return undefined; }
}

function modulesFor(role: string, event: DeliveryInput) {
  if (event.kind === 'task') {
    const { task, dispatch } = event.start;
    const end = task.spec.indexOf('\n'), body = task.spec.slice(end + 1);
    const header = task.spec.startsWith('{"card":1,') && JSON.parse(task.spec.slice(0, end));
    const template = header && (header.template === 1 || body.trimStart().startsWith('{')) ? parseCardTemplate(body) : undefined;
    return [template?.event === 'integration' && 'worker-integration', dispatch.retry_of_dispatch_id && 'worker-resume'];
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
  return '首检用 `card check`，回执用 `card report`。任务与派发 ID 取消息头。`--receipt` 三行依次为 `DONE|BLOCKED|FAILED <卡号>`、一句结论、`Leftovers & deviations: none|<具体项>`。';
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
      const modules = event && skillModules(modulesFor(role, event)).text;
      first ??= inputId;
      const body = [prompt, initial && marker + core, cardActions(event), modules].filter(Boolean).join('\n\n');
      return !event && initial ? core + '\n\n' + prompt : body;
    },
    refused(inputId: string) { if (first === inputId) first = undefined; },
  };
}
