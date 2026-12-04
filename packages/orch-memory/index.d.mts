export type MemoryBinding = {
  sessionId: string;
  principal: string;
  role: 'super' | 'auditor' | 'leader' | 'worker' | 'reviewer';
  project: string | null;
  cardId?: string | null;
};

type HistSource = { addr: string; turnId: string };
type MemoryEntry = {
  title: string;
  body: string;
  kind: 'ruling' | 'preference' | 'lesson';
  layer: 'shared' | 'private' | 'user' | 'cross_project';
  project?: string | null;
  checkedAt: string;
  source: { path: string };
  keywords?: string[];
};
type MemoryItem = Omit<MemoryEntry, 'source' | 'kind' | 'layer'> & { id: string; revision: number;
  kind: MemoryEntry['kind'] | 'candidate'; layer: MemoryEntry['layer'] | 'candidate';
  source: { path?: string; sha?: string; hist?: HistSource } };
type Row = { addr: string; sessionId: string; role: MemoryBinding['role']; project: string; binding: MemoryBinding };
type Turn = { id: string; startedAt: number; endedAt: string; status: 'completed'; reply: string;
  prompts: string[]; deliveryIds: string[] };
type Delivery = { id: string; target: { addr: string }; text: string; kind: 'user'; superPriority: true;
  received: true; completion: { nativeTurnId: string } };

// Declarations for the subset of the vendored JS entry used by Cube.
export function createMemory(options: { storageDir: string; project: string;
  evidence?: { root?: string }; report?: (message: string) => void }): {
  recall(binding: MemoryBinding, request: { mode: 'startup' }):
    Promise<{ rows: { id: string; line: string }[]; indexText: string; text: string; prompt: string }>;
  write(binding: MemoryBinding, request: { requestId: string; entry: MemoryEntry }):
    Promise<{ item: MemoryItem }>;
  get(binding: MemoryBinding, id: string): Promise<{ item: MemoryItem | null; seq: number | null }>;
  extract(input: { config: null; rows: Row[]; messages: Delivery[]; readTurns: (row: Row) => { turn: Turn }[] }): Promise<unknown>;
};
