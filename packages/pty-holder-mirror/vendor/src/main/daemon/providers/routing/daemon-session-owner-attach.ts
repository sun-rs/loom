// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/routing/daemon-session-owner-attach.ts

import {
  SessionNotFoundError,
  TerminalSessionOwnerUnverifiedError
} from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-errors.ts'


type MirrorAttachOptions = {
  sessionId: string
  signal?: AbortSignal
  expectedIncarnationId?: string
  expectedIncarnationIsAuthoritative?: boolean
}

type PtySpawnResult = {
  id: string
  incarnationId?: string
  isReattach: boolean
  exitedBeforeSpawnReply?: boolean
}

type IPtyProvider<R extends PtySpawnResult> = {
  spawn(opts: MirrorAttachOptions): Promise<R>
}

type DaemonSessionOwnerResolver<T> = {
  resolve(id: string, incarnation?: string, authoritative?: boolean): Promise<
    { kind: 'owner'; provider: T } | { kind: 'unknown' } | { kind: 'absent' }
  >
  recordRoute(id: string, provider: T, incarnation?: string): void
  forgetRoute(id: string, provider: T): void
}

function assertClientConnected(signal: MirrorAttachOptions['signal']): void {
  if (signal?.aborted) {
    throw new Error('client_disconnected')
  }
}

export async function spawnDaemonAttachOnly<R extends PtySpawnResult, T extends IPtyProvider<R>>(
  opts: MirrorAttachOptions,
  providers: readonly T[],
  routes: ReadonlyMap<string, T>,
  routeIncarnations: ReadonlyMap<string, string | undefined>,
  resolver: Pick<DaemonSessionOwnerResolver<T>, 'resolve' | 'recordRoute' | 'forgetRoute'>
): Promise<R> {
  assertClientConnected(opts.signal)
  const routed = providers.find((provider) => provider === routes.get(opts.sessionId))
  const direct = routed ?? (providers.length === 1 ? providers[0] : undefined)
  const routedIncarnation = routeIncarnations.get(opts.sessionId)
  const routeNeedsAuthoritativeResolution =
    direct &&
    routed &&
    opts.expectedIncarnationIsAuthoritative === true &&
    routedIncarnation !== opts.expectedIncarnationId
  if (direct && !routeNeedsAuthoritativeResolution) {
    try {
      const result = await direct.spawn(opts)
      if (
        !result.exitedBeforeSpawnReply &&
        result.id === opts.sessionId &&
        result.isReattach === true
      ) {
        resolver.recordRoute(result.id, direct, result.incarnationId)
      }
      return result
    } catch (error) {
      if (!(error instanceof SessionNotFoundError) || providers.length === 1) {
        throw error
      }
      if (routed && routes.get(opts.sessionId) === routed) {
        resolver.forgetRoute(opts.sessionId, routed)
      }
    }
  }

  assertClientConnected(opts.signal)
  const resolution = await resolver.resolve(
    opts.sessionId,
    opts.expectedIncarnationId,
    opts.expectedIncarnationIsAuthoritative
  )
  assertClientConnected(opts.signal)
  if (resolution.kind === 'unknown') {
    throw new TerminalSessionOwnerUnverifiedError(opts.sessionId)
  }
  if (resolution.kind === 'absent') {
    throw new SessionNotFoundError(opts.sessionId)
  }
  try {
    const result = await resolution.provider.spawn(opts)
    if (
      !result.exitedBeforeSpawnReply &&
      result.id === opts.sessionId &&
      result.isReattach === true
    ) {
      resolver.recordRoute(result.id, resolution.provider, result.incarnationId)
    }
    return result
  } catch (error) {
    if (error instanceof SessionNotFoundError && providers.length > 1) {
      throw new TerminalSessionOwnerUnverifiedError(opts.sessionId)
    }
    throw error
  }
}
