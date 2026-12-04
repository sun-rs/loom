import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createCubeMemory, type CubeMemoryOptions } from '@loom/app-memory/cube';
import { cubeRuntimes, isTuiSession, type CubeRegistry } from '@loom/cube';
import { createOrchestrator, dispatchSessionAddress, type Orchestrator, type OrchestratorOptions } from '@loom/orch';
import type { IncidentOptions } from '@loom/orch-oa';
import { roleCore } from '../lib/role-skill.mjs';

export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from '@loom/app-memory/cube';

export type AppOrchestratorOptions = OrchestratorOptions & { memory?: CubeMemoryOptions | false };
export type AppOrchestrator = Orchestrator & { memory?: ReturnType<typeof createCubeMemory> };

export function createAppOrchestrator({ memory, ...options }: AppOrchestratorOptions): AppOrchestrator {
  let core: Orchestrator['core'];
  const recall = memory ? createCubeMemory(memory, () => options.history || undefined, {
    events: { read: after => core?.events.read(after) ?? [] },
    getMessageById: id => core?.getMessageById(id),
  }) : undefined;
  const orch = createOrchestrator(options);
  core = orch.core;
  return { ...orch, memory: recall };
}

type Address = Parameters<IncidentOptions['escalation']>[0];
export type LoomIncidentOptions = Omit<IncidentOptions, 'escalation' | 'finalRecipient' | 'finalNotifier'> & {
  peer: Address | ((owner: Address) => Address);
  super: Address;
  notifyUser?: IncidentOptions['finalNotifier'];
};

export function loomIncidentOptions({ peer, super: supervisor, notifyUser, ...options }: LoomIncidentOptions): IncidentOptions {
  return { ...options, escalation: owner => [typeof peer === 'function' ? peer(owner) : peer, supervisor],
    finalRecipient: 'user', finalNotifier: notifyUser };
}

type Observe = Parameters<CubeRegistry['onSession']>[1];
type Key = Readonly<Parameters<Observe>[0]>;
type Session = Parameters<Observe>[1];
type Sessions = NonNullable<Orchestrator['sessions']>;
type Core = NonNullable<Orchestrator['core']>;
type Caller = NonNullable<ReturnType<Sessions['bind']>>;
type Report = Parameters<Core['settleWorkerReport']>[0];
type LiveOrch = Required<Pick<Orchestrator, 'core' | 'sessions' | 'coordinator' | 'delivery'>>;
const actions = { super: 'decision', auditor: 'review', leader: 'dispatch', worker: 'report' } as const;
export type Role = keyof typeof actions;
export type RoleAction = typeof actions[Role];
export type RoleSlot = { id: string } & ({ role: 'super' | 'auditor'; runId?: string } |
  { role: 'leader' | 'worker'; runId: string });
type Scope = { project: string; runId?: string; dispatchId?: string; taskId?: string };
export type RoleBinding = Readonly<{ id: string; role: Role; project: string; runId?: string; key: Key; generation: string }>;
type Active = { binding: RoleBinding; caller: Caller; session: Session; consumerGeneration?: number };
type Pending = { keys: Key[]; ready: PromiseWithResolvers<boolean> };
type OA = Exclude<AppOrchestratorOptions['oa'], false | undefined>;
export type LoomAppOptions = {
  project: string;
  cube?: CubeRegistry;
  history: Exclude<AppOrchestratorOptions['history'], false>;
  delivery: Omit<NonNullable<AppOrchestratorOptions['delivery']>, 'readyForDelivery'>;
  memory?: Omit<CubeMemoryOptions, 'bindingFor' | 'project'> | false;
  oa?: false | (Omit<OA, 'incidents'> & { incidents?: Omit<IncidentOptions, 'escalation' | 'finalRecipient'> | false });
};

async function awaitNativeIdle(session: Session) {
  if (!isTuiSession(session) || session.nativeStatus().state === 'idle') return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const check = () => {
    const state = session.nativeStatus().state;
    if (state === 'idle' || state === 'closed' || 'released' in session.status().value) resolve();
  };
  const unsubscribe = session.rawEvents(check, session.cursor());
  const timer = setTimeout(resolve, 10_000);
  try { check(); await promise; } finally { clearTimeout(timer); unsubscribe(); }
  if (session.nativeStatus().state !== 'idle') throw new Error('Role startup requires native idle');
}

export function createLoomApp({ project, history, cube = cubeRuntimes({ history }), delivery, oa, memory }: LoomAppOptions) {
  if (!project.trim()) throw new Error('Loom requires a project');
  const active = new Map<string, Active>();
  const opening = new AsyncLocalStorage<Pending>();
  const changing = new Map<string, Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const scheduling = delivery.scheduling;
  const app = createAppOrchestrator({ cube, history, delivery: { ...delivery, readyForDelivery(key) {
    const pending = opening.getStore();
    if (!pending) return Promise.resolve(false);
    pending.keys.push(key);
    return pending.ready.promise;
  }, scheduling: { ...scheduling,
    permitsWorker(runId, key) {
      const actor = forKey(key);
      return actor?.role === 'worker' && actor.runId === runId && (scheduling?.permitsWorker?.(runId, key) ?? true);
    },
  } }, oa: oa && { ...oa, incidents: oa.incidents === false ? false : {
    ...oa.incidents, escalation: escalationOf, finalRecipient: 'user',
  } }, memory: memory && { ...memory, project, bindingFor(key) {
    const actor = forKey(key);
    return actor && { sessionId: key.nativeId, principal: actor.id, role: actor.role, project };
  } } });
  const { core, sessions, coordinator, delivery: transport } = app;
  if (!core || !sessions || !coordinator || !transport) throw new Error('Loom requires Orch delivery and history');
  const live: LiveOrch = { core, sessions, coordinator, delivery: transport };

  function coordinatedRun(runId: string, key: Key) {
    return core!.getCoordinatedRun({ orcaSessionId: dispatchSessionAddress(key), paneKey: null, terminalHandle: null }, runId);
  }
  function who(evidence: unknown) {
    if (closing) return;
    const current = sessions!.authenticateCaller(evidence);
    const entry = current && [...active.values()].find(({ caller }) => caller === current);
    if (!entry || 'released' in entry.session.status().value) return;
    const { binding, consumerGeneration } = entry;
    if (binding.role === 'leader') {
      const run = coordinatedRun(binding.runId!, binding.key);
      if (!run || run.consumer_generation !== consumerGeneration) return;
    }
    return binding;
  }
  function forKey(key: Address & { openId?: string }) {
    const match = [...active.values()].find(({ binding }) => binding.key.openId === key.openId &&
      dispatchSessionAddress(binding.key) === dispatchSessionAddress(key));
    return who(match?.caller);
  }
  function show(): RoleBinding[] {
    return [...active.values()].flatMap(({ caller }) => who(caller) ?? []);
  }
  function authorize(evidence: unknown, action: RoleAction, scope: Scope): boolean {
    const actor = who(evidence);
    if (!actor || actions[actor.role] !== action || scope.project !== project ||
        (actor.runId !== undefined && actor.runId !== scope.runId)) return false;
    if (action !== 'report') return true;
    const dispatch = scope.dispatchId && core!.getDispatchContextById(scope.dispatchId);
    return Boolean(dispatch && dispatch.run_id === scope.runId && dispatch.task_id === scope.taskId &&
      core!.getDispatchContext(dispatch.task_id)?.id === dispatch.id && dispatch.process_incarnation === actor.key.openId &&
      dispatch.assignee_handle === dispatchSessionAddress(actor.key));
  }
  function escalationOf(owner: Address): Address[] {
    const roster = show();
    const origin = roster.find(({ key }) => dispatchSessionAddress(key) === dispatchSessionAddress(owner));
    const candidates = roster.filter(actor => actor !== origin && (!origin?.runId || !actor.runId || actor.runId === origin.runId));
    const peer = candidates.find(({ role }) => role === 'auditor') ?? candidates.find(({ role }) => role === 'leader');
    return [peer, candidates.find(({ role }) => role === 'super')].flatMap(actor => actor ?
      [{ runtime: actor.key.runtime, nativeId: actor.key.nativeId }] : []);
  }
  function assertReleasable(entry?: Active) {
    if (entry && core!.findActiveDispatchForAssignee(dispatchSessionAddress(entry.binding.key))) {
      throw new Error('Role has an active dispatch');
    }
  }
  async function change<T>(id: string, action: () => Promise<T>) {
    if (closing || changing.has(id)) throw new Error('Role slot is unavailable');
    const work = Promise.resolve().then(() => {
      if (closing) throw new Error('Loom app is closed');
      return action();
    });
    changing.set(id, work);
    try { return await work; } finally { changing.delete(id); }
  }
  async function release(entry: Active) {
    assertReleasable(entry);
    sessions!.unbind(entry.caller);
    await entry.session.dispose();
    active.delete(entry.binding.id);
  }
  function start({ id, role, runId }: RoleSlot, open: () => Promise<Session>, input = ''): Promise<Caller> {
    return change(id, async () => {
      const prior = active.get(id);
      if (!id.trim() || ((role === 'leader' || role === 'worker') && !runId) || (runId !== undefined && !core!.getRun(runId))) {
        throw new Error('Role slot is unavailable');
      }
      if (prior && (prior.binding.role !== role || prior.binding.runId !== runId)) throw new Error('Role slot scope changed');
      assertReleasable(prior);
      const generation = randomUUID(), prompt = [roleCore(role), input].filter(Boolean).join('\n\n');
      const pending: Pending = { keys: [], ready: Promise.withResolvers<boolean>() };
      let session: Session | undefined;
      try {
        session = await opening.run(pending, open);
        const [key] = pending.keys;
        if (closing || pending.keys.length !== 1 || key.nativeId !== session.id) throw new Error('Missing current runtime observation');
        await awaitNativeIdle(session);
        const target = sessions!.resolveTarget(key, { openId: key.openId });
        if (closing || target.kind !== 'live' || [...active.values()].some(entry => entry !== prior &&
            dispatchSessionAddress(entry.binding.key) === dispatchSessionAddress(key))) throw new Error('Runtime observation is unavailable');
        const sent = await session.prompt(prompt, { inputId: generation, origin: { kind: 'notification' } });
        if (closing || sent.kind !== 'accepted') throw new Error('Role startup was not accepted');
        if (prior) await release(prior);
        if (closing) throw new Error('App closed during role startup');
        const caller = sessions!.bind(target.target);
        if (!caller) throw new Error('Runtime observation was replaced');
        let consumerGeneration: number | undefined;
        if (role === 'leader') {
          const run = coordinatedRun(runId, caller.key) ??
            core!.bindRun({ runId, coordinatorOrcaSessionId: dispatchSessionAddress(caller.key) });
          if (!run) throw new Error('Run is unavailable');
          consumerGeneration = run.consumer_generation;
        }
        active.set(id, { binding: Object.freeze({ id, role, runId, project, key: caller.key, generation }), caller, session, consumerGeneration });
        pending.ready.resolve(true);
        return caller;
      } catch (error) { await session?.dispose(); throw error; }
      finally { pending.ready.resolve(false); }
    });
  }
  const roles = { start, show, who, authorize, escalationOf,
    stop: (id: string) => change(id, async () => {
      const entry = active.get(id);
      if (entry) await release(entry);
      return Boolean(entry);
    }),
    dispatch(evidence: unknown, runId: string): ReturnType<LiveOrch['coordinator']['tick']> {
      if (!authorize(evidence, 'dispatch', { project, runId })) throw new Error('Role is not authorized to dispatch');
      return coordinator.tick(runId);
    },
    report(params: Report): ReturnType<Core['settleWorkerReport']> {
      const runId = core.getTask(params.taskId)?.run_id;
      if (!authorize(params.callerEvidence, 'report', { ...params, project, runId })) throw new Error('Role is not authorized to report');
      return core.settleWorkerReport(params);
    },
  };
  return Object.assign(app, live, { roles, close: () => closing ??= (async () => {
    await Promise.allSettled(changing.values());
    try { await transport.close(); }
    finally { const entries = [...active.values()]; active.clear(); await Promise.all(entries.map(({ session }) => session.dispose())); }
  })() });
}
