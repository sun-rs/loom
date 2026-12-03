import type { FailedTurn } from '@botiverse/oar';
import { basename } from 'node:path';
import { latestNativeTime, type DerivedNativeEnd, type NativeEntry, type NativePosition,
  type NativeTurnEvidence, type TuiProfile } from '../profile.ts';
import { sameBinding, type PtyBinding, type PtySnapshot } from '../pty-host.ts';
import { classifyAgyFailure, classifyAgyNotice, type AgyFailure } from './failure.ts';
import { decodeAntigravityTranscriptRecord } from './orca/brain.ts';
import { timestampMs } from './orca/session-record-time.ts';

export type AgyNativeEntry = NativeEntry & {
  readonly agy: {
    readonly step: number;
    readonly candidate?: string;
    readonly issue?: AgyFailure;
  };
};

/** The host may supply a version-verified root Stop/result. Each value must be bound to this
 * snapshot and exact input step by the source. Brain JSONL and OSC alone cannot supply this. */
export type AgyTerminal = {
  readonly nativeId: string;
  readonly inputStep: number;
} & (
  | { readonly kind: 'completed'; readonly finalStep: number; readonly terminationReason: 'NO_TOOL_CALL' }
  | { readonly kind: 'aborted'; readonly terminationReason: 'USER_CANCELED' | 'CANCELED' | 'CANCELLED' | 'ABORTED' | 'INTERRUPTED' }
  | { readonly kind: 'failed'; readonly failure: AgyFailure }
);

export interface AgySnapshot extends PtySnapshot {
  readonly agy?: {
    readonly fullyIdle?: boolean;
    readonly continuationActive?: boolean;
    readonly backgroundBusy?: boolean;
    readonly terminal?: AgyTerminal;
    /** Structured failure observed for this bound root at this snapshot. */
    readonly failure?: AgyFailure;
  };
}

export function decodeAgyEntry(
  row: Readonly<Record<string, unknown>>,
  position: NativePosition,
  binding: PtyBinding,
): AgyNativeEntry | null {
  if (binding.profile !== 'agy' ||
      (row.conversation_id !== undefined && row.conversation_id !== binding.nativeId) ||
      row.parent_conversation_id != null || row.agent_path != null) return null;

  const rawStep = row.step_index;
  const step = typeof rawStep === 'string' && /^\d+$/.test(rawStep) ? Number(rawStep) : rawStep;
  if (step == null) return { kind: 'link', id: `unsequenced:${position.start}`, parentId: null, position, agy: { step: -1 } };
  if (typeof step !== 'number' || !Number.isSafeInteger(step) || step < 0) return null;

  const decoded = decodeAntigravityTranscriptRecord(row);
  const observedAt = timestampMs(row.created_at);
  const dateTime = typeof row.created_at === 'string'
    ? /T\d\d:\d\d:\d\d(?:\.(\d+))?(?:Z|[+-]\d\d:?\d\d)$/iu.exec(row.created_at) : null;
  const precision = dateTime ? 10 ** Math.max(0, 3 - (dateTime[1]?.length ?? 0))
    : typeof row.created_at === 'number' && Number.isInteger(row.created_at) && row.created_at <= 1e12 ? 1000 : 1;
  const base = {
    id: `step:${step}`,
    sequence: step,
    position,
    ...(Number.isFinite(observedAt) ? { observedAt, observedAtPrecisionMs: precision } : {}),
  };
  const explicitRoot = (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') ||
    (row.type === 'REQUEST' && row.source === 'USER');
  if (explicitRoot && decoded?.message.role === 'user') {
    return { ...base, kind: 'input', parentId: null, text: decoded.message.blocks[0].text, agy: { step } };
  }

  if (explicitRoot) return { ...base, kind: 'boundary', parentId: null, agy: { step } };

  const planner = decoded?.message.role === 'assistant' ? decoded.message.blocks[0].text : undefined;
  const candidate = row.status === 'DONE' &&
    (row.tool_calls === undefined || (Array.isArray(row.tool_calls) && row.tool_calls.length === 0))
    ? planner : undefined;
  const issue = row.type === 'SYSTEM_MESSAGE' &&
    (row.source === 'SYSTEM' || row.source === 'SYSTEM_SDK') && typeof row.content === 'string'
    ? classifyAgyNotice(row.content) : null;

  return {
    ...base,
    kind: 'link',
    parentId: step > 0 ? `step:${step - 1}` : null,
    agy: { step, ...(candidate ? { candidate } : {}), ...(issue ? { issue } : {}) },
  };
}

export function agySnapshotFailure(snapshot: AgySnapshot): AgyFailure | undefined {
  if (snapshot.state === 'closed') return { kind: 'exit', exitCode: snapshot.exitCode ?? null };
  return snapshot.agy?.failure ?? (snapshot.state === 'error'
    ? classifyAgyFailure(snapshot.reason ?? '') : undefined);
}

function failureOutcome(fact: AgyFailure): FailedTurn {
  let failure: FailedTurn['failure'];
  switch (fact.kind) {
    case 'account_disabled':
    case 'auth': failure = 'auth'; break;
    case 'quota': failure = 'quota'; break;
    case 'rate_limited': failure = 'rate_limited'; break;
    case 'exit': failure = 'runtime_exited'; break;
    case 'forbidden':
    case 'connection':
    case 'provider': failure = 'provider'; break;
    default: failure = 'unknown';
  }
  return {
    kind: 'failed', failure, reason: fact.kind,
    ...(fact.status !== undefined ? { status: fact.status } : {}),
  };
}

function agyStep(entry: NativeEntry): AgyNativeEntry['agy'] | undefined {
  return (entry as Partial<AgyNativeEntry>).agy;
}

export function resolveAgyEnd(evidence: NativeTurnEvidence): DerivedNativeEnd | null {
  const { input, started, entries } = evidence;
  const boundary: AgySnapshot = evidence.boundary;
  const inputStep = agyStep(input)?.step;
  if (inputStep === undefined || started.state !== 'working' ||
      !sameBinding(started.binding, boundary.binding) || started.connection !== boundary.connection ||
      boundary.seq <= started.seq || boundary.turn < started.turn ||
      boundary.state === 'working' || boundary.state === 'blocked' || boundary.state === 'unknown') {
    return null;
  }

  // Position and step order jointly exclude rows from another root, file generation, or a rewrite.
  let last: NativeEntry = input;
  let lastStep = inputStep;
  let issue: AgyFailure | undefined;
  for (const entry of entries) {
    if (entry.position.start < input.position.end) continue;
    const step = agyStep(entry);
    if (!step || entry.kind === 'input' || entry.position.generation !== input.position.generation ||
        entry.position.start < last.position.end || entry.parentId !== last.id || step.step !== lastStep + 1) {
      return null;
    }
    last = entry;
    lastStep = step.step;
    issue ??= step.issue;
  }

  const signal = boundary.agy?.terminal;
  const terminal = signal?.nativeId === boundary.binding.nativeId && signal.inputStep === inputStep
    ? signal : undefined;
  if (signal && !terminal) return null;

  const endBase = { id: `end:${input.id}:${boundary.seq}`, anchor: { id: last.id, position: last.position },
    observedAt: boundary.observedAt };
  if (boundary.state === 'closed' || boundary.state === 'error' || terminal?.kind === 'failed') {
    const failure = boundary.state === 'closed' ? agySnapshotFailure(boundary)
      : terminal?.kind === 'failed' ? terminal.failure
      : boundary.agy?.failure ?? issue ?? agySnapshotFailure(boundary);
    return failure ? { ...endBase, kind: 'end', outcome: failureOutcome(failure) } : null;
  }

  if (boundary.turn <= started.turn) return null;
  if (terminal?.kind === 'aborted' && !issue && !agySnapshotFailure(boundary)) {
    return { ...endBase, kind: 'end', outcome: { kind: 'aborted' } };
  }
  if (boundary.state !== 'done') return null;

  // A trusted, same-turn failure survives a normal-looking `done`. A transcript notice also
  // invalidates success but can be transient, so it is left verifying without a terminal signal.
  const failure = agySnapshotFailure(boundary);
  if (failure) return { ...endBase, kind: 'end', outcome: failureOutcome(failure) };
  if (issue || boundary.agy?.fullyIdle !== true || boundary.agy.continuationActive !== false ||
      boundary.agy.backgroundBusy !== false || terminal?.kind !== 'completed' ||
      terminal.terminationReason !== 'NO_TOOL_CALL' || terminal.finalStep !== lastStep) return null;

  const text = agyStep(last)?.candidate;
  const lastPossibleTime = latestNativeTime(last);
  if (!text || last.observedAt === undefined || input.observedAt === undefined || lastPossibleTime === undefined ||
      boundary.observedAt === undefined || lastPossibleTime < input.observedAt ||
      last.observedAt > boundary.observedAt) return null;
  return { ...endBase, kind: 'end', outcome: { kind: 'completed' }, messageId: last.id, text };
}

/** Structurally compatible with TUI-RUNTIME-1. Its owner supplies reconciled NativeTurnEvidence. */
export const agyProfile: TuiProfile = {
  id: 'agy',
  matchesTranscriptPath(path, binding) {
    const name = basename(path);
    return binding.profile === 'agy' && (name === 'transcript_full.jsonl' || name === 'transcript.jsonl');
  },
  decode: decodeAgyEntry,
  resolveEnd: resolveAgyEnd,
};
