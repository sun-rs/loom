import type { CubeRegistry } from '@loom/cube';
import type { HistWriter } from '@loom/cube-hist';
import { createCubeState } from '@loom/cube-state';
import { createCubeDelivery, type DeliveryOptions } from '@loom/orch-delivery';
import { createCubeMemory, type CubeMemoryOptions } from '@loom/orch-memory/cube';
import { createCubeReminders, type RemindersOptions } from '@loom/orch-oa';

export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from '@loom/orch-memory/cube';

export type OrchestratorOptions = {
  cube: CubeRegistry;
  history: HistWriter | false;
  delivery?: Omit<DeliveryOptions, 'history'>;
  oa?: RemindersOptions | false;
  memory?: CubeMemoryOptions | false;
};

type Delivery = ReturnType<typeof createCubeDelivery>;
type OA = ReturnType<typeof createCubeReminders>;

export type Orchestrator = {
  cube: CubeRegistry;
  delivery?: Delivery;
  oa?: Omit<OA, 'bind' | 'close' | 'onDeliveryEvent'>;
  memory?: ReturnType<typeof createCubeMemory>;
};

export function createOrchestrator({ cube, history, delivery: deliveryOptions, oa: oaOptions, memory }: OrchestratorOptions): Orchestrator {
  if (deliveryOptions && history === false) throw new Error('Delivery requires history');
  if (oaOptions && !deliveryOptions) throw new Error('OA requires delivery');

  let oa: OA | undefined;
  const delivery = deliveryOptions && history ? createCubeDelivery({ ...deliveryOptions, history,
    onEvent: oaOptions ? event => {
      oa?.onDeliveryEvent(event);
      return deliveryOptions.onEvent?.(event);
    } : deliveryOptions.onEvent }) : undefined;
  let unsubscribe: (() => void) | undefined;
  if (delivery) {
    const closeDelivery = delivery.close;
    if (oaOptions && history) {
      const state = createCubeState(history);
      try { oa = createCubeReminders({ ...oaOptions, state, history, delivery }); }
      catch (error) { void Promise.allSettled([closeDelivery(), state.close()]); throw error; }
      const closeOA = oa.close;
      let closing: Promise<void> | undefined;
      delivery.close = () => closing ??= (async () => {
        unsubscribe?.();
        try { closeOA(); } finally { await Promise.all([closeDelivery(), state.close()]); }
      })();
    } else {
      delivery.close = () => { unsubscribe?.(); return closeDelivery(); };
    }
  }

  try {
    if (delivery && history) {
      unsubscribe = cube.onSession(history, (key, session, cursor) => {
        const unbind = delivery.bind(key, session);
        try {
          const stopMonitoring = oa?.bind(key, cursor);
          return () => { try { stopMonitoring?.(); } finally { unbind(); } };
        } catch (error) { unbind(); throw error; }
      });
    }
    return { cube, delivery, oa, memory: memory ? createCubeMemory(memory, () => history || undefined) : undefined };
  } catch (error) {
    void delivery?.close().catch(() => {});
    throw error;
  }
}
