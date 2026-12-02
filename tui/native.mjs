import { observesSession } from '../lib/agent-session/lib/lifecycle.mjs';
import { isClaudeEndTurn, isClaudeStopSummary, isClaudeTranscriptEnd } from '../adapters/claude/parse.mjs';
import { completedClaudeTurns, provesClaudeTurnEnd } from '../relay/sources.mjs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { jsonlTail } from '../runtimes/tui/read-jsonl.mjs';
import { agyDeliveryParts, claudeDigestVersion } from '../inbox/message.mjs';
import { hookObservation } from './providers.mjs';

function inside(root, path) {
  const child = relative(root, path);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

export function nativeState(provider, { hookSink, evidenceRoot, cwd, sessionId, configDir, boundTranscript = false,
  resumedAt, expectedPayload, includeEndTurn = false }) {
  const readHook = jsonlTail();
  const readTranscript = jsonlTail();
  const receipts = new Map();
  const changedInputs = new Set();
  let transcript;
  let candidate;
  let state;
  let userPrompt;
  let activeTurn;
  let activeSince;
  let activeInputId;
  let activeHookKey;
  let turnSequence = 0;
  let sessionChanged = false;
  let interruption = 0;
  let transcriptOrder = 0;
  let hookOrder = 0;
  const at = row => row.receivedAt ?? (Date.parse(row.timestamp ?? row.created_at) || Date.now());

  async function hooks() {
    const observations = [];
    for (const row of await readHook(hookSink)) {
      if (resumedAt !== undefined && !(row.receivedAt >= resumedAt)) continue;
      if (provider.id === 'claude' && row.hook_event_name === 'SessionBindingChanged' &&
          row.session_id === sessionId && row.observed_session_id !== sessionId) {
        sessionChanged = true;
        continue;
      }
      const event = hookObservation(provider, row, expectedPayload);
      if (!event?.sessionId) continue;
      if (sessionId && event.sessionId !== sessionId) {
        sessionChanged = true;
        continue;
      }
      sessionId ??= event.sessionId;
      candidate ??= event.transcriptPath;
      const begin = ['PreInvocation', 'UserPromptSubmit'].includes(row.hook_event_name) && event.phase === 'busy';
      observations.push({ ...event, beginKey: begin ? event.key ?? hookOrder : undefined,
        ...(provider.id === 'agy' && row.hook_event_name === 'Stop' && row.fullyIdle === false && { partialStop: true }),
        ...(provider.id === 'agy' && row.hook_event_name === 'Stop' && row.fullyIdle === true &&
          event.phase === 'idle' && !event.interrupted && Number.isSafeInteger(row.receivedAt) && { fullyIdleStop: row.receivedAt }),
        startup: row.hook_event_name === 'SessionStart',
        observedAt: at(row), order: hookOrder++, source: 'hook' });
    }
    return observations;
  }

  function record(event) {
    if (event.inputId) {
      const sources = receipts.get(event.inputId) ?? new Map();
      const seen = sources.get(event.source) ?? new Map();
      seen.set(event.key ?? event.order, event);
      sources.set(event.source, seen);
      receipts.set(event.inputId, sources);
      changedInputs.add(event.inputId);
    }
    if (event.receiptOnly || state && (event.observedAt < state.observedAt || event.startup && state.phase === 'busy')) return;
    if (event.compactionFinished) {
      // Compaction can run with or without a user turn. Only a real turn
      // already in progress can keep the session busy after it finishes.
      state = { ...event, phase: activeSince === undefined ? 'idle' : 'busy' };
      return;
    }
    if (event.prompt && !(event.genericApproval && userPrompt?.kind === 'awaiting-choice')) {
      const current = userPrompt?.kind === event.prompt.kind;
      const details = current && userPrompt.options != null && event.prompt.options == null ? userPrompt : event.prompt;
      userPrompt = { kind: details.kind, summary: details.summary, options: details.options,
        tool: event.promptTool ?? (current ? userPrompt.tool : undefined),
        since: current ? userPrompt.since : event.observedAt };
    }
    if (event.clearPrompt && (event.clearPrompt === true || event.clearPrompt === userPrompt?.tool)) userPrompt = undefined;
    if (event.endByHc && state?.phase === 'busy') {
      state = { ...state, observedAt: event.observedAt, transcriptEndAt: event.observedAt };
    }
    if (!event.phase) return;
    if (event.phase === 'busy') {
      if (state?.phase !== 'busy' || event.turnId && activeTurn && event.turnId !== activeTurn ||
          event.inputId && activeInputId && event.inputId !== activeInputId ||
          event.beginKey != null && activeHookKey != null && event.beginKey !== activeHookKey) {
        activeSince = event.observedAt;
        turnSequence++;
        activeInputId = undefined;
        activeHookKey = undefined;
      }
      activeTurn = event.turnId ?? activeTurn;
      activeInputId = event.inputId ?? activeInputId;
      activeHookKey = event.beginKey ?? activeHookKey;
    }
    if (event.beginKey != null || ['idle', 'unknown', 'error', 'rate-limit'].includes(event.phase)) userPrompt = undefined;
    if (event.phase === 'idle' || event.phase === 'unknown') {
      if (activeTurn && event.turnId && activeTurn !== event.turnId) return;
      activeTurn = undefined;
      activeSince = undefined;
      activeInputId = undefined;
      activeHookKey = undefined;
    }
    if (event.interrupted) interruption += 1;
    state = event;
  }

  function validTranscript(path) {
    if (!isAbsolute(path) || extname(path) !== '.jsonl' ||
        /(?:^|\/)(?:provider-homes|memories[^/]*|\.env[^/]*)(?:\/|$)/i.test(path)) return false;
    if (inside(evidenceRoot, path)) return true;
    if (!boundTranscript || !/^[a-z0-9_-]+$/i.test(sessionId ?? '')) return false;
    if (provider.id === 'claude') return path.includes('/projects/') && basename(path) === `${sessionId}.jsonl`;
    if (provider.id === 'codex') return path.includes('/sessions/') && path.endsWith(`-${sessionId}.jsonl`);
    return provider.id === 'agy' && path.includes(`/antigravity-cli/brain/${sessionId}/`) &&
      /^transcript(?:_full)?\.jsonl$/.test(basename(path));
  }

  return {
    changedInputs,
    async readIdentity() {
      await hooks();
      return { sessionId, identityChanged: sessionChanged };
    },
    async read() {
      const observations = await hooks();
      if (!transcript && !candidate && provider.id === 'claude' && boundTranscript && sessionId && cwd) {
        const located = await provider.transcript.locate({ sessionId, cwd, configDir }).catch(() => null);
        if (located) candidate = located;
      }
      if (!transcript && typeof candidate === 'string' && validTranscript(candidate)) {
        const paths = provider.id === 'agy' ? [join(dirname(candidate), 'transcript_full.jsonl'), candidate] : [candidate];
        for (const path of paths) {
          const info = await lstat(path).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (!info?.isFile()) continue;
          const actual = await realpath(path).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          if (actual && validTranscript(actual) && (actual === path || provider.id === 'claude')) {
            transcript = actual;
            break;
          }
        }
      }
      let verifiedEnds;
      for (const row of await readTranscript(transcript)) {
        if (!observesSession(row, sessionId, resumedAt)) continue;
        const endByHc = provider.id === 'claude' && includeEndTurn && isClaudeEndTurn(row);
        const closure = provider.id === 'claude' && (endByHc || isClaudeTranscriptEnd(row) || isClaudeStopSummary(row));
        if (closure) {
          verifiedEnds ??= new Map(completedClaudeTurns(transcript, sessionId, { includeEndTurn })
            .filter(provesClaudeTurnEnd).map(turn => [turn.endedAt, turn.boundary]));
          const boundary = verifiedEnds.get(row.timestamp);
          if (!boundary || endByHc !== (boundary === 'end_turn')) continue;
        }
        const event = endByHc ? { endByHc } : closure ? { phase: 'idle' } : provider.transcriptRow(row, expectedPayload);
        if (!event) continue;
        const { userText, ...fields } = event;
        const observedAt = at(row);
        const parts = userText && expectedPayload ? agyDeliveryParts(userText, expectedPayload) : [];
        const anchor = parts.length && observations.find(candidate => candidate.source === 'hook' &&
          candidate.inputId === parts[0].id && Math.abs(candidate.observedAt - observedAt) <= 5000);
        const native = { ...fields, sessionId, observedAt: Math.max(observedAt, anchor?.observedAt ?? 0),
          order: transcriptOrder++, source: 'transcript' };
        if (parts.length) for (const part of parts) observations.push({ ...native, inputId: part.id, payloadDigest: part.digest,
          receiptOnly: part.id !== parts[0].id });
        else observations.push(native);
      }
      observations.push(...await hooks());
      observations.sort((a, b) => a.observedAt - b.observedAt || (a.source === b.source ? a.order - b.order : a.source === 'hook' ? 1 : -1));
      for (const observation of observations) record(observation);
      const hcEndAfter = state?.partialStop ? state.observedAt : state?.transcriptEndAt;
      return {
        sessionId, phase: sessionChanged ? 'unknown' : state?.phase, source: state?.source, observedAt: state?.observedAt, interruption,
        activeTurn, activeSince, activeInputId, turnSequence, transcriptPath: transcript,
        ...(!sessionChanged && state?.fullyIdleStop != null && { fullyIdleStop: state.fullyIdleStop }),
        ...(!sessionChanged && !userPrompt && hcEndAfter !== undefined && { hcEndAfter }),
        ...(!sessionChanged && userPrompt && { userPrompt: { kind: userPrompt.kind, since: userPrompt.since,
          summary: userPrompt.summary, options: userPrompt.options } }),
        ...(sessionChanged && { identityChanged: true }),
      };
    },
    confirmations(id) {
      const sources = receipts.get(id);
      const hook = [...(sources?.get('hook')?.values() ?? [])];
      const transcript = [...(sources?.get('transcript')?.values() ?? [])];
      const count = Math.max(hook.length, transcript.length);
      const anchor = hook[0] ?? transcript[0];
      const digests = [...new Set([...hook, ...transcript].map(event => event.payloadDigest).filter(Boolean))];
      return {
        count, hook: hook.length, transcript: transcript.length,
        ...(digests.length && { digests,
          ...(provider.id === 'claude' && expectedPayload?.(id) && { digestVersion: claudeDigestVersion }) }),
        ...(anchor && { source: anchor.source, at: anchor.observedAt, sessionId: anchor.sessionId, turnId: anchor.turnId }),
      };
    },
  };
}
