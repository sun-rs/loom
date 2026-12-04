import type { RejectionCode, Session, TurnOutcome } from '@botiverse/oar';
import type { SessionKey } from '@loom/cube-hist';
import type { MailAttempt, MailReceipt, MailWrite } from '@loom/orch-core';

export type Address = Pick<SessionKey, 'runtime' | 'nativeId'>;
export type Binding = Address & { openId: string };
export type Source = { openId: string; cursor: number };
export type LiveSession = { key: Binding; session: Session };
export type Refusal = { code: RejectionCode; reason: string; native?: unknown };
export type Attempt = MailAttempt;
export type Transport = MailWrite;
export type Receipt = MailReceipt;
export type Completion = Receipt & { cursor: number; seq: number; outcome: TurnOutcome | { kind: 'handled' } };

export function addressOf({ runtime, nativeId }: Address) {
  return JSON.stringify([runtime, nativeId]);
}
