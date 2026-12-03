import type { PtyBinding } from '../pty-host.ts';
import { classifyAgyFailure } from './failure.ts';
import {
  antigravityStopReason, isAntigravityStopCanceled, isAntigravityStopFailed, isAntigravityStopStillBusy,
} from './orca/stop.ts';
import type { AgySnapshot, AgyTerminal } from './profile.ts';

export interface AgyStopScope {
  readonly binding: PtyBinding;
  readonly transcriptPath: string;
  /** These positions are supplied by a host that verified the Stop's relation to the native root. */
  readonly inputStep: number;
  readonly finalStep: number;
}

function knownBoolean(a: unknown, b: unknown): boolean | undefined {
  if (a !== undefined && b !== undefined && a !== b) return undefined;
  const value = a ?? b;
  return typeof value === 'boolean' ? value : undefined;
}

function matches(expected: string, primary: unknown, alternate: unknown): boolean {
  return (primary === expected && (alternate === undefined || alternate === expected)) ||
    (primary === undefined && alternate === expected);
}

/** For an already authorized native Stop payload. No hook install, account lookup or private DB. */
export function decodeAgyStop(
  payload: Readonly<Record<string, unknown>>,
  scope: AgyStopScope,
): NonNullable<AgySnapshot['agy']> | null {
  const { binding, transcriptPath, inputStep, finalStep } = scope;
  if (binding.profile !== 'agy' || !matches('Stop', payload.hookEventName, payload.hook_event_name) ||
      !matches(binding.nativeId, payload.conversationId, payload.conversation_id) ||
      payload.cwd !== binding.cwd || !matches(transcriptPath, payload.transcriptPath, payload.transcript_path) ||
      payload.parentConversationId != null || payload.parent_conversation_id != null ||
      (payload.rootConversationId !== undefined && payload.rootConversationId !== binding.nativeId) ||
      (payload.root_conversation_id !== undefined && payload.root_conversation_id !== binding.nativeId) ||
      !Number.isSafeInteger(inputStep) || inputStep < 0 || !Number.isSafeInteger(finalStep) || finalStep < inputStep) {
    return null;
  }

  const reason = antigravityStopReason(payload)?.toUpperCase();
  const fullyIdle = isAntigravityStopStillBusy(payload) ? false : knownBoolean(payload.fullyIdle, payload.fully_idle);
  const continuationActive = knownBoolean(payload.continuationActive, payload.continuation_active);
  const identity = { nativeId: binding.nativeId, inputStep };
  let terminal: AgyTerminal | undefined;
  if (isAntigravityStopFailed(payload) || payload.error === true) {
    const detail = payload.errorMessage ?? payload.error_message ?? payload.error;
    const failure = classifyAgyFailure(typeof detail === 'string' ? detail : '');
    terminal = { ...identity, kind: 'failed', failure };
  } else if (isAntigravityStopCanceled(payload)) {
    terminal = { ...identity, kind: 'aborted', terminationReason: 'USER_CANCELED' };
  } else if (reason === 'NO_TOOL_CALL') {
    terminal = { ...identity, kind: 'completed', finalStep, terminationReason: reason };
  }
  return { fullyIdle, continuationActive, terminal };
}
