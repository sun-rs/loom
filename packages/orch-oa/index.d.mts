import type { DispatchSessionAddress as Address, OrchestrationDb } from '@loom/orch-core';
import type { HistReader } from '@loom/cube-hist';
import type { createCubeState } from '@loom/cube-state';

type Binding = Address & { openId: string };
type TodoOwner = Address | string;

export type OwnerContext = {
  type: 'blocked' | 'monitor-working' | 'dispatch-working' | 'mail-working';
  address: Address;
  defaultOwner: Address;
  stage: string;
  stageStartedAt: number;
  dueAt: number;
  requestId?: string;
  deliveryId?: string;
};

export type Todo = {
  id: string;
  owner: TodoOwner;
  subject: string;
  type: string;
  stage: string;
  stageStartedAt: number;
  dueAt: number;
  status: 'open' | 'done';
  createdAt: number;
  count: number;
  reminders: number;
  nextReminderAt: number | null;
  address?: Address;
  object?: readonly unknown[];
  deliveryId?: string;
  requestId?: string;
  evidence?: { openId: string; cursor: number; durable?: boolean; inputId?: string };
  cause?: string;
  pausedReason?: string;
  reachedDueAt?: number;
  lastRemindedAt?: number;
  notificationIds?: string[];
  escalatedAt?: number;
  escalatedTo?: Address;
  silencedAt?: number;
  silenceReason?: 'max-reminders';
  closedAt?: number;
  reason?: string;
};

export type ReminderEvent = { id: string; owner: TodoOwner; at: number } & (
  { type: 'due' } | { type: 'closed' | 'silenced'; reason: string } |
  { type: 'reminded' | 'escalated'; target: Address; deliveryId: string }
);
export type IncidentRecipient = Address | string;
export type IncidentKind = 'exited' | 'error' | 'blocked' | 'delivery-failed' | 'dispatch-failed' | 'todo-overdue';
export type IncidentNotice = {
  id: string;
  incidentId: string;
  recipient: IncidentRecipient;
  tier: number;
  eligibleAt: number;
  deliverBy: number;
  receivedAt?: number;
  confirmBy?: number;
  state: 'awaiting-delivery' | 'awaiting-confirmation' | 'unreachable' | 'unacknowledged';
};
export type FinalIncidentIntent = IncidentNotice & { recipient: string; kind: IncidentKind; subject: string };
export type Incident = {
  id: string;
  subject: string;
  kind: IncidentKind;
  owner: IncidentRecipient;
  triggeredAt: number;
  evidence: { openId?: string; cursor?: number; reason?: string; subject?: string };
  state: 'open' | 'confirmed' | 'resolved';
  route: IncidentRecipient[];
  tier: number;
  notices: IncidentNotice[];
  confirmedAt?: number;
  confirmedBy?: IncidentRecipient;
  resolvedAt?: number;
  resolution?: string;
};
export type IncidentOptions = {
  /** Session addresses to notify after the owner, in order. */
  escalation: (owner: Address) => readonly Address[];
  healthAfter?: number;
  notifyDeliveryAfter?: number;
  confirmAfter?: number;
  ownerFor?: (subject: Address) => Address;
  /** Stable external recipient ID. Defaults to 'final' when a notifier is supplied. */
  finalRecipient?: string;
  /** Deduplicate by intent.id. Return a verified delivery time in milliseconds if available. */
  finalNotifier?: (intent: FinalIncidentIntent) => number | void;
};
export interface IncidentController {
  list(): Incident[];
  ack(incidentId: string, by: IncidentRecipient, notice: { tier: number; noticeId: string }): boolean;
  resolve(incidentId: string, reason: string): boolean;
}
export type CardsOptions = { reviewMs?: number; forgottenMs?: number };
type NewCard = { id: string; title: string; taskPath: string; owner: Address };
type CardCloseReason = 'accepted' | 'dropped';
export type Card = NewCard & {
  assignee: Address | null;
  state: 'open' | 'active' | 'review' | 'closed';
  note: string | null;
  lastActivityAt: number;
  closeReason: CardCloseReason | null;
};
type CardList = { count: number; ids: string[] };
export interface CardController {
  add(input: NewCard & { runId?: string; taskId?: string }): Card;
  note(id: string, note: string): Card | null;
  close(id: string, reason: CardCloseReason, by: Address): Card | null;
  show(id: string): Card | null;
  list(options?: { json?: false; offset?: number }): string;
  list(options: { json: true; offset?: number }): CardList;
}
export type RemindersOptions = {
  directory: string;
  sender: Address;
  blockedMs?: Partial<Record<'approval' | 'question', number>>;
  resultMs?: number;
  queueMs?: number;
  workingMs?: number;
  escalateMs?: number;
  escalateTo?: Address;
  sendRetryMs?: number;
  repeatMs?: readonly number[];
  maxReminders?: number | Record<string, number>;
  ownerFor?: (context: OwnerContext) => Address | undefined;
  onEvent?: (event: ReminderEvent) => unknown;
  onError?: (error: unknown) => void;
  incidents?: IncidentOptions | false;
  cards?: CardsOptions | false;
};
export type Options = RemindersOptions & {
  state: Pick<ReturnType<typeof createCubeState>, 'ready' | 'get' | 'snapshot' | 'subscribe'>;
  history: Pick<HistReader, 'read'>;
  core: OrchestrationDb;
};
type AddInput = { owner: TodoOwner; subject: string; type?: string; stage?: string;
  stageStartedAt?: number; dedupeKey?: string } &
  ({ dueAt: number; delayMs?: never } | { dueAt?: never; delayMs: number });
type Page = { limit?: number; offset?: number };
type Summary = Pick<Todo, 'id' | 'owner' | 'subject' | 'type' | 'dueAt' | 'count' |
  'silencedAt' | 'silenceReason' | 'pausedReason' | 'cause'>;

export interface RemindersController {
  incidents?: IncidentController;
  cards?: CardController;
  add<Owner extends TodoOwner>(input: AddInput & { owner: Owner }): Todo & { owner: Owner };
  done(id: string, reason: string): Todo | null;
  list(options?: Page & { owner?: string | readonly string[]; all?: boolean; overdue?: boolean;
    filter?: (todo: Readonly<Todo>) => boolean }): { count: number; overdue: number; items: Summary[] };
  show(id: string): Todo | null;
  history(options?: Page): { count: number; items: Todo[] };
  bind(key: Binding, afterCursor?: number): () => void;
  close(): void;
}
export function createCubeReminders(options: Options): RemindersController;
export function readCubeReminders(directory: string): Todo[] | undefined;
