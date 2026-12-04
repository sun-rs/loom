export type PtyState = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'closed' | 'unknown';

export interface PtyBinding {
  readonly coreId: string;
  readonly address: string;
  readonly createdMs: number;
  readonly pid: number;
  readonly programEpoch: string;
  readonly cwd: string;
  readonly nativeId: string;
  readonly profile: string;
}

export interface PtySnapshot {
  readonly binding: PtyBinding;
  /** Connection generation and source sequence together locate this observation. */
  readonly connection: number;
  readonly seq: number;
  readonly turn: number;
  readonly state: PtyState;
  readonly reason?: string;
  readonly approval?: { readonly requestId?: string; readonly summary: string };
  readonly observedAt?: number;
  readonly exitCode?: number | null;
}

export type PtyObservation =
  | { readonly kind: 'snapshot' | 'event'; readonly snapshot: PtySnapshot }
  | { readonly kind: 'gap'; readonly reason: string };

export type PtyEffect =
  | { readonly kind: 'accepted' }
  /** This operation definitely performed zero writes. */
  | { readonly kind: 'refused'; readonly reason: string }
  /** The operation's write effect cannot be established. */
  | { readonly kind: 'unknown'; readonly reason: string };

export type DraftState = 'empty' | 'exact' | 'blocked' | 'unknown';

export interface PtyHost {
  readonly binding: PtyBinding;
  /** This capability requires a same-instance, same-run check at the native stop point. */
  readonly conditionalInterrupt: boolean;
  status(): Promise<PtySnapshot>;
  /** Subscribe with an initial snapshot, ordered changes, and explicit coverage gaps. */
  subscribe(observer: (observation: PtyObservation) => void): () => void;
  /** Confirm a focused, unobstructed composer and either an empty or exact draft. */
  inspectDraft(expected: PtySnapshot, pastedText?: string): Promise<DraftState>;
  paste(expected: PtySnapshot, text: string): Promise<PtyEffect>;
  /** Recheck the staged draft before Enter. Report known preflight failures as zero writes. */
  submit(expected: PtySnapshot): Promise<PtyEffect>;
  /** Release temporary custody of the write channel without clearing the draft. */
  releaseWrite?(): void | Promise<void>;
  interrupt(expected: PtySnapshot): Promise<PtyEffect>;
  /** Explicitly authorized path for this binding. Null means no usable transcript. */
  nativeSessionFile(): Promise<string | null>;
  /** Release only the observation/control handle. Cleanup may be retried after a failure. */
  dispose?(): void | Promise<void>;
}

export function sameBinding(a: PtyBinding, b: PtyBinding): boolean {
  return a.coreId === b.coreId && a.address === b.address && a.createdMs === b.createdMs &&
    a.pid === b.pid && a.programEpoch === b.programEpoch && a.cwd === b.cwd &&
    a.nativeId === b.nativeId && a.profile === b.profile;
}

export function sameFence(a: PtySnapshot, b: PtySnapshot): boolean {
  return sameBinding(a.binding, b.binding) && a.connection === b.connection &&
    a.seq === b.seq && a.turn === b.turn && a.state === b.state;
}
