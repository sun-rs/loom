import type { CubeRegistry } from '@loom/cube';
import type { HistWriter } from '@loom/cube-hist';
import { createCubeState } from '@loom/cube-state';
import { connectStructuredMail, type OrchestrationDb } from '@loom/orch-core';
import { cubeMailTransport } from '@loom/orch-delivery';
import { createCubeMemory, type CubeMemoryOptions } from '@loom/orch-memory/cube';
import { createCubeReminders, type RemindersOptions } from '@loom/orch-oa';

export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from '@loom/orch-memory/cube';

export type OrchestratorOptions = {
  cube: CubeRegistry;
  history: HistWriter | false;
  delivery?: {
    db: OrchestrationDb;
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
  delivery?: { close(): Promise<void> };
  oa?: Omit<OA, 'bind' | 'close'>;
  memory?: ReturnType<typeof createCubeMemory>;
};

export function createOrchestrator({ cube, history, delivery: options, oa: reminders, memory }: OrchestratorOptions): Orchestrator {
  if (options && history === false) throw new Error('Delivery requires history');
  if (reminders && !options) throw new Error('OA requires delivery');
  const recall = memory ? createCubeMemory(memory, () => history || undefined) : undefined;
  if (!options || !history) return { cube, memory: recall };

  const state = reminders ? createCubeState(history) : undefined;
  const attached = new Set<() => void>();
  const closing = new Set<Promise<unknown>>();
  let oa: OA | undefined;
  try {
    if (reminders && state) oa = createCubeReminders({ ...reminders, state, history, core: options.db });
    const detach = cube.onSession(history, (key, session, cursor) => {
      const stopMonitoring = oa?.bind(key, cursor);
      const stopMail = connectStructuredMail(options.db, cubeMailTransport(history, { key, session }, options.transportTimeoutMs), options);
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
      try { for (const unbind of attached) unbind(); }
      finally {
        try { oa?.close(); } finally { await Promise.all([...closing, state?.close()]); }
      }
    })() };
    return { cube, delivery, oa, memory: recall };
  } catch (error) {
    try { oa?.close(); } finally { void state?.close(); }
    throw error;
  }
}
