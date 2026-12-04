import { createCubeMemory, type CubeMemoryOptions } from '@loom/app-memory/cube';
import { createOrchestrator, type Orchestrator, type OrchestratorOptions } from '@loom/orch';
import type { IncidentOptions } from '@loom/orch-oa';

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
