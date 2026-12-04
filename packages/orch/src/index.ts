import type { CubeRegistry } from '@loom/cube';
import type { HistWriter } from '@loom/cube-hist';
import { createCubeState } from '@loom/cube-state';
import { connectStructuredMail, Coordinator, dispatchSessionAddress, OrchestrationDb, type CoordinatorOptions, type CoordinatorRuntime } from '@loom/orch-core';
import { cubeMailTransport } from '@loom/orch-delivery';
import { createSessionRoster, type SessionRoster } from '@loom/orch-session';
import { createCubeMemory, type CubeMemoryOptions } from '@loom/orch-memory/cube';
import { createCubeReminders, type RemindersOptions } from '@loom/orch-oa';

export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from '@loom/orch-memory/cube';
export { dispatchSessionAddress, sessionMailTaker, type DispatchContextRow, type OrchEvent } from '@loom/orch-core';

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
  };
  oa?: RemindersOptions | false;
  memory?: CubeMemoryOptions | false;
};

type OA = ReturnType<typeof createCubeReminders>;
export type Orchestrator = {
  cube: CubeRegistry;
  core?: OrchestrationDb;
  sessions?: SessionRoster;
  coordinator?: Pick<Coordinator, 'tick'>;
  delivery?: { close(): Promise<void> };
  oa?: Omit<OA, 'bind' | 'close'>;
  memory?: ReturnType<typeof createCubeMemory>;
};

export function createOrchestrator({ cube, history, delivery: options, oa: reminders, memory }: OrchestratorOptions): Orchestrator {
  if (options && history === false) throw new Error('Delivery requires history');
  if (reminders && !options) throw new Error('OA requires delivery');
  const recall = (core?: OrchestrationDb) => memory ? createCubeMemory(memory, () => history || undefined, core) : undefined;
  if (!options || !history) return { cube, memory: recall() };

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
    const memoryService = recall(db);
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
      const stopMonitoring = oa?.bind(key, cursor);
      const stopMail = connectStructuredMail(db, transport({ key, session }), options);
      const unbind = () => {
        if (!attached.delete(unbind)) return;
        const done = stopMail().finally(() => closing.delete(done));
        closing.add(done);
        stopMonitoring?.();
      };
      attached.add(unbind);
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
    return { cube, core: db, sessions, coordinator, delivery, oa, memory: memoryService };
  } catch (error) {
    try { oa?.close(); } finally { sessions.close(); core?.close(); void state.close(); }
    throw error;
  }
}
