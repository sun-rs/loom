import type { AppOrchestrator } from './orchestrator.ts';

const sla = { authorization: 15 * 60_000, 'native-approval': 5 * 60_000 } as const;
export type DecisionRequest = { kind: 'authorization'; question: string; defaultAnswer?: string } |
  { kind: 'native-approval'; question: string; key: string };

type Todo = ReturnType<NonNullable<AppOrchestrator['oa']>['add']>;
export type DecisionPolicy = {
  request(input: DecisionRequest): Todo;
  answer(id: string, answer: string): Todo | null;
  closeApproval(id: string): Todo | null | undefined;
};

export function decisionPolicy(oa: NonNullable<AppOrchestrator['oa']> | undefined,
  { autoResolveDefaults = false } = {}): DecisionPolicy {
  return {
    request(input) {
      if (!oa || !Object.hasOwn(sla, input.kind) || !input.question?.trim()) throw new Error('无效的 Decision 请求');
      const { kind, question } = input;
      const item = oa.add({ owner: 'user', type: 'decision', stage: kind, subject: question, delayMs: sla[kind],
        dedupeKey: JSON.stringify([kind, kind === 'native-approval' ? input.key : question.trim()]) });
      return (kind === 'authorization' && autoResolveDefaults && input.defaultAnswer?.trim()
        ? oa.done(item.id, input.defaultAnswer) : item) ?? item;
    },
    answer(id: string, answer: string) {
      const item = oa?.show(id);
      if (!oa || item?.type !== 'decision' || item.stage === 'native-approval' || !answer.trim())
        throw new Error('无效的授权 Decision 答复');
      return oa.done(id, answer);
    },
    closeApproval(id: string) { return oa?.done(id, '原生审批提示已关闭'); },
  };
}
