import type { HistReader } from '@loom/cube-hist';
import { createMemory, type MemoryBinding } from '../index.mjs';
import { readHistoryTurns, readMailTurns, type HistoryOpen, type MemoryOutbox } from './history.ts';

export type { MemoryBinding } from '../index.mjs';
export type { HistoryBacklink, HistoryOpen } from './history.ts';

export type CubeMemoryOptions = {
  storageDir: string;
  project: string;
  evidenceRoot?: string;
  report?: (message: string) => void;
  // The host resolves the authenticated role and project for this exact open.
  bindingFor?: (key: HistoryOpen) => MemoryBinding | undefined;
};

export function createCubeMemory({ storageDir, project, evidenceRoot, report, bindingFor }: CubeMemoryOptions,
  history: () => Pick<HistReader, 'read'> | undefined, core?: MemoryOutbox) {
  const memory = createMemory({ storageDir, project, report, evidence: { root: evidenceRoot } });
  return {
    recall: (binding: MemoryBinding) => memory.recall(binding, { mode: 'startup' }),
    write: memory.write,
    get: memory.get,
    async importHistory(key: HistoryOpen) {
      if (!key.openId) return 0;
      const binding = bindingFor?.(key);
      if (!binding || binding.project !== project) return 0;
      const hist = history();
      if (!hist) return 0;
      const turns = [...readHistoryTurns(hist, key), ...readMailTurns(hist, key, core)];
      if (!turns.length) return 0;
      const addr = binding.sessionId;
      await memory.extract({ config: null, rows: [{ addr, sessionId: binding.sessionId, role: binding.role, project, binding }],
        readTurns: () => turns,
        messages: turns.map(({ turn }) => ({ id: turn.deliveryIds[0], target: { addr }, text: turn.prompts[0],
          kind: 'user', superPriority: true, received: true, completion: { nativeTurnId: turn.id } })),
      });
      return turns.length;
    },
  };
}
