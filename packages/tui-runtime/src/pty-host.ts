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

/** HOST-2 `write-receipts.ts`, shared structurally through the holder send port. */
export type WriteStage = 'paste' | 'submit';
export type WriteReceipt =
  | { outcome: 'full'; requested: number; written: number }
  | { outcome: 'zero'; requested: number; written: 0; reason: string }
  | { outcome: 'partial'; requested: number; written: number; reason: 'partial_write' }
  | { outcome: 'unknown'; requested: number | null; written: null; reason: string };
export type ActionReceipts = Readonly<Record<WriteStage, WriteReceipt>>;

export type HolderSendResult = ActionReceipts & {
  actionId: string
  outcome: 'zero' | 'pasted' | 'submitted' | 'unknown'
}

export interface PtyHost {
  readonly binding: PtyBinding;
  /** This capability requires a same-instance, same-run check at the native stop point. */
  readonly conditionalInterrupt: boolean;
  readonly nativeInterrupt?: boolean;
  readonly durableSendReceipts?: boolean;
  status(): Promise<PtySnapshot>;
  /** Subscribe with an initial snapshot, ordered changes, and explicit coverage gaps. */
  subscribe(observer: (observation: PtyObservation) => void): () => void;
  /** The holder owns verification, both writes and the durable action receipt. */
  send(sessionId: string, actionId: string, text: string, expect: PtySnapshot): Promise<HolderSendResult>;
  getSendReceipt?(sessionId: string, actionId: string, signal?: AbortSignal): Promise<HolderSendResult>;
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
