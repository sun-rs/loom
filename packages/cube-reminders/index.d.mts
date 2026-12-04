import type { Address, Binding, DeliveryController, DeliveryEvent, Receipt } from '@loom/cube-delivery';
import type { HistReader } from '@loom/cube-hist';
import type { createCubeState } from '@loom/cube-state';

export type OwnerContext = {
  type: 'blocked' | 'monitor-working';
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
  owner: Address;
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
  evidence?: Receipt | { openId: string; cursor: number; durable: boolean };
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

export type ReminderEvent = { id: string; owner: Address; at: number } & (
  { type: 'due' } | { type: 'closed' | 'silenced'; reason: string } |
  { type: 'reminded' | 'escalated'; target: Address; deliveryId: string }
);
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
};
export type Options = RemindersOptions & {
  state: Pick<ReturnType<typeof createCubeState>, 'ready' | 'get' | 'snapshot' | 'subscribe'>;
  history: Pick<HistReader, 'read'>;
  delivery: Pick<DeliveryController, 'send' | 'query'>;
};
type AddInput = { owner: Address; subject: string; type?: string; stage?: string;
  stageStartedAt?: number; dedupeKey?: string } &
  ({ dueAt: number; delayMs?: never } | { dueAt?: never; delayMs: number });
type Page = { limit?: number; offset?: number };
type Summary = Pick<Todo, 'id' | 'owner' | 'subject' | 'type' | 'dueAt' | 'count' |
  'silencedAt' | 'silenceReason' | 'pausedReason' | 'cause'>;

export interface RemindersController {
  add(input: AddInput): Todo;
  done(id: string, reason: string): Todo | null;
  list(options?: Page): { count: number; overdue: number; items: Summary[] };
  show(id: string): Todo | null;
  history(options?: Page): { count: number; items: Todo[] };
  onDeliveryEvent(event: DeliveryEvent): void;
  bind(key: Binding, afterCursor?: number): () => void;
  close(): void;
}
export function createCubeReminders(options: Options): RemindersController;
export function readCubeReminders(directory: string): Todo[] | undefined;
