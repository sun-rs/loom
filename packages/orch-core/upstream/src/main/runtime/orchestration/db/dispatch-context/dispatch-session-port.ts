import { OrchestrationError } from '../../orchestration-error'

export type DispatchSessionAddress = { runtime: string; nativeId: string }
export type DispatchSessionKey = DispatchSessionAddress & { openId?: string }
export type DispatchWriteChannel = 'tui' | 'durable' | 'prompt'

type Target = Readonly<{ key: DispatchSessionKey; cursor: number | undefined }>

/** The parts of the orch-session roster used by the synchronous Dispatch transactions. */
export interface DispatchSessionPort {
  resolveTarget(address: DispatchSessionAddress, expected?: { openId?: string | null }):
    | { kind: 'live'; target: Target }
    | { kind: 'absent' | 'needs-review' }
  writer(target: Target): { key: DispatchSessionKey; channel: DispatchWriteChannel; nativeInstance?: string } | undefined
  authenticateCaller(evidence: unknown): { key: DispatchSessionKey } | undefined
  onWorkerAdmission?(admit: (target: Target, nativeInstance: string) => void): () => void
}

export function dispatchSessionAddress({ runtime, nativeId }: DispatchSessionAddress): string {
  return JSON.stringify([runtime, nativeId])
}

export function requireDispatchTarget(sessions: DispatchSessionPort | undefined, address: DispatchSessionKey) {
  const resolved = sessions?.resolveTarget(address, address.openId === undefined ? undefined : { openId: address.openId })
  const writer = resolved?.kind === 'live' ? sessions?.writer(resolved.target) : undefined
  if (!writer?.key.openId || resolved?.kind !== 'live') {
    throw new OrchestrationError('dispatch_target_unavailable', 'The Dispatch target has no current writable session.')
  }
  return {
    assigneeHandle: dispatchSessionAddress(writer.key),
    processIncarnation: writer.key.openId,
    nativeInstance: writer.nativeInstance ?? null,
    channel: writer.channel,
    cursor: resolved.target.cursor ?? null
  }
}

export type DispatchTarget = ReturnType<typeof requireDispatchTarget>
