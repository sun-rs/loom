import { awaitQuestionAnswer, dispatchSessionAddress, OrchestrationError, type Orchestrator } from '@loom/orch';
import type { RoleBinding } from './orchestrator.ts';

type MailInput = { id: string; target: string; body: string; run?: string; project?: string; 'wait-ms'?: string };
type MailVerb = 'send' | 'ask' | 'reply';
const denied = (): never => { throw new OrchestrationError('mail_scope', '当前角色或收件地址不属于获准的 Run 邮箱。'); };
const levels = ['queued', 'accepted', 'consumed', 'turn completed'] as const;
export const cardCheckPrefix = 'loom:card-check:';

export function mailCommands(core: NonNullable<Orchestrator['core']>, oa: Orchestrator['oa'],
  roles: { who(evidence: unknown): RoleBinding | undefined; show(): RoleBinding[] }, signal: AbortSignal) {
  return (evidence: unknown) => async (verb: MailVerb, input: MailInput) => {
    const actor = roles.who(evidence) ?? denied();
    const runId = actor.runId ?? denied();
    const { id, body, target } = input;
    if ((input.run !== undefined && input.run !== runId) || (input.project !== undefined && input.project !== actor.project)) denied();
    const timeout = Number(input['wait-ms']);
    if (!id?.trim() || !target?.trim() || !body?.trim() || (input['wait-ms'] !== undefined &&
        (verb !== 'ask' || !Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647)))
      throw new OrchestrationError('invalid-arguments', '需要消息 ID、目标和正文，等待时间须为有效的正整数毫秒数。');
    if (id.startsWith(cardCheckPrefix)) throw new OrchestrationError('invalid-arguments', '消息 ID 使用了首检保留前缀。');
    const run = `run:${runId}`;
    const coordinator = (address: string) => core.getCoordinatedRun({ orcaSessionId: address, terminalHandle: null, paneKey: null }, runId);
    const ownedDispatch = (binding: RoleBinding) => {
      const dispatch = core.findActiveDispatchForAssignee(dispatchSessionAddress(binding.key));
      return dispatch?.run_id === runId && dispatch.process_incarnation === binding.key.openId ? dispatch : undefined;
    };
    const result = core.transaction(() => {
      const address = dispatchSessionAddress(actor.key);
      const dispatch = actor.role === 'worker' ? ownedDispatch(actor) : undefined;
      const leader = actor.role === 'leader' && coordinator(address);
      const from = dispatch ? `dispatch:${dispatch.id}` : leader ? run : denied();
      const resolveTarget = (target: string) => {
        if (target.startsWith('run:')) return target === run ? run : denied();
        if (target.startsWith('dispatch:')) return core.getDispatchContextById(target.slice(9))?.run_id === runId ? target : denied();
        const slot = roles.show().find(role => role.runId === runId && (role.id === target || dispatchSessionAddress(role.key) === target));
        if (slot?.role === 'leader' && coordinator(dispatchSessionAddress(slot.key))) return run;
        const recipient = slot?.role === 'worker' && ownedDispatch(slot);
        return recipient ? `dispatch:${recipient.id}` : denied();
      };
      if (verb === 'ask') {
        const asker = dispatch ?? denied();
        const to = resolveTarget(target);
        const coordinatorId = core.getRun(runId)?.coordinator_orca_session_id;
        const owner = oa?.cards?.show(asker.task_id)?.owner;
        if (to === run ? !coordinatorId || !coordinator(coordinatorId) :
          !owner || core.getDispatchContextById(to.slice(9))?.assignee_handle !== dispatchSessionAddress(owner)) denied();
        return { ...core.createQuestion({ id, runId, dispatchId: asker.id, askerHandle: address, question: body,
          to, consumerGeneration: asker.consumer_generation }), dispatchId: asker.id };
      }
      const original = verb === 'reply' ? core.getMessageById(target) : undefined;
      if (verb === 'reply' && (original?.run_id !== runId || original.to_handle !== from)) denied();
      if (original && core.getQuestion(original.id))
        return core.answerQuestion({ id, runId, messageId: original.id, body, ...(dispatch ?
          { answeredBy: { dispatchId: dispatch.id, consumerGeneration: dispatch.consumer_generation } } :
          { consumerGeneration: (leader || denied()).consumer_generation }) });
      const to = resolveTarget(original?.sender_dispatch_id ? `dispatch:${original.sender_dispatch_id}` : original?.from_handle ?? target);
      return { message: core.insertMessage({ id, runId, from, to, body, subject: original ? `Re: ${original.subject}` : 'Message',
        senderDispatchId: dispatch?.id, threadId: original?.thread_id ?? original?.id, replyTo: original?.id }) };
    });
    const wait = 'dispatchId' in result && timeout ? await awaitQuestionAnswer(core, result.message.id, timeout,
      () => roles.who(evidence) === actor && ownedDispatch(actor)?.id === result.dispatchId, signal) : undefined;
    const { message } = result;
    let level = 0;
    for (let after = 0, events; !signal.aborted && level < 3 && (events = core.events.read(after)).length; after = events.at(-1)!.sequence) {
      for (const event of events) if (event.objectId === message.id && event.runId === runId) {
        level = Math.max(level, event.type === 'turn.completed' && event.status === 'completed' ? 3 :
          event.type === 'mail.received' || event.type === 'mail.consumed' ? 2 : event.type === 'mail.accepted' ? 1 : 0);
      }
    }
    return { id: message.id, runId, to: message.to_handle, status: levels[level], replyTo: message.reply_to ?? undefined, wait };
  };
}
