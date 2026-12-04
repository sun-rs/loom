// Orca 665ee162: src/main/runtime/orchestration/terminal-authority/verify-orchestration-compatibility-caller.ts
import type { SessionAddress, SessionKey } from '../index.ts'
import { addressOf } from './orchestration-caller-identity.ts'
import type { CallerIdentity, SessionAuthority } from './orchestration-compatibility-authority.ts'
import { matchesProcessIncarnation } from './worker-terminal-process-liveness.ts'

export function matchesObservation(
  address: SessionAddress,
  current: SessionKey | undefined,
  openId: string | null | undefined
): boolean {
  if (!current || !openId) {
    return false
  }
  return matchesProcessIncarnation(addressOf(current), current.openId, `${addressOf(address)}:${openId}`)
}

/** Exact live authority and its trusted caller binding must agree before accepting an identity. */
export function verifyOrchestrationCaller(
  evidence: unknown,
  bindings: WeakMap<object, SessionKey>,
  getOrchestrationDispatchAuthority: (address: SessionAddress) => SessionAuthority | undefined
): CallerIdentity | undefined {
  if (typeof evidence !== 'object' || evidence === null) {
    return undefined
  }
  const bound = bindings.get(evidence)
  if (!bound) {
    return undefined
  }
  const terminal = getOrchestrationDispatchAuthority(bound)
  if (!terminal || terminal.caller !== evidence || !matchesObservation(bound, terminal.target.key, bound.openId)) {
    return undefined
  }
  return terminal.caller
}
