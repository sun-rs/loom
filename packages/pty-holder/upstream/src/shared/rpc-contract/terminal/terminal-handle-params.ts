// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/rpc-contract/terminal/terminal-handle-params.ts

import * as z from 'zod'

export const TerminalHandle = z.object({
  terminal: z.string().min(1, 'Missing terminal handle'),
  expectedIncarnationId: z.string().min(1, 'Missing PTY incarnation')
})

const TerminalBinding = z.object({
  coreId: z.string().min(1),
  address: z.string().min(1),
  createdMs: z.number().finite().nonnegative(),
  pid: z.number().int().positive(),
  programEpoch: z.string().min(1),
  cwd: z.string(),
  nativeId: z.string(),
  profile: z.string()
})

const TerminalExpectation = z.object({
  binding: TerminalBinding,
  connection: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
  turn: z.number().int().nonnegative(),
  state: z.enum(['idle', 'working', 'done', 'blocked', 'error', 'closed', 'unknown'])
})

export const TerminalSendReceipt = TerminalHandle.pick({ terminal: true }).extend({
  actionId: z.string().min(1).max(128)
}).strict()

// Keep Orca's named terminal/text/prompt/Enter inputs. The holder accepts only the staged prompt form.
export const TerminalSend = TerminalHandle.extend({
  actionId: z.string().min(1).max(128),
  text: z.string().min(1),
  enter: z.literal(true),
  agentPrompt: z.literal(true),
  expect: TerminalExpectation
}).strict()
