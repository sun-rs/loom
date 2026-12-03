import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { deserialize } from 'node:v8';
import type { Event, Session } from '@botiverse/oar';
import { openStore } from './store.ts';

export type SessionKey = { runtime: string; nativeId: string; openId?: string };
export type HistEntry = {
  type: 'entry'; key: SessionKey; cursor: number; at: string;
  source: 'oar-record' | 'oar-event' | 'native-pointer'; body: unknown;
};
export type HistGap = { type: 'gap'; key: SessionKey; from: number; to: number; reason: 'retention' | 'corrupt' | 'unknown' };
export type HistSession = { key: SessionKey; firstCursor: number; lastCursor: number; lastAt: string; segments: number };
export type ReadOptions = { key: SessionKey; from?: number; to?: number; limit?: number; signal?: AbortSignal };
export type SubscribeOptions = ({ key: SessionKey; all?: never } | { all: true; key?: never }) & {
  fromCursor?: number; signal?: AbortSignal;
};
export type HistReader = {
  read(options: ReadOptions): IterableIterator<HistEntry>;
  subscribe(options: SubscribeOptions): AsyncIterableIterator<HistEntry | HistGap>;
  sessions(): HistSession[];
  close(): void;
};
export type HistWriter = HistReader & { attach(session: Session, key: SessionKey): Promise<() => void> };
type WriterOptions = { readOnly?: false; ttlMs?: number };
const PAGE = 128;
const MAX_CURSOR = Number.MAX_SAFE_INTEGER;
const logicalKey = ({ runtime, nativeId }: SessionKey) => ({ runtime, nativeId });
const keyId = (key: SessionKey) => JSON.stringify([key.runtime, key.nativeId]);

export function openHist(path: string, options: { readOnly: true }): HistReader;
export function openHist(path: string, options?: WriterOptions): HistWriter;
export function openHist(path: string, options: WriterOptions | { readOnly: true } = {}): HistReader | HistWriter {
  const ttl = options.readOnly ? undefined : options.ttlMs ?? 30 * 24 * 60 * 60 * 1000;
  if (ttl !== undefined && ttl !== Infinity && (!Number.isSafeInteger(ttl) || ttl < 1)) {
    throw new RangeError('history ttlMs must be a positive integer or Infinity');
  }
  const store = openStore(path, options.readOnly === true);
  const closed = new AbortController();
  const attached = new Map<string, () => void>();
  let retention: NodeJS.Timeout | undefined;
  const report = (error: unknown) => process.emitWarning(String(error), { code: 'CUBE_HIST_WRITE' });
  const sessions = (): HistSession[] =>
    store.sessions().map(({ runtime, nativeId, ...head }) => ({ key: { runtime, nativeId }, ...head }));

  function* page(key: SessionKey, from: number, to: number): IterableIterator<HistEntry | HistGap> {
    const rows = store.page(key, from, to, PAGE);
    const head = rows[0];
    if (!head) return;
    const end = Math.min(to, head.lastCursor);
    if (from <= Math.min(end, head.pruned)) {
      const gapEnd = Math.min(end, head.pruned);
      yield { type: 'gap', key, from, to: gapEnd, reason: 'retention' };
      from = gapEnd + 1;
    }
    for (const row of rows) {
      if (row.cursor === null) break;
      if (row.cursor > from) yield { type: 'gap', key, from, to: row.cursor - 1, reason: 'unknown' };
      from = row.cursor + 1;
      const segment = { ...key, openId: row.openId };
      let body: unknown;
      try { body = deserialize(row.body); }
      catch {
        yield { type: 'gap', key: segment, from: row.cursor, to: row.cursor, reason: 'corrupt' };
        continue;
      }
      yield { type: 'entry', key: segment, cursor: row.cursor, at: row.at, source: row.source, body };
    }
    if (rows.length < PAGE && from <= end) yield { type: 'gap', key, from, to: end, reason: 'unknown' };
  }

  function* scan(key: SessionKey, from: number, to: number, signal: AbortSignal) {
    while (from <= to && !signal.aborted) {
      let next = from;
      for (const item of page(key, from, to)) {
        if (signal.aborted) return;
        next = (item.type === 'entry' ? item.cursor : item.to) + 1;
        yield item;
      }
      if (next === from) return;
      from = next;
    }
  }

  const reader: HistReader = {
    *read({ key, from = 1, to = MAX_CURSOR, limit = Infinity, signal }) {
      const stop = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
      if (stop.aborted || limit <= 0) return;
      for (const item of scan(logicalKey(key), Math.max(1, from), Math.min(to, store.last(key)), stop)) {
        if (item.type !== 'entry') continue;
        yield item;
        if (--limit <= 0) return;
      }
    },
    async *subscribe({ key, fromCursor = 0, signal }) {
      const stop = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
      if (stop.aborted) return;
      fromCursor = Math.max(0, fromCursor);
      const scoped = key && logicalKey(key);
      const targets = (replay: boolean) =>
        scoped ? [{ key: scoped, lastCursor: replay ? store.last(scoped) : MAX_CURSOR }] : sessions();
      const positions = new Map<string, number>();
      for (const target of targets(true)) {
        const id = keyId(target.key);
        positions.set(id, fromCursor);
        for (const item of scan(target.key, fromCursor + 1, target.lastCursor, stop)) {
          positions.set(id, item.type === 'entry' ? item.cursor : item.to);
          yield item;
        }
      }
      while (!stop.aborted) {
        let progressed = false;
        for (const target of targets(false)) {
          const id = keyId(target.key);
          const from = (positions.get(id) ?? 0) + 1;
          for (const item of page(target.key, from, target.lastCursor)) {
            if (stop.aborted) return;
            positions.set(id, item.type === 'entry' ? item.cursor : item.to);
            progressed = true;
            yield item;
          }
          if (stop.aborted) return;
        }
        if (!progressed) {
          try { await delay(40, undefined, { signal: stop }); }
          catch (error) { if (!stop.aborted) throw error; }
        }
      }
    },
    sessions,
    close() {
      if (closed.signal.aborted) return;
      closed.abort();
      clearInterval(retention);
      for (const detach of attached.values()) detach();
      store.close();
    },
  };
  if (ttl === undefined) return reader;
  if (ttl !== Infinity) {
    const prune = () => store.prune(Date.now() - ttl, attached.keys());
    try { prune(); } catch (error) { reader.close(); throw error; }
    retention = setInterval(() => { try { prune(); } catch (error) { report(error); } },
      Math.max(20, Math.min(60_000, ttl))).unref();
  }
  return {
    ...reader,
    async attach(session, key) {
      closed.signal.throwIfAborted();
      const id = keyId(key);
      if (attached.has(id)) throw new Error('history already attached to this session key');
      const sessionOpenId = 'openId' in session && typeof session.openId === 'string' ? session.openId : undefined;
      const segment = { ...logicalKey(key), openId: key.openId ?? sessionOpenId ?? randomUUID() };
      const pending = new Map<number, Event[]>();
      const stops: (() => void)[] = [];
      let active = true;
      let attaching = true;
      let failure: unknown;
      let pointerWork = Promise.resolve();
      let previous: { path: string; offset: number } | undefined;
      const detach = () => {
        if (!active) return;
        active = false;
        for (const stop of stops) stop();
        pending.clear();
        attached.delete(id);
      };
      const refreshPointer = () => {
        if (segment.runtime !== 'tui' || !session.nativeSessionFile) return;
        pointerWork = pointerWork.then(async () => {
          if (!active) return;
          const path = await session.nativeSessionFile?.();
          const stat = path ? await lstat(path).catch(() => undefined) : undefined;
          if (!active || !path || !stat?.isFile()) return;
          const body = { path, offset: stat.size };
          if (previous?.path === path && previous.offset === body.offset) return;
          store.append(segment, new Date().toISOString(), [{ source: 'native-pointer', body }]);
          previous = body;
        }).catch(error => { if (active) report(error); });
        return pointerWork;
      };
      attached.set(id, detach);
      const cursor = { sessionId: session.id, afterSeq: -1 };
      try {
        // OAR dispatches uncoalesced events synchronously in observer registration order.
        stops.push(session.events(event => {
          const events = pending.get(event.seq) ?? [];
          events.push(event);
          pending.set(event.seq, events);
        }, { cursor }));
        stops.push(session.rawEvents(record => {
          if (failure !== undefined) return;
          const events = pending.get(record.seq) ?? [];
          pending.delete(record.seq);
          try {
            store.append(segment, new Date(record.receivedAt).toISOString(), [
              { source: 'oar-record', body: record },
              ...events.map(body => ({ source: 'oar-event' as const, body })),
            ]);
            if (!attaching && events.some(event => event.kind === 'turn_ended')) void refreshPointer();
          } catch (error) {
            if (attaching) failure = error;
            else { detach(); report(error); }
          }
        }, cursor));
        await refreshPointer();
        closed.signal.throwIfAborted();
        if (failure !== undefined) throw failure;
        attaching = false;
        return detach;
      } catch (error) { detach(); throw error; }
    },
  } satisfies HistWriter;
}
