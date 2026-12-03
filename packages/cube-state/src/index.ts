import type { HistGap, HistReader, SessionKey } from '@loom/cube-hist';
import { foldEntry, initialFold, type Fold, type SessionState } from './project.ts';

export type { HistEntry, HistGap, SessionKey } from '@loom/cube-hist';
export type HistSource = Pick<HistReader, 'read' | 'sessions' | 'subscribe'>;
export type { SessionState } from './project.ts';
export type StateChange = { readonly previous?: SessionState; readonly current: SessionState };
type Listener = (change: StateChange) => void;
type Filter = (change: StateChange) => boolean;
const idOf = ({ runtime, nativeId }: SessionKey) => JSON.stringify([runtime, nativeId]);

export function createCubeState(hist: HistSource) {
  const states = new Map<string, Fold>();
  const listeners = new Set<{ listener: Listener; filter?: Filter }>();
  const controller = new AbortController();
  const { signal } = controller;
  const ready = Promise.withResolvers<void>();

  function rebuild(gap: HistGap): Fold {
    const { runtime, nativeId } = gap.key;
    let next: Fold | undefined;
    let expected = 1;
    for (const row of hist.read({ key: { runtime, nativeId }, signal })) {
      // An unavailable interval breaks attribution across it. Fold the readable suffix afresh.
      if (row.cursor > expected) next = initialFold(row.key, row.cursor, gap);
      next = foldEntry(next, row);
      expected = row.cursor + 1;
    }
    return next && next.state.cursor >= gap.to ? next : initialFold(gap.key, gap.to, gap);
  }

  const done = (async () => {
    const targets = new Map<string, number>();
    for (const row of hist.sessions()) targets.set(idOf(row.key), row.lastCursor);
    if (!targets.size) ready.resolve();
    for await (const row of hist.subscribe({ all: true, signal })) {
      if (signal.aborted) break;
      const id = idOf(row.key);
      const previous = states.get(id);
      const cursor = row.type === 'gap' ? row.to : row.cursor;
      if (previous && cursor <= previous.state.cursor) continue;
      const next = row.type === 'gap' ? rebuild(row) : foldEntry(previous, row);
      if (signal.aborted) break;
      states.set(id, next);
      if (targets.size) {
        if (next.state.cursor >= (targets.get(id) ?? Infinity)) targets.delete(id);
        if (!targets.size) ready.resolve();
        continue;
      }
      for (const { listener, filter } of listeners) {
        try {
          const change = structuredClone({ previous: previous?.state, current: next.state });
          if (!filter || filter(change)) listener(change);
        } catch { /* Subscriber failures must not interrupt indexing. */ }
      }
    }
    if (targets.size) {
      if (signal.aborted) ready.reject(signal.reason);
      else throw new Error('History ended before replay completed');
    }
  })();
  void done.catch(ready.reject);
  void ready.promise.catch(() => {});

  return {
    ready: ready.promise,
    done,
    snapshot: (): readonly SessionState[] => Array.from(states.values(), ({ state }) => structuredClone(state)),
    get: (key: SessionKey): SessionState | undefined => structuredClone(states.get(idOf(key))?.state),
    subscribe(listener: Listener, filter?: Filter): () => void {
      const registration = { listener, filter };
      listeners.add(registration);
      return () => { listeners.delete(registration); };
    },
    async close(): Promise<void> {
      controller.abort();
      listeners.clear();
      await done;
    },
  };
}
