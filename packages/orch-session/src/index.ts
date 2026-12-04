import { isTuiSession, type CubeRegistry } from '@loom/cube';
import { addressOf } from './upstream/orchestration-caller-identity.ts';
import type { CallerIdentity, SessionAuthority } from './upstream/orchestration-compatibility-authority.ts';
import { matchesObservation, verifyOrchestrationCaller } from './upstream/verify-orchestration-compatibility-caller.ts';

export { runBoundToCoordinator } from './upstream/orchestration-caller-identity.ts';
export type { RunCoordinatorBinding } from './upstream/run-coordinator-orca-session.ts';
export type { CallerIdentity } from './upstream/orchestration-compatibility-authority.ts';

type Observe = Parameters<CubeRegistry['onSession']>[1];
export type CubeSession = Parameters<Observe>[1];
export type SessionKey = Readonly<Parameters<Observe>[0]>;
export type SessionAddress = Pick<SessionKey, 'runtime' | 'nativeId'>;
export type SessionTarget = Readonly<{ key: SessionKey; session: CubeSession; cursor: number | undefined }>;
export type TargetResolution = { kind: 'live'; target: SessionTarget } | { kind: 'absent' } | { kind: 'needs-review' };
export type Generation = 'current' | 'needs-review';
export type WriteChannel = 'tui' | 'durable' | 'prompt';
export type WriterIdentity = Readonly<{ key: SessionKey; channel: WriteChannel; nativeInstance?: string }>;
export type ChannelAvailable = (target: SessionTarget, channel: WriteChannel) => boolean;

function verifiedNativeInstance({ key, session }: SessionTarget): string | undefined {
  if (key.runtime !== 'tui' || !isTuiSession(session) || session.openId !== key.openId) return;
  const { state, snapshot } = session.nativeStatus();
  if (state === 'unknown' || state === 'closed' || !snapshot) return;
  const { coreId, pid, programEpoch, nativeId } = snapshot.binding;
  if (nativeId === key.nativeId && Number.isSafeInteger(pid) && pid > 0 &&
      [coreId, programEpoch, nativeId].every(part => part && part === part.trim())) {
    return JSON.stringify([coreId, pid, programEpoch, nativeId]);
  }
}

function channelOf({ key, session }: SessionTarget): WriteChannel | undefined {
  const status = session.status().value;
  const tui = key.runtime === 'tui';
  const durable = !tui && session.capabilities.queue.durable;
  if (status.kind === 'running') return durable ? 'durable' : undefined;
  if (status.released || status.pendingPrompt) return;
  return tui ? 'tui' : durable ? 'durable' : 'prompt';
}

export function createSessionRoster(
  cube: Pick<CubeRegistry, 'onSession'>,
  history: Parameters<CubeRegistry['onSession']>[0],
  available: ChannelAvailable,
) {
  const sessions = new Map<string, SessionAuthority>();
  const callers = new WeakMap<object, SessionKey>();
  const admissions = new Set<(target: SessionTarget, nativeInstance: string) => void>();
  const lookup = (address: SessionAddress) => sessions.get(addressOf(address));
  const unobserve = cube.onSession(history, (key, session, cursor) => {
    const id = addressOf(key);
    const target = Object.freeze({ key: Object.freeze({ ...key }), session, cursor });
    const authority: SessionAuthority = { target };
    sessions.set(id, authority);
    return () => { if (sessions.get(id) === authority) sessions.delete(id); };
  });

  function resolveTarget(address: SessionAddress, expected?: { openId?: string | null }): TargetResolution {
    const target = lookup(address)?.target;
    if (expected && !matchesObservation(address, target?.key, expected.openId)) return { kind: 'needs-review' };
    return target ? { kind: 'live', target } : { kind: 'absent' };
  }

  const authenticateCaller = (evidence: unknown) => verifyOrchestrationCaller(evidence, callers, lookup);
  function writer(target: SessionTarget): WriterIdentity | undefined {
    const authority = lookup(target.key);
    const caller = authority?.caller;
    if (authority?.target !== target || !caller) return;
    const channel = channelOf(target);
    if (channel && available(target, channel) && authenticateCaller(caller)) {
      const nativeInstance = verifiedNativeInstance(target);
      return Object.freeze({ key: target.key, channel, ...(nativeInstance && { nativeInstance }) });
    }
  }

  return {
    resolveTarget,
    generation(address: SessionAddress, openId: string | null | undefined): Generation {
      return resolveTarget(address, { openId }).kind === 'live' ? 'current' : 'needs-review';
    },
    onWorkerAdmission(admit: (target: SessionTarget, nativeInstance: string) => void): () => void {
      admissions.add(admit);
      return () => { admissions.delete(admit); };
    },
    /** Called by the trusted host after it admits this exact observation. */
    bind(target: SessionTarget): CallerIdentity | undefined {
      const authority = lookup(target.key);
      if (authority?.target !== target || !matchesObservation(target.key, authority.target.key, target.key.openId)) return;
      const nativeInstance = verifiedNativeInstance(target);
      if (nativeInstance) for (const admit of admissions) admit(target, nativeInstance);
      if (!authority.caller) {
        authority.caller = Object.freeze({ key: target.key });
        callers.set(authority.caller, target.key);
      }
      return authority.caller;
    },
    authenticateCaller,
    unbind(evidence: unknown) {
      const caller = authenticateCaller(evidence);
      if (caller) delete lookup(caller.key)!.caller;
    },
    writer,
    isWritable: (target: SessionTarget) => writer(target) !== undefined,
    candidates(): SessionTarget[] {
      return [...sessions.values()].map(({ target }) => target).filter(target => writer(target) !== undefined);
    },
    close() {
      sessions.clear();
      admissions.clear();
      unobserve();
    },
  };
}

export type SessionRoster = ReturnType<typeof createSessionRoster>;
