// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/sessions/session-input-path.ts

import { SessionInputClosedError } from '@loom/pty-holder-protocol/protocol/daemon-errors'
import type { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'
import type { CreateOrAttachOptions } from '../terminal-host/terminal-host-create-contract'

type SessionInputPath = {
  subprocess: SubprocessHandle
  viewers: Map<symbol, CreateOrAttachOptions['streamClient']>
}

// Keyed by Session so an exited or replaced generation can never answer for its successor.
const inputPaths = new WeakMap<Session, SessionInputPath>()

/** Watch for a live child whose PTY master stops taking input, and tell its current viewer. */
export function trackSessionInput(
  session: Session,
  subprocess: SubprocessHandle,
  report?: (event: string, details: Record<string, unknown>) => void
): void {
  const path: SessionInputPath = { subprocess, viewers: new Map() }
  inputPaths.set(session, path)
  subprocess.onInputClosed?.((reason) => {
    if (!session.isAlive) {
      return
    }
    try {
      report?.('pty-input-closed', { sessionId: session.sessionId, reason })
    } catch {
      // Diagnostics must never stop the viewer from learning input is gone.
    }
    for (const viewer of path.viewers.values()) {
      viewer.onInputClosed?.(session.incarnationId)
    }
  })
}

export function attachSessionInputViewer(
  session: Session,
  token: symbol,
  viewer: CreateOrAttachOptions['streamClient']
): void {
  const path = inputPaths.get(session)
  if (path) {
    path.viewers.set(token, viewer)
  }
}

export function detachSessionInputViewer(session: Session, token: symbol): void {
  inputPaths.get(session)?.viewers.delete(token)
}

export function isSessionInputClosed(session: Session): boolean {
  return session.isAlive && inputPaths.get(session)?.subprocess.isInputClosed?.() === true
}

/** Dropping bytes a retired master cannot take would let every caller report delivery. */
export function writeSessionInput(session: Session, data: string): void {
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
  session.write(data)
  // A native write failure during this call also retires the master.
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
}
