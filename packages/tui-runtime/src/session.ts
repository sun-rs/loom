import { randomUUID } from 'node:crypto';
import type {
  AdapterSession, ControlOutcome, Cursor, EventsOptions, PromptOptions, RawEvent, RawEventObserver, RequestRecord,
  ResponseBody, RuntimeEventBody, Session, TurnOutcome,
} from '@botiverse/oar';
import { createSessionKernel, inputImagesRefusal, sealSession } from '@botiverse/oar/kernel';
import { latestNativeTime, type NativeEnd, type NativeEntry, type NativePosition, type TuiProfile } from './profile.ts';
import { sameBinding, sameFence, type PtyBinding, type PtyHost, type PtyObservation, type PtySnapshot } from './pty-host.ts';
import { readTranscript, sha256, type TranscriptBatch, type TranscriptWatermark } from './transcript.ts';
import type { PromptStage } from './vendor/agent-prompt-submission-verification.ts';
import { writeTerminalAgentPrompt } from './vendor/terminal-agent-prompt.ts';

const inputUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invalidText = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|[\ud800-\udfff]/u;
type NativeInput = Extract<NativeEntry, { kind: 'input' }>;

export interface TuiCursor extends Cursor { readonly openId: string }
export interface TuiCoverage {
  readonly state: PtySnapshot['state'];
  readonly detail?: string;
  readonly snapshot?: PtySnapshot;
  readonly rootTurnId?: number;
  readonly historicalGap: boolean;
  readonly closed: boolean;
  readonly validUntil?: number;
}
export type TuiControlOutcome = ControlOutcome | (Omit<Extract<ControlOutcome, { kind: 'accepted' }>, 'kind'> & {
  readonly kind: 'verifying';
  readonly reason: string;
  readonly enter: 'not_sent' | 'unknown';
  readonly retryable: false;
});
export interface TuiInputResolution {
  readonly requestId: string;
  readonly operator: string;
  readonly evidence: string;
}
export interface TuiInputReceipt {
  readonly nativeMessageId: string;
  readonly nativePosition: NativePosition;
  readonly observedAt: number;
  readonly observedAtPrecisionMs?: number;
  readonly rootTurnId: number;
  readonly rootOpenId: string;
}
export type TuiTurnResult = { readonly kind: 'verifying'; readonly reason: string } |
  { readonly kind: 'resolved'; readonly resolution: TuiInputResolution } | {
  readonly kind: 'ended';
  readonly outcome: TurnOutcome;
  readonly text?: string;
  readonly openId: string;
  readonly seq: number;
  readonly rootTurnId: number;
};
export interface TuiInputStatus {
  readonly requestId: string;
  readonly requestSeq: number;
  readonly requestOpenId: string;
  readonly inputId: string;
  readonly stages: readonly PromptStage[];
  readonly written: boolean;
  readonly enter: 'not_sent' | 'written' | 'unknown';
  readonly state: 'verifying' | 'ended' | 'refused' | 'resolved';
  readonly reason?: string;
  readonly receipt?: TuiInputReceipt;
  readonly resolution?: TuiInputResolution;
}

export interface TuiSession extends Omit<Session, 'prompt'> {
  readonly openId: string;
  readonly tuiCapabilities: {
    readonly atomicPrompt: false;
    readonly conditionalInterrupt: boolean;
    readonly automaticReply: false;
  };
  nativeStatus(): TuiCoverage;
  inputStatus(inputId: string): TuiInputStatus | undefined;
  /** Close an unresolved attempt with operator evidence and keep its no-replay record. */
  resolveInput(inputId: string, resolution: TuiInputResolution): TuiInputStatus;
  cursor(afterSeq?: number): TuiCursor;
  rawEvents(observer: RawEventObserver, cursor?: Cursor | TuiCursor): () => void;
  refresh(): Promise<void>;
  prompt(text: string, options?: PromptOptions): Promise<TuiControlOutcome>;
  promptVerified(text: string, options?: PromptOptions): Promise<TuiControlOutcome>;
  turnEndAfter(afterSeq: number, inputId: string): TuiTurnResult;
  awaitTurnEnd(afterSeq: number, inputId: string, timeoutMs: number): Promise<TuiTurnResult>;
  history(after?: TranscriptWatermark, limit?: number): Promise<{
    readonly entries: readonly NativeEntry[];
    readonly cursor: TranscriptWatermark;
    readonly more: boolean;
    readonly complete: boolean;
  } | { readonly kind: 'verifying' }>;
}

type Attempt = {
  readonly request: RequestRecord;
  readonly openId: string;
  readonly inputId: string;
  readonly baseline: PtySnapshot;
  readonly path: string;
  readonly from: TranscriptWatermark;
  readonly previousNativeSequence: number;
  readonly marker: string;
  readonly digest: string;
  readonly sentAfter: number;
  phases: readonly PromptStage[];
  submitInvoked: boolean;
  writePending: boolean;
  enter: TuiInputStatus['enter'];
  control?: TuiControlOutcome;
  receipt?: TuiInputReceipt;
  receiptWatermark?: TranscriptWatermark;
  resolution?: TuiInputResolution;
  round?: Round;
  audited?: TranscriptWatermark;
  refused?: string;
  issue?: string;
  conflict?: string;
  result?: Extract<TuiTurnResult, { kind: 'ended' }>;
};

interface Round {
  readonly id: number;
  readonly started: PtySnapshot;
  readonly attempt?: Attempt;
  workingTurn: number;
  boundary?: PtySnapshot;
  nextStarted?: PtySnapshot;
  leftWorking: boolean;
}

/** Owned by the authorized native conversation slot and reused on an in-process reopen. */
export type TuiAttemptLedger = Map<string, Attempt>;

function unresolved(attempt: Attempt): boolean {
  return !attempt.refused && !attempt.resolution && (!attempt.result || !!attempt.conflict);
}

function samePosition(a: NativePosition, b: NativePosition): boolean {
  return a.generation === b.generation && a.start === b.start && a.end === b.end;
}

function isIndependentRoot(entry: NativeEntry, round: Round): boolean {
  const end = round.boundary?.observedAt;
  // A new host root and a wholly later native time are both required. A coarse bucket
  // that overlaps the old boundary remains in the original candidate window.
  return round.nextStarted !== undefined && end !== undefined && entry.observedAt !== undefined && entry.observedAt > end;
}

function isRoot(entry: NativeEntry): entry is Extract<NativeEntry, { kind: 'input' | 'boundary' }> {
  return entry.kind === 'input' || entry.kind === 'boundary';
}

function rejected(reason: string, code: 'runtime_refused' | 'unsupported' | 'busy' | 'no_active_turn' = 'runtime_refused'): ResponseBody {
  return { kind: 'rejected', code, reason };
}

function isCompatible(end: Pick<NativeEnd, 'outcome'>, boundary: PtySnapshot): boolean {
  switch (end.outcome.kind) {
    case 'completed': return boundary.state === 'done' || boundary.state === 'idle';
    case 'aborted': return boundary.state === 'idle' || boundary.state === 'done';
    case 'failed': return boundary.state === 'error' || boundary.state === 'done' || boundary.state === 'idle';
  }
}

function matchesInput(text: string, attempt: Attempt): boolean {
  const breakAt = text.indexOf('\n');
  return breakAt >= 0 && text.slice(0, breakAt) === attempt.marker &&
    sha256(text.slice(breakAt + 1)) === attempt.digest;
}

function traceEnds(entries: readonly NativeEntry[], root: NativeInput): {
  readonly ends: readonly NativeEnd[]; readonly connected: ReadonlySet<string>;
} | null {
  const connected = new Set([root.id]);
  const seen = new Map<string, string>();
  const ends = new Map<string, NativeEnd>();
  for (const entry of entries) {
    const fingerprint = JSON.stringify([entry.kind, entry.parentId, entry.observedAt,
      entry.kind === 'end' ? entry.outcome : null, entry.kind === 'end' ? entry.text : null]);
    const earlier = seen.get(entry.id);
    if (earlier !== undefined && earlier !== fingerprint) return null;
    seen.set(entry.id, fingerprint);
    if (entry === root || entry.parentId === null || !connected.has(entry.parentId)) continue;
    connected.add(entry.id);
    if (entry.kind !== 'end') continue;
    const key = entry.messageId ?? entry.id;
    const existing = ends.get(key);
    if (existing && (existing.text !== entry.text || JSON.stringify(existing.outcome) !== JSON.stringify(entry.outcome))) return null;
    ends.set(key, entry);
  }
  return { ends: [...ends.values()], connected };
}

export function createTuiSession(
  host: PtyHost,
  profile: TuiProfile,
  options: {
    readonly retainedBytes?: number; readonly pollMs?: number; readonly now?: () => number;
    readonly ledger?: TuiAttemptLedger; readonly onDetach?: () => void;
  } = {},
): TuiSession {
  const now = options.now ?? Date.now;
  const binding = { ...host.binding };
  if (profile.id !== binding.profile) throw new Error('TUI profile does not match the authorized binding');
  const openId = randomUUID();
  const kernel = createSessionKernel(binding.nativeId, undefined, options.retainedBytes);
  const attempts = options.ledger ?? new Map<string, Attempt>();
  const prompts = new Map<string, { digest: string; outcome: Promise<TuiControlOutcome> }>();
  const capabilities = { queue: { durable: false }, attribution: 'opaque', images: false } as const;
  let active: Attempt | undefined;
  let current: PtySnapshot | undefined;
  let round: Round | undefined;
  let roundCount = 0;
  let revision = 0;
  let gap = true;
  let historicalGap = false;
  let retired = false;
  let closed = false;
  let stopped = false;
  let unsubscribed = false;
  let detached = false;
  let controlling = false;
  let promptInFlight: string | undefined;
  const deferredActivity: Round[] = [];
  let validUntil = 0;
  let statusIssue: string | undefined = 'initial_snapshot_pending';
  let scanning: Promise<void> | undefined;
  let scanAgain = false;

  function frame(type: string, native: unknown, events: RuntimeEventBody[] = [], observedAt?: number, responseTo?: string): RawEvent {
    return kernel.frame({ type: `tui/${type}`, native: { openId, evidence: native }, events, responseTo },
      observedAt === undefined ? undefined : { receivedAt: observedAt });
  }

  function inputState(attempt: Attempt): TuiInputStatus {
    return { requestId: attempt.request.id, requestSeq: attempt.request.seq, requestOpenId: attempt.openId,
      inputId: attempt.inputId, stages: [...attempt.phases], written: attempt.enter === 'written', enter: attempt.enter,
      state: attempt.resolution ? 'resolved' : attempt.refused ? 'refused' : unresolved(attempt) ? 'verifying' : 'ended',
      reason: attempt.refused ?? attempt.conflict ?? attempt.issue,
      receipt: attempt.conflict ? undefined : attempt.receipt, resolution: attempt.resolution };
  }

  function hasUnresolved(except?: Attempt): boolean {
    for (const attempt of attempts.values()) if (attempt !== except && unresolved(attempt)) return true;
    return false;
  }

  function markConflict(attempt: Attempt | undefined, reason: string, position?: NativePosition): void {
    if (!attempt || attempt.conflict || attempt.resolution) return;
    attempt.conflict = reason;
    frame('input-conflict', { ...inputState(attempt), position, priorReceipt: attempt.receipt, priorEnd: attempt.result },
      [], undefined, attempt.request.id);
  }

  function publishActivity(observed: Round): void {
    const { id, started, attempt } = observed;
    frame('turn-active', { rootTurnId: id, snapshot: started }, [{ kind: 'turn_active' }], started.observedAt);
    if (attempt) {
      frame('turn-start-candidate', { requestId: attempt.request.id, inputId: attempt.inputId,
        stage: 'turn_started', state: 'verifying', rootTurnId: id, snapshot: started }, [], started.observedAt);
    }
  }

  function onGap(reason: string): void {
    if (current || active) historicalGap = true;
    revision++;
    gap = true;
    round = undefined;
    statusIssue = reason;
    if (!active?.round?.boundary) markConflict(active, reason);
    frame('coverage', { state: 'unknown', reason, historicalGap });
  }

  function onObservation(observation: PtyObservation): void {
    if (stopped || closed || retired) return;
    if (observation.kind === 'gap') {
      onGap(observation.reason);
      return;
    }
    const next = observation.snapshot;
    if (!sameBinding(binding, next.binding)) {
      retired = true;
      onGap('program_binding_changed');
      return;
    }
    if (!Number.isSafeInteger(next.seq) || !Number.isSafeInteger(next.turn) ||
        !Number.isSafeInteger(next.connection) || next.seq < 0 || next.turn < 0 || next.connection < 0) {
      onGap('invalid_source_position');
      return;
    }
    const previous = current;
    if (previous && next.connection < previous.connection) return;
    if (previous && next.connection === previous.connection && next.seq < previous.seq) return;
    if (previous && next.connection === previous.connection && next.seq === previous.seq && !gap) {
      if (!sameFence(previous, next) || previous.reason !== next.reason) onGap('conflicting_source_position');
      return;
    }
    if (previous && next.connection !== previous.connection && !gap) onGap('connection_generation_changed');
    if (previous && observation.kind === 'snapshot' && !gap) onGap('snapshot_replaced_event_prefix');
    if (gap && observation.kind !== 'snapshot') return;
    if (previous && next.turn < previous.turn) {
      onGap('native_turn_counter_regressed');
      return;
    }
    const resumed = gap;
    current = next;
    gap = false;
    statusIssue = next.reason ?? (next.state === 'blocked' ? 'unspecified' : undefined);
    if (observation.kind === 'snapshot' || next.state !== previous?.state || next.reason !== previous?.reason ||
        next.turn !== previous?.turn) validUntil = now() + 45_000;
    revision++;
    frame('status', { snapshot: next, historicalGap }, [], next.observedAt);
    if (next.state === 'closed') {
      closed = true;
      if (!active?.round?.boundary) markConflict(active, 'native_process_closed');
      kernel.processExited(next.exitCode ?? null, next.reason);
      void refresh();
      return;
    }
    if (next.state === 'unknown') {
      if (round || active) historicalGap = true;
      round = undefined;
      if (!active?.round?.boundary) markConflict(active, next.reason ?? 'root_state_unavailable');
      return;
    }

    if (next.state === 'working') {
      if (round === undefined || round.leftWorking) {
        if (round?.boundary && next.turn === round.boundary.turn) {
          round.nextStarted = next;
        } else if (round?.attempt && !round.attempt.result && !round.attempt.receipt) {
          markConflict(round.attempt, 'another_working_boundary');
        }
        const candidate = !resumed && active?.submitInvoked && !active.round && !active.conflict && previous?.state === 'idle' &&
          next.connection === active.baseline.connection && next.seq > active.baseline.seq &&
          next.turn === active.baseline.turn ? active : undefined;
        if (active && !candidate && !active.round?.boundary && (active.writePending || active.enter !== 'not_sent')) {
          markConflict(active, 'unrelated_working_boundary');
        }
        round = { id: ++roundCount, started: next, attempt: candidate, workingTurn: next.turn, leftWorking: false };
        if (candidate) candidate.round = round;
        if (promptInFlight) deferredActivity.push(round);
        else publishActivity(round);
      } else if (previous?.state === 'blocked') {
        if (next.turn !== round.workingTurn + 1) markConflict(round.attempt, 'blocked_resume_counter_mismatch');
        round.workingTurn = next.turn;
      } else if (next.turn !== round.workingTurn) {
        markConflict(round.attempt, 'working_counter_changed');
        round.leftWorking = true;
      }
    } else if (round && next.state !== 'blocked') {
      if (previous?.state === 'working' || previous?.state === 'blocked') round.leftWorking = true;
      if (round.leftWorking && next.turn === round.workingTurn + 1 && !round.boundary) round.boundary = next;
      if (round.leftWorking && next.turn > round.workingTurn + 1 && !round.boundary) markConflict(round.attempt, 'extra_native_boundary');
    } else if (active && !round && !active.submitInvoked && previous && !sameFence(next, active.baseline)) {
      // A newer idle counter, block or program state before Enter invalidates the frozen draft.
      markConflict(active, 'pre_submit_state_changed');
    } else if (active && !round && active.submitInvoked && next.turn !== active.baseline.turn) {
      markConflict(active, 'turn_advanced_without_working');
    }

    void refresh();
  }

  function publishReceipt(a: Attempt, observed: Round, root: NativeInput, observedAt: number, watermark: TranscriptWatermark): void {
    const input = a.request.body.kind === 'prompt' ? a.request.body.input : '';
    a.receipt = { nativeMessageId: root.id, nativePosition: root.position, observedAt,
      observedAtPrecisionMs: root.observedAtPrecisionMs, rootTurnId: observed.id, rootOpenId: a.openId };
    a.receiptWatermark = watermark;
    a.phases = ['input_accepted', 'turn_started'];
    a.issue = 'native_terminal_evidence_pending';
    frame('input-attributed', inputState(a),
      [{ kind: 'user_message', input, inputId: a.inputId, nativeMessageId: root.id, evidence: 'conversation' }],
      root.observedAtPrecisionMs && root.observedAtPrecisionMs > 1 ? undefined : observedAt, a.request.id);
  }

  function finalFrame(a: Attempt, observed: Round, root: NativeInput, anchor: NativeEntry,
    end: Pick<NativeEnd, 'id' | 'text' | 'messageId' | 'outcome' | 'observedAt'>): void {
    const terminalEvents: RuntimeEventBody[] = [];
    if (end.text !== undefined) terminalEvents.push({ kind: 'text_delta', text: end.text, messageId: end.messageId });
    terminalEvents.push({ kind: 'turn_ended', outcome: end.outcome, inputId: a.inputId, inputIds: [a.inputId] });
    // Complete the ledger before notifying synchronous record observers.
    const seq = (kernel.records().at(-1)?.seq ?? -1) + 1;
    a.result = { kind: 'ended', outcome: end.outcome, text: end.text, openId, seq, rootTurnId: observed.id };
    a.issue = undefined;
    if (active === a) active = undefined;
    frame('turn-ended', { rootTurnId: observed.id, rootOpenId: a.openId, requestOpenId: a.openId,
      root: root.position, end: anchor.position, endId: end.id, anchorId: anchor.id, boundary: observed.boundary },
      terminalEvents, end.observedAt, a.request.id);
  }

  function canReconcile(a: Attempt): boolean {
    return !a.conflict && !a.refused && !a.resolution && !a.writePending && a.enter !== 'not_sent' &&
      a.round !== undefined && (!!a.round.boundary || (a.openId === openId && a.round === round && !gap));
  }

  async function reconcile(a: Attempt, path: string | null, readRevision: number,
    read: (binding: PtyBinding, from: TranscriptWatermark) => Promise<TranscriptBatch | null>): Promise<void> {
    const r = a.round;
    if (stopped || readRevision !== revision || !r || !canReconcile(a)) return;
    if (path !== a.path) {
      if (!a.result && path !== null) markConflict(a, 'transcript_path_changed');
      return;
    }
    const batch = await read(a.baseline.binding, a.audited ?? a.from);
    if (stopped || revision !== readRevision || !canReconcile(a)) return;
    if (!batch || batch.trailing) return;
    const roots = batch.entries.filter(isRoot);
    const independent = roots.filter((entry) => isIndependentRoot(entry, r));
    const candidates = roots.filter((entry) => !isIndependentRoot(entry, r) &&
      (entry.observedAt === undefined || r.boundary?.observedAt === undefined || entry.observedAt <= r.boundary.observedAt ||
        (entry.kind === 'input' && matchesInput(entry.text, a))));
    const reportReuse = () => {
      for (const entry of independent) {
        if (entry.kind === 'input' && matchesInput(entry.text, a)) {
          frame('input-conflict', { ...inputState(a), reason: 'marker_reused', position: entry.position, nextStarted: r.nextStarted },
            [], undefined, a.request.id);
        }
      }
    };
    if (a.result) {
      if (candidates.length) markConflict(a, 'multiple_native_root_candidates', candidates[0].position);
      a.audited = batch.watermark;
      reportReuse();
      return;
    }
    if (candidates.length > 1) {
      markConflict(a, 'multiple_native_root_candidates', candidates[1].position);
      return;
    }
    const root = candidates[0];
    if (!root) return;
    if (root.kind !== 'input' || !matchesInput(root.text, a)) {
      markConflict(a, 'unrelated_native_root_input', root.position);
      return;
    }
    const rootWatermark = batch.watermarkAt(root.position.end);
    if (a.receipt && (!samePosition(root.position, a.receipt.nativePosition) ||
        root.id !== a.receipt.nativeMessageId || rootWatermark.digest !== a.receiptWatermark?.digest)) {
      markConflict(a, 'native_input_position_changed', root.position);
      return;
    }
    const previousSequence = batch.entries.reduce((last, entry) => entry.position.start < root.position.start
      ? Math.max(last, entry.sequence ?? -1) : last, a.previousNativeSequence);
    if (root.sequence !== undefined && root.sequence <= previousSequence) {
      markConflict(a, 'native_input_sequence_unverified', root.position);
      return;
    }
    const latest = latestNativeTime(root);
    if (root.observedAt === undefined || latest === undefined || latest < a.sentAfter ||
        (r.boundary?.observedAt !== undefined && root.observedAt > r.boundary.observedAt)) {
      markConflict(a, 'native_input_time_unverified', root.position);
      return;
    }
    if (!r.boundary && root.observedAt > Math.max(r.started.observedAt ?? -Infinity, now())) return;
    if (!a.receipt) publishReceipt(a, r, root, root.observedAt, rootWatermark);
    if (stopped || readRevision !== revision || a.conflict || a.resolution || !r.boundary) return;

    const nextRoot = roots.find((entry) => !candidates.includes(entry));
    const window = nextRoot ? batch.entries.filter((e) => e.position.start < nextRoot.position.start) : batch.entries;
    const trace = traceEnds(window, root);
    if (!trace || trace.ends.length > 1) {
      if (a.issue !== 'conflicting_native_turn_end') {
        a.issue = 'conflicting_native_turn_end';
        frame('input', inputState(a), [], undefined, a.request.id);
      }
      return;
    }
    const entries = window.filter((entry) => trace.connected.has(entry.id));
    const decoded = trace.ends[0];
    const derived = decoded ? null : profile.resolveEnd?.({ input: root, entries: window, started: r.started, boundary: r.boundary });
    const end = decoded ?? derived;
    const ref = decoded ?? derived?.anchor;
    const anchor = ref && entries.find((entry) => entry.id === ref.id && samePosition(entry.position, ref.position));
    const earliestRoot = Math.max(a.sentAfter, root.observedAt);
    const boundaryTime = r.boundary.observedAt ?? Infinity;
    if (!end || !anchor || !isCompatible(end, r.boundary) || anchor.position.generation !== root.position.generation ||
        anchor.position.start < root.position.end || (latestNativeTime(end) ?? -Infinity) < earliestRoot ||
        (end.observedAt ?? Infinity) > boundaryTime || (latestNativeTime(anchor) ?? -Infinity) < earliestRoot ||
        (anchor.observedAt ?? Infinity) > boundaryTime) return;
    a.audited = batch.watermark;
    finalFrame(a, r, root, anchor, end);
    reportReuse();
  }

  function refresh(): Promise<void> {
    scanAgain = true;
    return scanning ??= (async () => {
      // Start on the next microtask so a synchronous mock listener cannot re-enter.
      await Promise.resolve();
      try {
        while (scanAgain && !stopped) {
          scanAgain = false;
          const candidates = [...attempts.values()].filter(canReconcile);
          if (!candidates.length) continue;
          const readRevision = revision;
          let path: string | null;
          try { path = await host.nativeSessionFile(); } catch { continue; }
          const reads = new Map<string, Promise<TranscriptBatch | null>>();
          const read = (source: PtyBinding, from: TranscriptWatermark) => {
            const key = JSON.stringify([source, from.generation, from.end, from.digest]);
            const batch = reads.get(key) ?? readTranscript(path, source, profile, from);
            reads.set(key, batch);
            return batch;
          };
          for (const attempt of candidates) await reconcile(attempt, path, readRevision, read).catch(() => {});
        }
      } finally {
        scanning = undefined;
      }
    })();
  }

  function nativeStatus(): TuiCoverage {
    const fresh = !gap && now() < validUntil;
    return { state: closed ? 'closed' : fresh ? current?.state ?? 'unknown' : 'unknown',
      detail: fresh || gap ? statusIssue : 'source_status_expired',
      snapshot: current, rootTurnId: round?.id, closed, historicalGap, validUntil: validUntil || undefined };
  }

  const unsubscribe = host.subscribe(onObservation);
  const timer = setInterval(() => {
    if ([...attempts.values()].some(canReconcile)) void refresh();
    if (!stopped && !closed && !gap && now() >= validUntil && !controlling) {
      const token = revision;
      void host.status().then((s) => {
        if (token !== revision || stopped) return;
        if (!current || !sameFence(s, current)) onGap('status_read_crossed_source_watermark');
        else validUntil = now() + 45_000;
      }, () => { if (token === revision && !stopped) onGap('source_status_unavailable'); });
    }
  }, options.pollMs ?? 250);
  timer.unref();

  async function decidePrompt(request: RequestRecord): Promise<ResponseBody> {
    const body = request.body;
    if (body.kind !== 'prompt' || body.inputId === undefined) return rejected('invalid_prompt');
    const refusal = inputImagesRefusal(capabilities, body.images);
    if (refusal) return refusal;
    if (body.carries?.length) return rejected('carried inputs must be encoded in one frozen prompt', 'unsupported');
    if (!body.input.trim() || invalidText.test(body.input) || Buffer.byteLength(body.input) > 64 * 1024) {
      return rejected('unsupported prompt text', 'unsupported');
    }
    if (controlling || hasUnresolved()) return rejected('another TUI input is in progress or remains unverified');
    if (!gap && current?.state === 'working') return rejected('native root turn is active', 'busy');
    if (gap || current?.state !== 'idle') return rejected('trustworthy native idle required');
    const baseline = current;
    controlling = true;
    promptInFlight = request.id;
    try {
      await refresh();
      if (hasUnresolved()) return rejected('an earlier TUI input remains unverified');
      const path = await host.nativeSessionFile();
      const previous = await readTranscript(path, binding, profile);
      if (!path || !previous || previous.trailing) return rejected('complete transcript watermark unavailable');
      if (stopped || gap || !current || !sameFence(current, baseline) || hasUnresolved()) {
        return rejected('pre_paste_source_changed');
      }
      const digest = sha256(body.input);
      const marker = `[tui-oar:v1 attempt=${randomUUID()} input=${body.inputId} sha256=${digest}]`;
      const attempt: Attempt = {
        request, openId, inputId: body.inputId, baseline, digest, marker, from: previous.watermark, path,
        previousNativeSequence: previous.entries.reduce((last, entry) => Math.max(last, entry.sequence ?? -1), -1),
        sentAfter: now(), phases: [], submitInvoked: false, writePending: true, enter: 'not_sent', issue: 'native_receipt_pending',
      };
      active = attempt;
      attempts.set(attempt.inputId, attempt);
      frame('input-frozen', { requestId: request.id, inputId: attempt.inputId, marker, digest,
        snapshot: baseline, watermark: previous.watermark });
      const result = await writeTerminalAgentPrompt(host, baseline, `${marker}\n${body.input}`, {
        requestId: request.id,
        guard: () => !stopped && !kernel.unreachable() && !gap && !attempt.conflict &&
          current !== undefined && sameFence(current, baseline) && !hasUnresolved(attempt),
        onInputAccepted: (receipt) => {
          const { submit } = receipt.prompt;
          attempt.enter = 'enteredAt' in submit ? 'written' : 'enter' in submit ? 'unknown' : 'not_sent';
          attempt.phases = receipt.prompt.stages;
          frame('input', { ...inputState(attempt), pasteReceipt: receipt });
        },
        onSubmitWritten: () => { attempt.enter = 'written'; },
        onSubmitAttempt: () => { attempt.submitInvoked = true; },
      });
      if (result.kind === 'refused') {
        if (active === attempt) active = undefined;
        attempt.refused = result.reason;
        attempt.writePending = false;
        frame('input', inputState(attempt));
        return rejected(result.reason);
      }
      if (result.kind === 'verifying') {
        attempt.issue = result.reason;
        attempt.enter = result.enter;
        if (result.enter === 'not_sent') attempt.submitInvoked = false;
      }
      attempt.writePending = false;
      frame('input', inputState(attempt));
      void refresh();
      if (result.kind === 'verifying') {
        // OAR 0.130.1 only has two control responses. Preserve the explicit TUI
        // effect in its native envelope while releasing the OAR prompt reservation.
        return { kind: 'rejected', code: 'runtime_refused', reason: result.reason,
          native: { ...inputState(attempt), kind: 'verifying', retryable: false } };
      }
      return { kind: 'accepted', native: inputState(attempt) };
    } finally {
      controlling = false;
    }
  }

  const adapter: AdapterSession = {
    id: binding.nativeId, capabilities,
    prompt: async (input, { inputId, images, origin, carries } = {}) => {
      const control = await kernel.control({ kind: 'prompt', input, inputId, images, origin, carries }, decidePrompt);
      if (promptInFlight === control.request.id) {
        promptInFlight = undefined;
        for (const observed of deferredActivity.splice(0)) publishActivity(observed);
      }
      return control;
    },
    queue: (input, options) => kernel.control({ kind: 'queue', input, ...options },
      () => rejected('TUI runtime does not own a delivery queue', 'unsupported')),
    abort: () => kernel.control({ kind: 'abort' }, async () => {
      if (!host.conditionalInterrupt) return rejected('host has no conditional native interruption', 'unsupported');
      const expected = current;
      if (gap || expected?.state !== 'working' || controlling || !round?.attempt || round.attempt.conflict ||
          !unresolved(round.attempt) || round.attempt.enter === 'not_sent') {
        return rejected('no stable active root turn', 'no_active_turn');
      }
      const r = round;
      controlling = true;
      try {
        const a = r.attempt!;
        const path = await host.nativeSessionFile();
        const batch = path === a.path ? await readTranscript(path, binding, profile, a.from) : null;
        const roots = batch?.entries.filter(isRoot);
        const root = roots?.[0];
        if (!batch || batch.trailing || roots?.length !== 1 || root?.kind !== 'input' ||
            !matchesInput(root.text, a) || (latestNativeTime(root) ?? -Infinity) < a.sentAfter ||
            (root.sequence !== undefined && root.sequence <= a.previousNativeSequence)) {
          return rejected('interrupt target has no verified native root input', 'no_active_turn');
        }
        const newest = await host.status();
        if (stopped || gap || round !== r || !current || !sameFence(expected, newest) || !sameFence(expected, current)) {
          return rejected('interrupt fence changed', 'no_active_turn');
        }
        const result = await host.interrupt(expected);
        if (result.kind === 'refused') return rejected(result.reason);
        if (result.kind === 'unknown') frame('interrupt', { state: 'verifying', reason: result.reason, rootTurnId: r.id });
        return { kind: 'accepted', native: { ...result, rootTurnId: r.id } };
      } catch {
        frame('interrupt', { state: 'verifying', reason: 'interrupt_effect_unknown', rootTurnId: r.id });
        return { kind: 'accepted', native: { kind: 'unknown' } };
      } finally {
        controlling = false;
      }
    }),
    rawEvents: kernel.rawEvents, records: kernel.records, graph: kernel.graph,
    nativeSessionFile: () => host.nativeSessionFile(),
    dispose: () => {
      const detach = async () => {
        if (detached) return;
        if (!stopped) {
          stopped = true;
          clearInterval(timer);
        }
        if (!unsubscribed) {
          unsubscribe();
          unsubscribed = true;
        }
        await Promise.allSettled([...prompts.values()].map(({ outcome }) => outcome));
        await host.dispose?.();
        detached = true;
        if (active && !active.round?.boundary && !active.conflict && active.enter !== 'not_sent') {
          active.issue = 'observation_window_closed';
        }
        for (const [id, attempt] of attempts) if (attempt.refused) attempts.delete(id);
        options.onDetach?.();
      };
      return kernel.dispose(async (request) => {
        await detach();
        kernel.respond(request.id, { kind: 'released', reason: 'dispose',
          nativeTurnMayContinue: true, workStartedAfterCleanupMayContinue: true });
      }, detach);
    },
  };
  const sealed = sealSession(adapter);
  function checkCursor(cursor?: TuiCursor | Cursor): void {
    if (cursor && 'openId' in cursor && cursor.openId !== openId) throw new Error('cursor belongs to another TUI open');
    if (cursor && cursor.sessionId !== binding.nativeId) throw new Error('cursor belongs to another native session');
    if (cursor && (!Number.isSafeInteger(cursor.afterSeq) || cursor.afterSeq < -1 ||
        cursor.afterSeq > (kernel.records().at(-1)?.seq ?? -1))) throw new Error('cursor is outside this TUI stream');
  }

  function turnEndAfter(afterSeq: number, inputId: string): TuiTurnResult {
    const a = attempts.get(inputId);
    if (!a || a.request.seq !== afterSeq) return { kind: 'verifying', reason: 'unknown_input_attempt' };
    if (a.resolution) return { kind: 'resolved', resolution: a.resolution };
    if (a.result && !a.conflict) return a.result;
    return { kind: 'verifying', reason: a.refused ?? a.conflict ?? a.issue ?? 'native_terminal_evidence_pending' };
  }

  function resolveInput(inputId: string, resolution: TuiInputResolution): TuiInputStatus {
    const a = attempts.get(inputId);
    if (stopped || !a || a.request.id !== resolution.requestId || a.writePending || !unresolved(a)) {
      throw new Error('no matching unresolved TUI input');
    }
    if (!resolution.operator.trim() || !resolution.evidence.trim()) throw new Error('operator and evidence are required');
    a.resolution = { requestId: resolution.requestId, operator: resolution.operator, evidence: resolution.evidence };
    if (active === a) active = undefined;
    const status = inputState(a);
    frame('input-resolved', { ...status, snapshot: current, resolvedAt: now(), priorReceipt: a.receipt }, [], undefined, a.request.id);
    return status;
  }

  const prompt: TuiSession['prompt'] = (text, opts) => {
    const id = opts?.inputId ?? randomUUID();
    if (!inputUuid.test(id)) return Promise.reject(new Error('inputId must be a UUID'));
    const digest = sha256(text);
    const existing = prompts.get(id);
    const attempt = attempts.get(id);
    if (existing) {
      if (existing.digest !== digest || opts?.images?.length || opts?.carries?.length) {
        return Promise.reject(new Error('inputId is already bound to a different prompt'));
      }
      return existing.outcome;
    }
    if (attempt && (attempt.digest !== digest || opts?.images?.length || opts?.carries?.length)) {
      return Promise.reject(new Error('inputId is already bound to a different prompt'));
    }
    if (attempt?.control) return Promise.resolve(attempt.control);
    // Register before the kernel can synchronously notify observers of the request.
    const outcome = Promise.resolve().then(() => sealed.prompt(text, { ...opts, inputId: id })).then((answer) => {
      const a = attempts.get(id);
      if (!a || a.request.id !== answer.requestId || a.refused) return answer;
      const enter = a.enter === 'written' ? 'unknown' : a.enter;
      a.control = answer.kind === 'rejected'
        ? { ...answer, kind: 'verifying', enter, retryable: false } : answer;
      return a.control;
    }).finally(() => prompts.delete(id));
    prompts.set(id, { digest, outcome });
    return outcome;
  };

  return {
    ...sealed, openId, prompt,
    deliver: async (_text, inputOptions) => ({
      landed: 'rejected', code: 'unsupported', reason: 'use a single frozen TUI prompt',
      inputId: inputOptions?.inputId ?? randomUUID(),
    }),
    tuiCapabilities: { atomicPrompt: false, conditionalInterrupt: host.conditionalInterrupt, automaticReply: false },
    nativeStatus,
    inputStatus: (inputId) => {
      const a = attempts.get(inputId);
      return a && inputState(a);
    },
    resolveInput,
    cursor: (afterSeq = kernel.records().at(-1)?.seq ?? -1) => ({ sessionId: binding.nativeId, openId, afterSeq }),
    rawEvents: (observer, cursor) => { checkCursor(cursor); return sealed.rawEvents(observer, cursor); },
    events: (observer, eventOptions?: EventsOptions) => {
      checkCursor(eventOptions?.cursor);
      return sealed.events(observer, eventOptions);
    },
    refresh,
    promptVerified: prompt,
    turnEndAfter,
    awaitTurnEnd: (afterSeq, inputId, timeoutMs) => {
      const initial = turnEndAfter(afterSeq, inputId);
      if (initial.kind !== 'verifying') return Promise.resolve(initial);
      return new Promise((resolve) => {
        const stop = sealed.rawEvents(() => {
          const outcome = turnEndAfter(afterSeq, inputId);
          if (outcome.kind !== 'verifying') {
            stop();
            clearTimeout(timeout);
            resolve(outcome);
          }
        });
        const timeout = setTimeout(() => {
          stop();
          resolve(turnEndAfter(afterSeq, inputId));
        }, timeoutMs);
      });
    },
    history: async (after, limit = 100) => {
      const batch = await readTranscript(await host.nativeSessionFile(), binding, profile, after);
      if (!batch) return { kind: 'verifying' };
      const entries = batch.entries.slice(0, Math.min(1_000, Math.max(1, Math.trunc(limit) || 100)));
      const more = entries.length < batch.entries.length;
      if (!more) return { entries, cursor: batch.watermark, more, complete: !batch.trailing };
      const end = entries.at(-1)!.position.end;
      return { entries, cursor: batch.watermarkAt(end), more, complete: !batch.trailing };
    },
  };
}
