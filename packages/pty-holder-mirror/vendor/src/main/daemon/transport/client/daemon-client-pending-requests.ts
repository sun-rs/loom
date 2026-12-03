// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/transport/client/daemon-client-pending-requests.ts

import {
  parseTerminalStartFailure,
  terminalStartError
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure.ts'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  decodeDaemonResponseError
} from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-errors.ts'
import type { RpcResponse } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-rpc-contract.ts'

import { addNodePtyRecoveryHint } from '../../pty-subprocess/node-pty-error-hints.ts'

export type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  cancelDeadline: () => void
}

export class DaemonPendingRequests {
  private requests = new Map<string, PendingRequest>()

  get size(): number {
    return this.requests.size
  }

  add(id: string, pending: PendingRequest): void {
    this.requests.set(id, pending)
  }

  drop(id: string): void {
    this.requests.delete(id)
  }

  settle(response: RpcResponse): void {
    if (response.id) {
      const pending = this.requests.get(response.id)
      if (pending) {
        this.requests.delete(response.id)
        pending.cancelDeadline()
        if (response.ok) {
          pending.resolve(response.payload)
        } else {
          const failure = parseTerminalStartFailure(response.terminalStartFailure)
          const decoded = failure
            ? terminalStartError(response.error, failure.cause, failure.incarnationId)
            : decodeDaemonResponseError(response.error)
          pending.reject(
            decoded instanceof DaemonProtocolError
              ? new DaemonProtocolError(addNodePtyRecoveryHint(response.error))
              : decoded
          )
        }
      }
    }
  }

  // Keep transport failures distinct from refusal replies: only the former may tear down shared sockets.
  rejectAll(reason: string): void {
    for (const [id, pending] of this.requests) {
      pending.cancelDeadline()
      pending.reject(new DaemonConnectionLostError(reason))
      this.requests.delete(id)
    }
  }
}
