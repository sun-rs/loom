import { randomUUID } from 'node:crypto';
import type {
  AdapterSession, ControlOutcome, ControlResult, Cursor, EventsOptions, PromptOptions, RawEvent, RawEventObserver, RequestRecord,
  ResponseBody, RuntimeEventBody, Session, TurnOutcome,
} from '@botiverse/oar';
import { createSessionKernel, inputImagesRefusal, sealSession } from '@botiverse/oar/kernel';
import { latestNativeTime, type NativeEntry, type NativePosition, type TuiProfile } from './profile.ts';
import { sameFence, type HolderSendResult, type PtyHost, type PtySnapshot } from './pty-host.ts';
import { readTranscript, sha256, type TranscriptWatermark } from './transcript.ts';
import { isRoot, matchesInput, observeEvidence, unresolved, type Attempt, type TuiAttemptLedger } from './session-evidence.ts';

const invalidText = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|[\ud800-\udfff]/u;
export type PromptStage = 'input_accepted' | 'turn_started';

export interface TuiCursor extends Cursor { readonly openId: string }
export type TuiApprovalFact = Required<NonNullable<PtySnapshot['approval']>> & {
  readonly state: 'blocked';
  readonly reason: 'approval';
  readonly nativeId: string;
  readonly rootTurnId: number;
};
export interface TuiCoverage {
  readonly state: PtySnapshot['state'];
  readonly detail?: string;
  readonly snapshot?: PtySnapshot;
  readonly rootTurnId?: number;
  readonly approval?: TuiApprovalFact;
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

export interface TuiSession extends Session {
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
export type { TuiAttemptLedger } from './session-evidence.ts';

function rejected(reason: string, code: 'runtime_refused' | 'unsupported' | 'busy' | 'no_active_turn' = 'runtime_refused'): ResponseBody {
  return { kind: 'rejected', code, reason };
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
  const { attempts, noReplay }: TuiAttemptLedger = options.ledger ?? { attempts: new Map(), noReplay: new Map() };
  const prompts = new Map<string, { digest: string; outcome: Promise<ControlResult> }>();
  const capabilities = { queue: { durable: false }, attribution: 'opaque', images: false } as const;
  let unsubscribed = false;
  let detached = false;
  let controlling = false;

  function frame(type: string, native: unknown, events: RuntimeEventBody[] = [], observedAt?: number, responseTo?: string): RawEvent {
    return kernel.frame({ type: `tui/${type}`, native: { openId, evidence: native }, events, responseTo },
      observedAt === undefined ? undefined : { receivedAt: observedAt });
  }

  const evidence = observeEvidence(host, binding, profile, openId, attempts, kernel, frame, now,
    () => controlling, options.pollMs);
  const { hasUnresolved, inputState, refresh, nativeStatus } = evidence;

  async function decidePrompt(request: RequestRecord): Promise<ResponseBody> {
    const body = request.body;
    if (body.kind !== 'prompt' || body.inputId === undefined) return rejected('invalid_prompt');
    const refusal = inputImagesRefusal(capabilities, body.images);
    if (refusal) return refusal;
    if (body.carries?.length) return rejected('carried inputs must be encoded in one frozen prompt', 'unsupported');
    if (!body.input.trim() || invalidText.test(body.input) || Buffer.byteLength(body.input) > 64 * 1024) {
      return rejected('unsupported prompt text', 'unsupported');
    }
    const actionId = sha256(JSON.stringify([binding.nativeId, body.inputId]));
    const approvalPending = () => evidence.current?.approval;
    if (host.durableSendReceipts && host.getSendReceipt) {
      const prior = await host.getSendReceipt(binding.address, actionId, AbortSignal.timeout(5_000)).catch(() => undefined);
      if (!prior || prior.actionId !== actionId) return settle(undefined);
      if ([prior.paste, prior.submit].some(receipt => receipt.outcome !== 'unknown' || receipt.reason !== 'receipt_missing')) {
        return settle(undefined, prior);
      }
    }
    if (approvalPending()) return rejected('approval_pending', 'busy');
    if (controlling || hasUnresolved()) return rejected('another TUI input is in progress or remains unverified');
    if (!evidence.gap && evidence.current?.state === 'working') return rejected('native root turn is active', 'busy');
    if (evidence.gap || evidence.current?.state !== 'idle') return rejected('trustworthy native idle required');
    const baseline = evidence.current;
    controlling = true;
    evidence.beginPrompt(request.id);
    try {
      await refresh();
      if (hasUnresolved()) return rejected('an earlier TUI input remains unverified');
      const path = await host.nativeSessionFile();
      if (path && profile.matchesTranscriptPath?.(path, binding) === false) return rejected('transcript_path_format');
      const previous = await readTranscript(path, binding, profile);
      if (!path || !previous || previous.trailing) return rejected('complete transcript watermark unavailable');
      if (evidence.stopped || evidence.gap || !evidence.current || !sameFence(evidence.current, baseline) || hasUnresolved()) {
        return approvalPending() ? rejected('approval_pending', 'busy') : rejected('pre_paste_source_changed');
      }
      const digest = sha256(body.input);
      const marker = `[tui-oar:v1 attempt=${randomUUID()} input=${body.inputId} sha256=${digest}]`;
      const attempt: Attempt = {
        request: { id: request.id, seq: request.seq }, openId, inputId: body.inputId, baseline, digest, marker,
        from: previous.watermark, path,
        previousNativeSequence: previous.entries.reduce((last, entry) => Math.max(last, entry.sequence ?? -1), -1),
        sentAfter: now(), phases: [], submitInvoked: false, writePending: true, enter: 'not_sent', issue: 'native_receipt_pending',
      };
      evidence.active = attempt;
      attempts.set(attempt.inputId, attempt);
      frame('input-frozen', { requestId: request.id, inputId: attempt.inputId, marker, digest,
        snapshot: baseline, watermark: previous.watermark });
      if (evidence.stopped || attempt.conflict || hasUnresolved(attempt)) {
        attempts.delete(attempt.inputId);
        evidence.active = undefined;
        return approvalPending() ? rejected('approval_pending', 'busy') : rejected('pre_paste_source_changed');
      }
      attempt.submitInvoked = true;
      const received = await Promise.try(() => host.send(binding.address, actionId, `${marker}\n${body.input}`, baseline))
        .catch(() => undefined);
      if (!received && host.getSendReceipt && !evidence.stopped) {
        const lookup = attempt.receiptLookup = new AbortController();
        const signal = AbortSignal.any([lookup.signal, AbortSignal.timeout(30_000)]);
        void Promise.try(() => host.getSendReceipt?.(binding.address, actionId, signal))
          .then((receipt) => { if (!signal.aborted) settle(attempt, receipt); }).catch(() => {});
      }
      return settle(attempt, received);
    } finally {
      controlling = false;
    }
    function settle(tracked: Attempt | undefined, received?: HolderSendResult): ResponseBody {
      const attempt: Partial<Attempt> = tracked ?? {};
      const write = received?.actionId === actionId ? received : undefined;
      const submit = write?.submit;
      const partial = write?.paste.outcome === 'partial' && submit?.outcome === 'zero' ? write.paste : undefined;
      attempt.refused = write?.paste.outcome === 'zero' && submit?.outcome === 'zero' ? write.paste.reason : undefined;
      if (write?.paste.outcome === 'full' && submit?.outcome === 'zero' &&
          (submit.reason === 'submit_preflight_failed_draft_cleared' ||
            binding.profile === 'claude' && submit.reason.startsWith('submit_preflight_failed'))) attempt.refused = submit.reason;
      attempt.writePending = attempt.refused === undefined && !partial &&
        (write?.paste.outcome !== 'full' || (submit?.outcome !== 'zero' && submit?.outcome !== 'full'));
      attempt.enter = attempt.writePending ? 'unknown' : submit?.outcome === 'full' ? 'written' : 'not_sent';
      attempt.submitInvoked = attempt.enter !== 'not_sent';
      if (write?.paste.outcome === 'full') attempt.phases = ['input_accepted'];
      const reason = attempt.refused ?? partial?.reason ?? (submit && 'reason' in submit ? submit.reason : 'holder_write_effect_unknown');
      attempt.issue = attempt.enter === 'written' ? 'native_receipt_pending' : reason;
      if ((attempt.refused !== undefined || partial) && evidence.active === attempt) evidence.active = undefined;
      const native = { ...(tracked ? inputState(tracked) : { enter: attempt.enter }), write };
      if (tracked) frame('input', native, [], undefined, request.id);
      void refresh();
      if (attempt.refused !== undefined) return { kind: 'rejected', code: 'runtime_refused', reason, native: { write } };
      if (attempt.enter !== 'written') return { kind: 'rejected', code: 'runtime_refused', reason,
        native: { ...native, kind: 'verifying', retryable: false } };
      return { kind: 'accepted', native };
    }
  }

  const adapter: AdapterSession = {
    id: binding.nativeId, capabilities,
    prompt: (input, { inputId, images, origin, carries } = {}) => {
      const body = { kind: 'prompt' as const, input, inputId, images, origin, carries };
      const id = inputId!; // sealSession identifies the input before calling the adapter.
      const digest = sha256(input);
      const pending = prompts.get(id);
      const attempt = attempts.get(id);
      const previous = pending ?? attempt ?? noReplay.get(id);
      if (previous && (previous.digest !== digest || images?.length || carries?.length)) {
        return Promise.reject(new Error('inputId is already bound to a different prompt'));
      }
      if (pending) return pending.outcome;
      if (attempt?.openId === openId && !attempt.refused) {
        const request = kernel.records()[attempt.request.seq];
        const response = kernel.records().find((record) => record.kind === 'response' && record.requestId === attempt.request.id);
        if (request?.kind === 'request' && response?.kind === 'response') return Promise.resolve({ request, response });
      }
      const outcome = Promise.resolve().then(async () => {
        const control = await kernel.control(body, previous && !attempt?.refused ? () => ({
          kind: 'rejected', code: 'runtime_refused', reason: 'input_already_tracked',
          native: { ...(attempt ? inputState(attempt) : noReplay.get(id)),
            kind: attempt && unresolved(attempt) ? 'verifying' : 'already_tracked', retryable: false },
        }) : decidePrompt);
        evidence.settlePrompt(control.request.id);
        return control;
      }).finally(() => prompts.delete(id));
      prompts.set(id, { digest, outcome });
      return outcome;
    },
    queue: (input, options) => kernel.control({ kind: 'queue', input, ...options },
      () => rejected('TUI runtime does not own a delivery queue', 'unsupported')),
    abort: () => kernel.control({ kind: 'abort' }, async () => {
      if (!host.conditionalInterrupt && !host.nativeInterrupt) return rejected('host has no native interruption', 'unsupported');
      const expected = evidence.current;
      if (evidence.gap || expected?.state !== 'working' || controlling || !evidence.round) {
        return rejected('no stable active root turn', 'no_active_turn');
      }
      const r = evidence.round;
      controlling = true;
      try {
        if (!host.nativeInterrupt) {
          const a = r.attempt;
          if (!a || a.conflict || !unresolved(a) || a.writePending || a.enter === 'not_sent') {
            return rejected('no stable active root turn', 'no_active_turn');
          }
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
          if (evidence.stopped || evidence.gap || evidence.round !== r || !evidence.current || !sameFence(expected, newest) || !sameFence(expected, evidence.current)) {
            return rejected('interrupt fence changed', 'no_active_turn');
          }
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
        evidence.stop();
        evidence.active?.receiptLookup?.abort();
        if (!unsubscribed) {
          evidence.unsubscribe();
          unsubscribed = true;
        }
        await Promise.allSettled([...prompts.values()].map(({ outcome }) => outcome));
        await host.dispose?.();
        detached = true;
        const active = evidence.active;
        if (active && !active.round?.boundary && !active.conflict && active.enter !== 'not_sent') {
          active.issue = 'observation_window_closed';
        }
        for (const [id, attempt] of attempts) {
          if (unresolved(attempt)) continue;
          if (!attempt.refused) noReplay.set(id, { digest: attempt.digest, requestId: attempt.request.id });
          attempts.delete(id);
        }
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
    if (a.result && !unresolved(a)) {
      const record = a.result.openId === openId ? kernel.records()[a.result.seq] : undefined;
      const reply = record?.kind === 'frame' && record.body.events.find((event) => event.kind === 'text_delta');
      return reply ? { ...a.result, text: reply.text } : a.result;
    }
    return { kind: 'verifying', reason: a.refused ?? a.conflict ?? a.issue ?? 'native_terminal_evidence_pending' };
  }

  function resolveInput(inputId: string, resolution: TuiInputResolution): TuiInputStatus {
    const a = attempts.get(inputId);
    if (evidence.stopped || !a || a.request.id !== resolution.requestId || (a.writePending && controlling) || !unresolved(a)) {
      throw new Error('no matching unresolved TUI input');
    }
    if (!resolution.operator.trim() || !resolution.evidence.trim()) throw new Error('operator and evidence are required');
    a.resolution = { requestId: resolution.requestId, operator: resolution.operator, evidence: resolution.evidence };
    a.receiptLookup?.abort();
    if (evidence.active === a) evidence.active = undefined;
    const status = inputState(a);
    frame('input-resolved', { ...status, snapshot: evidence.current, resolvedAt: now(), priorReceipt: a.receipt }, [], undefined, a.request.id);
    return status;
  }

  return {
    ...sealed, openId,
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
    promptVerified: async (text, options) => {
      const result = await sealed.prompt(text, options);
      const reply = result.response.body;
      if (reply.kind !== 'rejected') return result;
      const evidence = reply.native as { kind?: string; enter?: 'not_sent' | 'unknown' } | undefined;
      return evidence?.kind === 'verifying' && (evidence.enter === 'not_sent' || evidence.enter === 'unknown')
        ? { ...result, kind: 'verifying', reason: reply.reason, enter: evidence.enter, retryable: false }
        : result;
    },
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
