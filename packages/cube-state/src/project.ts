import type { RawEvent, TurnOutcome } from '@botiverse/oar';
import { appRequestKind, initialSessionView, initialStatus, initialTaskState, reduceSessionView, reduceTaskState, turnEndAfter,
  type AgentStatus, type AppRequestKind, type PendingRequest } from '@botiverse/oar/observe';
import type { HistEntry, HistGap, SessionKey } from '@loom/cube-hist';

type Status = 'idle' | 'running' | 'blocked' | 'waiting-background' | 'unknown' | 'disconnected' |
  'error' | 'exited' | 'released' | 'unavailable';
type LastError = Extract<TurnOutcome, { kind: 'failed' }> |
  { readonly kind: 'exited'; readonly code: number | null; readonly reason?: string } |
  { readonly kind: 'error'; readonly reason: string };
export type SessionState = SessionKey & {
  readonly cursor: number; readonly status: Status; readonly lastActivityAt?: string;
  readonly currentTurn?: Extract<AgentStatus, { kind: 'running' }>;
  readonly lastTurnOutcome?: TurnOutcome | { readonly kind: 'unknown' }; readonly lastError?: LastError; readonly gap?: HistGap;
  readonly nativeFault?: { readonly kind: 'exited' | 'error' | 'blocked'; readonly since: number; readonly cursor: number };
  readonly pendingRequests: readonly (Omit<PendingRequest, 'body'> & { readonly kind: AppRequestKind })[];
};
type Native = { state?: string; reason?: string };
export type Fold = ReturnType<typeof initialFold>;

export function initialFold(key: SessionKey, cursor: number, gap?: HistGap, previous?: SessionState) {
  const state: SessionState = { ...key, cursor, gap, status: 'unknown', pendingRequests: [],
    lastActivityAt: previous?.lastActivityAt, lastTurnOutcome: previous?.lastTurnOutcome, lastError: previous?.lastError };
  return { state, inherited: key.runtime === 'tui' && previous?.currentTurn !== undefined,
    view: initialSessionView(key.nativeId), tasks: initialTaskState(key.nativeId), native: undefined as Native | undefined };
}

export function foldEntry(previous: Fold | undefined, entry: HistEntry): Fold {
  const { key, cursor, source } = entry;
  const prior = previous && previous.state.openId === key.openId ? previous
    : initialFold(key, cursor, previous?.state.gap, previous?.state);
  if (source !== 'oar-record') return { ...prior, state: { ...prior.state, cursor } };
  const record = entry.body as RawEvent;
  let view = reduceSessionView(prior.view, record, key.openId);
  const tasks = reduceTaskState(prior.tasks, record);
  const root = record.sessionId === key.nativeId && record.agentPath.length === 0;
  let native = prior.native;
  if (key.runtime === 'tui' && root && record.kind === 'frame') {
    const evidence = (record.body.native as { evidence?: Native & { snapshot?: Native } } | undefined)?.evidence;
    if (record.body.type === 'tui/status') native = evidence?.snapshot;
    if (record.body.type === 'tui/coverage') native = evidence;
  }
  const exit = root && record.kind === 'response' && record.body.kind === 'exited' ? record.body : undefined;
  const hostLost = key.runtime === 'codex-hosted' && exit?.code === 1 &&
    exit.reason?.split('\n').includes('Hosted Codex WebSocket disconnected');
  const pendingRequests = view.pendingRequests.map(({ body, ...request }) =>
    ({ ...request, kind: appRequestKind(request.type, body) })).filter(request => request.kind !== 'service');
  const outcome = view.status.kind === 'idle' ? view.status.lastTurnOutcome
    : record.kind === 'frame' ? turnEndAfter([record], record.seq - 1, key.nativeId) ?? undefined : undefined;
  const inheritedEnd = prior.inherited && (outcome !== undefined || native?.state === 'idle');
  if (inheritedEnd && view.status.kind === 'running' && view.status.requestId === undefined)
    view = { ...view, status: initialStatus, statusState: undefined, openTurn: -1 };
  if (inheritedEnd && native?.state === 'working') native = undefined;
  const currentTurn = view.status.kind === 'running' && !view.exited && native?.state !== 'closed' ? view.status : undefined;
  const background = [...tasks.tasks.values()]
    .some(task => task.background && !task.ambient && ['pending', 'running', 'paused'].includes(task.status));
  let status: Status = 'idle';
  if (hostLost || prior.state.status === 'unavailable') status = 'unavailable';
  else if (view.exited || native?.state === 'closed') status = 'exited';
  else if (view.status.kind === 'idle' && view.status.released) status = 'released';
  else if (native?.state === 'unknown') status = native.reason === 'PTY owner disconnected' ? 'disconnected' : 'unknown';
  else if (native?.state === 'error') status = 'error';
  else if (pendingRequests.length || native?.state === 'blocked') status = 'blocked';
  else if (native?.reason === '本轮已结束·等待后台') status = 'waiting-background';
  else if (currentTurn || native?.state === 'working') status = 'running';
  else if (background) status = 'waiting-background';
  else if (prior.state.gap && !native && !outcome) status = 'unknown';
  let lastError = prior.state.lastError;
  if (native !== prior.native && native?.state === 'error' && native.reason) lastError = { kind: 'error', reason: native.reason };
  if (exit && (exit.code !== 0 || exit.reason)) lastError = exit;
  if (outcome?.kind === 'failed' && outcome !== prior.state.lastTurnOutcome) lastError = outcome;
  const lastActivityAt = (prior.state.lastActivityAt ?? '') > entry.at ? prior.state.lastActivityAt : entry.at;
  const { nativeFault: previousFault, ...fields } = prior.state;
  const fault = status === 'exited' ? 'exited' : native?.state === 'error' || native?.state === 'blocked' ? native.state : undefined;
  const sameFault = previousFault?.kind === fault ? previousFault : undefined;
  const nativeFault: SessionState['nativeFault'] = status === 'unknown' || status === 'disconnected' ? previousFault : fault && {
    kind: fault, cursor: sameFault?.cursor ?? cursor,
    since: sameFault && prior.state.status !== 'unknown' && prior.state.status !== 'disconnected' ? sameFault.since : Date.parse(entry.at),
  };
  return { view, tasks, native, inherited: prior.inherited && !inheritedEnd, state: { ...fields, status, cursor, currentTurn,
    ...(nativeFault && { nativeFault }),
    pendingRequests, lastError, lastActivityAt, lastTurnOutcome: outcome ?? (inheritedEnd ? { kind: 'unknown' } : prior.state.lastTurnOutcome) } };
}
