// Structural subset of cube-hist's read API while the two packages develop in parallel.
export type SessionKey = { readonly runtime: string; readonly nativeId: string; readonly openId?: string };
export type HistEntry = {
  readonly type: 'entry'; readonly key: SessionKey; readonly cursor: number; readonly at: string;
  readonly source: 'oar-record' | 'oar-event' | 'native-pointer'; readonly body: unknown;
};
export type HistGap = {
  readonly type: 'gap'; readonly key: SessionKey; readonly from: number; readonly to: number;
  readonly reason: 'retention' | 'corrupt' | 'unknown';
};
export interface HistSource {
  sessions(): Iterable<{ key: SessionKey; lastCursor: number }>;
  read(options: { key: SessionKey; signal?: AbortSignal }): Iterable<HistEntry>;
  subscribe(options: { all: true; signal?: AbortSignal }): AsyncIterable<HistEntry | HistGap>;
}
