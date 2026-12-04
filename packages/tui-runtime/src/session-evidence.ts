import type { RawEvent, RequestRecord, RuntimeEventBody } from '@botiverse/oar';
import type { SessionKernel } from '@botiverse/oar/kernel';
import { latestNativeTime, type NativeEnd, type NativeEntry, type NativePosition, type TuiProfile } from './profile.ts';
import { sameBinding, sameFence, type PtyBinding, type PtyHost, type PtyObservation, type PtySnapshot } from './pty-host.ts';
import type { PromptStage, TuiApprovalFact, TuiCoverage, TuiInputReceipt, TuiInputResolution, TuiInputStatus, TuiTurnResult } from './session.ts';
import { readTranscript, sha256, type TranscriptBatch, type TranscriptWatermark } from './transcript.ts';

type NativeInput = Extract<NativeEntry, { kind: 'input' }>;
type Frame = (type: string, native: unknown, events?: RuntimeEventBody[], observedAt?: number, responseTo?: string) => RawEvent;

export type Attempt = {
  readonly request: Pick<RequestRecord, 'id' | 'seq'>;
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
  receiptLookup?: AbortController;
  writePending: boolean;
  enter: TuiInputStatus['enter'];
  receipt?: TuiInputReceipt;
  receiptWatermark?: TranscriptWatermark;
  resolution?: TuiInputResolution;
  round?: Round;
  audited?: TranscriptWatermark;
  reportedReuse?: Set<string>;
  refused?: string;
  issue?: string;
  conflict?: string;
  result?: Omit<Extract<TuiTurnResult, { kind: 'ended' }>, 'text'>;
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
export type TuiAttemptLedger = {
  readonly attempts: Map<string, Attempt>;
  readonly noReplay: Map<string, { digest: string; requestId: string }>;
};

export function unresolved(attempt: Attempt): boolean {
  return !attempt.refused && !attempt.resolution && (!attempt.result || !!(attempt.conflict ?? attempt.issue));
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

export function isRoot(entry: NativeEntry): entry is Extract<NativeEntry, { kind: 'input' | 'boundary' }> {
  return entry.kind === 'input' || entry.kind === 'boundary';
}

function isCompatible(end: Pick<NativeEnd, 'outcome'>, boundary: PtySnapshot): boolean {
  switch (end.outcome.kind) {
    case 'completed': return boundary.state === 'done' || boundary.state === 'idle';
    case 'aborted': return boundary.state === 'idle' || boundary.state === 'done';
    case 'failed': return boundary.state === 'error' || boundary.state === 'done' || boundary.state === 'idle';
  }
}

export function matchesInput(text: string, attempt: Attempt): boolean {
  const breakAt = text.indexOf('\n');
  return breakAt >= 0 && text.slice(0, breakAt) === attempt.marker &&
    sha256(text.slice(breakAt + 1)) === attempt.digest;
}

function proveChain(entries: readonly NativeEntry[], root: NativeInput, time: number, done: number,
  startsAfterEnd: (entry: NativeEntry, parent: NativeEntry) => boolean): NativeEntry[] | null {
  const ids = new Set(entries.map((entry) => entry.id));
  const neutral = new Map(entries.filter((entry) => entry.kind === 'neutral').map((entry) => [entry.id, entry.parentId]));
  const chainRecords = entries.filter((entry) => entry.kind !== 'neutral');
  const parentOf = ({ parentId }: NativeEntry): string | null => {
    for (let remaining = neutral.size; parentId !== null && neutral.has(parentId) && remaining > 0; remaining--) {
      parentId = neutral.get(parentId)!;
    }
    return parentId;
  };
  const parent = parentOf(root);
  if (ids.size !== entries.length || (parent !== null && ids.has(parent))) return null;
  const chain: NativeEntry[] = [root];
  const visited = new Set<string>();
  const children = Map.groupBy(chainRecords, parentOf);
  // Follow native parent order even when transcript rows flush out of order.
  for (const entry of chain) {
    time = Math.max(time, entry.observedAt ?? Infinity);
    if (visited.has(entry.id) || time > Math.min(done, latestNativeTime(entry) ?? -Infinity)) return null;
    visited.add(entry.id);
    const [next, fork] = children.get(entry.id)?.filter((child) => !startsAfterEnd(child, entry)) ?? [];
    if (!next) continue;
    if (fork || entry.kind === 'end' || (next.kind !== 'link' && next.kind !== 'end') ||
        (entry.sequence !== undefined && next.sequence !== entry.sequence + 1)) return null;
    chain.push(next);
  }
  return chainRecords.every((entry) => visited.has(entry.id) || (entry.observedAt ?? -Infinity) > done) ? chain : null;
}

export function observeEvidence(host: PtyHost, binding: PtyBinding, profile: TuiProfile, openId: string,
  attempts: Map<string, Attempt>, kernel: SessionKernel, frame: Frame, now: () => number,
  isControlling: () => boolean, pollMs?: number) {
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
  let approval: TuiApprovalFact | undefined;
  let approvalSource: string | undefined;
  let promptInFlight: string | undefined;
  const deferredActivity: Round[] = [];
  let validUntil = 0;
  let statusIssue: string | undefined = 'initial_snapshot_pending';
  let scanning: Promise<void> | undefined;
  let scanAgain = false;

  function inputState(attempt: Attempt): TuiInputStatus {
    return { requestId: attempt.request.id, requestSeq: attempt.request.seq, requestOpenId: attempt.openId,
      inputId: attempt.inputId, stages: [...attempt.phases], written: attempt.enter === 'written', enter: attempt.enter,
      state: attempt.resolution ? 'resolved' : attempt.refused ? 'refused' : unresolved(attempt) ? 'verifying' : 'ended',
      reason: attempt.refused ?? attempt.conflict ?? attempt.issue,
      receipt: attempt.conflict ? undefined : attempt.receipt, resolution: attempt.resolution };
  }

  function hasUnresolved(except?: Attempt): boolean {
    return attempts.values().some(a => a !== except && unresolved(a) && !(a.enter === 'not_sent' && a.issue === 'partial_write'));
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
      if (!sameFence(previous, next) || previous.reason !== next.reason || previous.approval?.summary !== next.approval?.summary ||
          previous.approval?.requestId !== next.approval?.requestId) onGap('conflicting_source_position');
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
    const pending = next.state === 'blocked' ? next.approval : undefined;
    statusIssue = pending ? 'approval' : next.reason ?? (next.state === 'blocked' ? 'unspecified' : undefined);
    if (observation.kind === 'snapshot' || next.state !== previous?.state || next.reason !== previous?.reason ||
        next.turn !== previous?.turn) validUntil = now() + 45_000;
    revision++;
    frame('status', { snapshot: next, historicalGap }, [], next.observedAt);
    const source = pending && JSON.stringify([next.turn, pending.requestId, pending.summary]);
    const rootTurnId = round && !round.leftWorking ? round.id : previous?.turn === next.turn ? approval?.rootTurnId : undefined;
    if (next.state !== 'unknown' && approval && source !== approvalSource) {
      frame('approval-closed', { requestId: approval.requestId }, [], next.observedAt);
      approval = undefined;
    }
    if (!approval && pending?.summary) {
      approvalSource = source;
      approval = { state: 'blocked', reason: 'approval', nativeId: binding.nativeId,
        rootTurnId: rootTurnId ?? ++roundCount,
        requestId: `${openId}:${next.connection}:${next.seq}`, summary: pending.summary.slice(0, 240) };
      frame('approval', approval, [], next.observedAt);
    }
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
        if (candidate || previous?.reason !== '本轮已结束·等待后台') {
          if (promptInFlight) deferredActivity.push(round);
          else publishActivity(round);
        }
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
    const input = root.text.slice(root.text.indexOf('\n') + 1);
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
    end: Pick<NativeEnd, 'id' | 'text' | 'messageId' | 'outcome' | 'observedAt'>, entries: readonly NativeEntry[]): void {
    const terminalEvents: RuntimeEventBody[] = [];
    if (end.text !== undefined) terminalEvents.push({ kind: 'text_delta', text: end.text, messageId: end.messageId });
    const samples = entries.flatMap(entry => entry.usage === undefined ? [] : [entry.usage]);
    const usageSource = profile.nativeUsageSource;
    if (usageSource && samples.length && samples.every(sample => sample !== null)) {
      const tokens = samples.reduce<{ input: number; output: number; cacheRead: number }>((total, sample) => ({ input: total.input + sample.input, output: total.output + sample.output,
        cacheRead: total.cacheRead + (sample.cacheRead ?? 0) }), { input: 0, output: 0, cacheRead: 0 });
      terminalEvents.push({ kind: 'usage', usage: { tokens } });
    }
    terminalEvents.push({ kind: 'turn_ended', outcome: end.outcome, inputId: a.inputId, inputIds: [a.inputId] });
    // Complete the ledger before notifying synchronous record observers.
    const seq = (kernel.records().at(-1)?.seq ?? -1) + 1;
    a.result = { kind: 'ended', outcome: end.outcome, openId, seq, rootTurnId: observed.id };
    a.issue = undefined;
    if (active === a) active = undefined;
    frame('turn-ended', { rootTurnId: observed.id, rootOpenId: a.openId, requestOpenId: a.openId,
      root: root.position, end: anchor.position, endId: end.id, anchorId: anchor.id, boundary: observed.boundary, usageSource, nativeResponses: samples.length },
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
    if (a.audited) {
      const tail = await read(a.baseline.binding, a.audited);
      if (!tail) return setEndIssue('conflicting_native_turn_end');
      if (tail.trailing || tail.watermark.end === a.audited.end || revision !== readRevision || stopped) return;
    }
    const batch = await read(a.baseline.binding, a.from);
    if (stopped || revision !== readRevision || !canReconcile(a)) return;
    if (!batch || batch.trailing) return;
    const boundaryTime = r.boundary?.observedAt ?? Infinity;
    // A new owned submit can share an agy timestamp bucket with the preceding Stop.
    const following = profile.id === 'agy' && a.result && batch.entries.find(entry => entry.kind === 'input' && [...attempts.values()].some(next =>
      next !== a && next.sentAfter >= boundaryTime && next.submitInvoked && next.from.end === entry.position.start &&
      next.from.generation === entry.position.generation && matchesInput(entry.text, next) &&
      batch.watermarkAt(entry.position.start).digest === next.from.digest));
    const backgroundEnded = profile.id === 'agy' && a.result && r.boundary?.reason === '本轮已结束·等待后台';
    const window = batch.entries.filter(entry => (!following || entry.position.start < following.position.start) &&
      (!backgroundEnded || isRoot(entry) || (entry.observedAt ?? -Infinity) <= boundaryTime));
    const roots = window.filter(isRoot);
    const independent = batch.entries.filter(entry => isRoot(entry) && isIndependentRoot(entry, r));
    const startsAfterEnd = (entry: NativeEntry, parent: NativeEntry) =>
      profile.id === 'claude' && parent.kind === 'end' && entry.position.start >= parent.position.end && independent.includes(entry);
    const candidates = roots.filter((entry) => !isIndependentRoot(entry, r) &&
      ((entry.observedAt ?? -Infinity) <= boundaryTime || (entry.kind === 'input' && matchesInput(entry.text, a))));
    const reportReuse = () => {
      for (const entry of independent) {
        if (entry.kind === 'input' && matchesInput(entry.text, a)) {
          const { generation, start, end } = entry.position;
          const position = JSON.stringify([generation, start, end]);
          const reported = a.reportedReuse ??= new Set();
          if (reported.has(position)) continue;
          reported.add(position);
          frame('input-conflict', { ...inputState(a), reason: 'marker_reused', position: entry.position, nextStarted: r.nextStarted },
            [], undefined, a.request.id);
        }
      }
    };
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
    const linkedRoot = roots.find((entry) => entry !== root && window.some((parent) =>
      parent.kind !== 'neutral' && parent.id === entry.parentId && (parent.observedAt ?? -Infinity) <= boundaryTime &&
      !startsAfterEnd(entry, parent)));
    if (linkedRoot) return markConflict(a, 'multiple_native_root_candidates', linkedRoot.position);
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

    const entries = !batch.unexplained && Number.isFinite(boundaryTime) &&
      proveChain(window, root, a.sentAfter, boundaryTime, startsAfterEnd);
    if (!entries) return setEndIssue('conflicting_native_turn_end');
    const anchor = entries[entries.length - 1];
    const end = anchor.kind === 'end' ? anchor : profile.resolveEnd?.({ input: root, entries, started: r.started, boundary: r.boundary });
    if (!end || (end.outcome.kind === 'completed' && anchor === root) || !isCompatible(end, r.boundary) ||
        (a.result && end.outcome.kind !== a.result.outcome.kind) ||
        (latestNativeTime(end) ?? -Infinity) < a.sentAfter || (end.observedAt ?? Infinity) > boundaryTime ||
        ('anchor' in end && (end.anchor.id !== anchor.id || !samePosition(end.anchor.position, anchor.position)))) {
      if (a.result) setEndIssue('conflicting_native_turn_end');
      return;
    }
    a.audited = batch.watermark;
    if (!a.result) finalFrame(a, r, root, anchor, end, entries);
    reportReuse();
    function setEndIssue(issue: string): void {
      if (a.result) return markConflict(a, issue);
      if (a.issue === issue) return;
      a.issue = issue;
      frame('input', inputState(a), [], undefined, a.request.id);
    }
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
          try { path = await host.nativeSessionFile(); } catch { path = null; }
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
    const blocked = fresh && current?.state === 'blocked' ? approval : undefined;
    return { state: closed ? 'closed' : fresh ? current?.state ?? 'unknown' : 'unknown',
      detail: fresh || gap ? statusIssue : 'source_status_expired',
      snapshot: current, rootTurnId: blocked?.rootTurnId ?? round?.id, approval: blocked,
      closed, historicalGap, validUntil: validUntil || undefined };
  }

  const unsubscribe = host.subscribe(onObservation);
  const timer = setInterval(() => {
    if ([...attempts.values()].some(canReconcile)) void refresh();
    if (!stopped && !closed && !gap && now() >= validUntil && !isControlling()) {
      const token = revision;
      void host.status().then((s) => {
        if (token !== revision || stopped) return;
        if (!current || !sameFence(s, current)) onGap('status_read_crossed_source_watermark');
        else validUntil = now() + 45_000;
      }, () => { if (token === revision && !stopped) onGap('source_status_unavailable'); });
    }
  }, pollMs ?? 250);
  timer.unref();

  return {
    get active() { return active; },
    set active(attempt: Attempt | undefined) { active = attempt; },
    get current() { return current; },
    get round() { return round; },
    get gap() { return gap; },
    get stopped() { return stopped; },
    stop() { stopped = true; clearInterval(timer); },
    unsubscribe, inputState, hasUnresolved, nativeStatus, refresh,
    beginPrompt(id: string) { promptInFlight = id; },
    settlePrompt(id: string) {
      if (promptInFlight !== id) return;
      promptInFlight = undefined;
      for (const observed of deferredActivity.splice(0)) publishActivity(observed);
    },
  };
}
