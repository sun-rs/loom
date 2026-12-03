// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/rpc/methods/terminal/terminal-send-method.ts

import { TerminalSend, TerminalSendReceipt } from '../../../../../shared/rpc-contract/terminal/terminal-handle-params'
import type { z } from 'zod'
import {
  isTerminalInputTooLargeWithYield,
  TERMINAL_INPUT_MAX_BYTES,
  TERMINAL_INPUT_TOO_LARGE_ERROR
} from '../../../../../shared/terminal/input/terminal-input'
import type { HolderSendResult } from '../../../../../../../holder-send-result'

export type TerminalSendParameters = z.infer<typeof TerminalSend>

type HolderTerminalSend = {
  send(params: TerminalSendParameters): Promise<HolderSendResult>
  receipt(sessionId: string, actionId: string): HolderSendResult
}

/** Orca's terminal.send method, dispatched by the holder's existing authenticated control transport. */
export const TERMINAL_SEND_METHOD = {
  name: 'terminal.send',
  params: TerminalSend,
  async handler(payload: unknown, holder: HolderTerminalSend): Promise<{ send: HolderSendResult }> {
    const params = this.params.parse(payload)
    if (await isTerminalInputTooLargeWithYield(params.text, TERMINAL_INPUT_MAX_BYTES)) {
      throw new Error(TERMINAL_INPUT_TOO_LARGE_ERROR)
    }
    return { send: await holder.send(params) }
  }
}

export const TERMINAL_SEND_RECEIPT_METHOD = {
  name: 'terminal.sendReceipt',
  params: TerminalSendReceipt,
  handler(payload: unknown, holder: HolderTerminalSend): { send: HolderSendResult } {
    const { terminal, actionId } = this.params.parse(payload)
    return { send: holder.receipt(terminal, actionId) }
  }
}
