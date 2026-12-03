// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/rpc/methods/terminal/terminal-send-method.ts

import { defineMethod } from '../../core'
import type { z } from 'zod'
import { TerminalSend, TerminalSendReceipt } from '../../../../../shared/rpc-contract/terminal/terminal-handle-params'
import { assertTerminalSendTextsWithinLimit } from './terminal-send-pre-wake-refusal'

export type TerminalSendParameters = z.infer<typeof TerminalSend>

export const TERMINAL_SEND_METHOD =
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    params: TerminalSend,
    handler: async (params, { runtime }) => {
      await assertTerminalSendTextsWithinLimit(params)
      const result = await runtime.sendTerminalAgentPrompt(params)
      return { send: result }
    }
  })

export const TERMINAL_SEND_RECEIPT_METHOD = defineMethod({
  name: 'terminal.sendReceipt',
  permission: 'workspace',
  params: TerminalSendReceipt,
  handler: async ({ terminal, actionId }, { runtime }) => ({
    send: await runtime.getTerminalSendReceipt(terminal, actionId)
  })
})
