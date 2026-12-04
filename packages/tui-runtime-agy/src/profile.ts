import type { TokenTotals, TurnOutcome } from '@botiverse/oar';
import type { PtyBinding, PtySnapshot } from './pty-host.ts';

export interface NativePosition {
  readonly generation: string;
  readonly start: number;
  readonly end: number;
}

interface NativeEntryBase {
  readonly id: string;
  readonly parentId: string | null;
  readonly position: NativePosition;
  /** Native original timestamp, in epoch milliseconds. */
  readonly observedAt?: number;
  /** Width of the timestamp interval, starting at observedAt. Omitted for millisecond precision. */
  readonly observedAtPrecisionMs?: number;
  /** Native monotonic position when the format numbers its entries. */
  readonly sequence?: number;
  readonly usage?: TokenTotals | null;
}

export type NativeEntry =
  | (NativeEntryBase & { readonly kind: 'input'; readonly text: string })
  | (NativeEntryBase & { readonly kind: 'boundary' })
  | (NativeEntryBase & { readonly kind: 'link' })
  | (NativeEntryBase & { readonly kind: 'neutral' })
  | (NativeEntryBase & {
      readonly kind: 'end';
      readonly outcome: TurnOutcome;
      readonly messageId?: string;
      readonly text?: string;
    });

export type NativeEnd = Extract<NativeEntry, { kind: 'end' }>;

/** A derived end has its own identity and refers to a separate native record. */
export type DerivedNativeEnd = Omit<NativeEnd, 'parentId' | 'position'> & {
  readonly anchor: { readonly id: string; readonly position: NativePosition };
};

export interface NativeTurnEvidence {
  readonly input: Extract<NativeEntry, { kind: 'input' }>;
  /** Entries in the root's candidate window. A derived end must anchor to an entry connected to the input. */
  readonly entries: readonly NativeEntry[];
  readonly started: PtySnapshot;
  readonly boundary: PtySnapshot;
}

export interface TuiProfile {
  readonly id: string;
  readonly nativeUsageSource?: string;
  /** Check the format-specific path of a transcript already authorized by the host resolver. */
  matchesTranscriptPath?(path: string, binding: PtyBinding): boolean;
  /** Decode one complete native record from the authorized log. A missing row contributes no edge. */
  decode(row: Readonly<Record<string, unknown>>, position: NativePosition, binding: PtyBinding): NativeEntry | null;
  /** Optional stricter cross-source rule for a profile whose terminal fact spans several rows. */
  resolveEnd?(evidence: NativeTurnEvidence): DerivedNativeEnd | null;
}

/** Inclusive millisecond upper bound of the precision interval. */
export function latestNativeTime(entry: Pick<NativeEntry, 'observedAt' | 'observedAtPrecisionMs'>): number | undefined {
  return entry.observedAt === undefined ? undefined : entry.observedAt + (entry.observedAtPrecisionMs ?? 1) - 1;
}
