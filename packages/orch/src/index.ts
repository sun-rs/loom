import type { CubeRegistry } from '@loom/cube';
import type { HistWriter } from '@loom/cube-hist';
import { createCubeState } from '@loom/cube-state';
import { connectStructuredMail, Coordinator, dispatchSessionAddress, OrchestrationDb, waitForQuestionAnswer, type CoordinatorOptions, type CoordinatorRuntime } from '@loom/orch-core';
import { cubeMailTransport } from '@loom/orch-delivery';
import { createSessionRoster, type SessionRoster } from '@loom/orch-session';
import { createCubeReminders, type RemindersOptions } from '@loom/orch-oa';

export { dispatchSessionAddress, sessionMailTaker, OrchestrationError, type DispatchContextRow, type OrchEvent } from '@loom/orch-core';

export function awaitQuestionAnswer(core: OrchestrationDb, questionId: string, timeoutMs: number, callerCurrent: () => boolean, signal: AbortSignal) {
  return waitForQuestionAnswer({ questionId, timeoutMs, callerCurrent, signal, closedMessage: 'Question is closed.',
    readQuestion: () => signal.aborted ? undefined : core.getQuestion(questionId),
    runtime: { getOrchestrationDb: () => core, notifyMessageArrived() {},
      waitForMessage: (_, { timeoutMs }) => new Promise<void>(resolve => {
        const stop = core.events.subscribe(finish);
        const timer = setTimeout(finish, timeoutMs);
        signal.addEventListener('abort', finish, { once: true });
        function finish() { stop(); clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); }
      }) },
  });
}

export type OrchestratorOptions = {
  cube: CubeRegistry;
  history: HistWriter | false;
  delivery?: {
    db: string;
    scheduling?: CoordinatorOptions & Partial<Pick<CoordinatorRuntime, 'permitsWorker' | 'createWorker' | 'releaseWorker'>>;
    confirmMs?: number;
    retryMs?: number;
    transportTimeoutMs?: number;
    onError?: (error: unknown) => void;
    /** Optionally hold delivery until the host has finished initializing this exact open. */
    readyForDelivery?: (key: Parameters<Parameters<CubeRegistry['onSession']>[1]>[0]) => Promise<boolean> | undefined;
  };
  oa?: RemindersOptions | false;
};

type OA = ReturnType<typeof createCubeReminders>;
export type Orchestrator = {
  cube: CubeRegistry;
  core?: OrchestrationDb;
  sessions?: SessionRoster;
  coordinator?: Pick<Coordinator, 'tick'>;
  delivery?: { close(): Promise<void> };
  oa?: Omit<OA, 'bind' | 'close'>;
};

export function createOrchestrator({ cube, history, delivery: options, oa: reminders }: OrchestratorOptions): Orchestrator {
  if (options && history === false) throw new Error('Delivery requires history');
  if (reminders && !options) throw new Error('OA requires delivery');
  if (!options || !history) return { cube };

  const transport = (binding: Parameters<typeof cubeMailTransport>[1]) =>
    cubeMailTransport(history, binding, options.transportTimeoutMs);
  const sessions = createSessionRoster(cube, history, target => transport(target).available());
  let core: OrchestrationDb | undefined;
  const state = createCubeState(history);
  const attached = new Set<() => void>();
  const closing = new Set<Promise<unknown>>();
  let oa: OA | undefined;
  try {
    const db = core = new OrchestrationDb(options.db, sessions);
    const coordinator = new Coordinator(db, {
      candidates: sessions.candidates,
      permitsWorker: options.scheduling?.permitsWorker ?? (() => true),
      createWorker: options.scheduling?.createWorker,
      releaseWorker: options.scheduling?.releaseWorker ?? (async () => {}),
      async workerExitReason(dispatch) {
        await state.ready;
        const current = state.snapshot().find(row => row.openId === dispatch.process_incarnation &&
          dispatchSessionAddress(row) === dispatch.assignee_handle);
        if (current?.status === 'exited') return current.lastError?.reason ?? 'Worker process exited';
      },
      async startWorker({ dispatch, task, target, gate, inputId }) {
        const resolved = sessions.resolveTarget(target, { openId: target.openId });
        if (resolved.kind !== 'live') return 'refused';
        const channel = transport(resolved.target);
        if (!channel.available()) return 'refused';
        const context = JSON.stringify({ runId: dispatch.run_id, taskId: task.id, dispatchId: dispatch.id, decision: gate?.resolution });
        const write = await channel.send({ inputId, baseline: channel.baseline(), prompt: `[Orca task ${context}]\n${task.spec}` });
        return write.kind === 'absent' ? 'refused' : write.kind;
      },
    }, options.scheduling);
    if (reminders) oa = createCubeReminders({ ...reminders, state, history, core: db });
    const detach = cube.onSession(history, (key, session, cursor) => {
      let stopMonitoring: (() => void) | undefined;
      let stopMail: (() => Promise<unknown>) | undefined;
      const unbind = () => {
        if (!attached.delete(unbind)) return;
        if (stopMail) {
          const done = stopMail().finally(() => closing.delete(done));
          closing.add(done);
        }
        stopMonitoring?.();
      };
      const bind = () => {
        if (!attached.has(unbind)) return;
        try {
          stopMonitoring = oa?.bind(key, cursor);
          const channel = transport({ key, session });
          stopMail = connectStructuredMail(db, { ...channel, available: () =>
            sessions.generation(key, key.openId) === 'current' && channel.available() }, options);
        } catch (error) { unbind(); throw error; }
      };
      attached.add(unbind);
      const ready = options.readyForDelivery?.(key);
      if (ready) void ready.then(accepted => { if (accepted) bind(); }).catch(options.onError ?? (error => process.emitWarning(String(error))));
      else bind();
      return unbind;
    });
    let close: Promise<void> | undefined;
    const delivery = { close: () => close ??= (async () => {
      detach();
      sessions.close();
      try { for (const unbind of attached) unbind(); }
      finally {
        try { oa?.close(); }
        finally {
          try { await Promise.all([...closing, state.close()]); } finally { db.close(); }
        }
      }
    })() };
    return { cube, core: db, sessions, coordinator, delivery, oa };
  } catch (error) {
    try { oa?.close(); } finally { sessions.close(); core?.close(); void state.close(); }
    throw error;
  }
}
