/*
 * MIT License
 *
 * Copyright (c) 2026 Lovecast Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * StablyAI Orca commit 833d887e90db420292bc6613006c615cd7e9e9a1
 * Source: src/main/runtime/terminal/input/agent-prompt-submission-verification.ts
 */

export type PromptStage = 'input_accepted' | 'turn_started'

type TerminalAgent = string

export type RuntimeTerminalPromptSubmit = { readonly pastedAt: number } & (
  | { readonly enteredAt: number }
  | { readonly withheldFor: string }
  | { readonly enter: 'unknown' }
)

export type RuntimeTerminalPromptDelivery = {
  readonly requestId: string
  readonly stages: readonly PromptStage[]
  readonly provider: 'antigravity' | 'claude' | 'codex' | 'unsupported'
  readonly observation: 'supported' | 'unsupported'
  readonly processIncarnation: string
  readonly generation: number
  readonly submit: RuntimeTerminalPromptSubmit
}

export function isTerminalSendSettlementAgent(
  agent: TerminalAgent | null | undefined
): agent is 'antigravity' | 'claude' | 'codex' {
  return agent === 'antigravity' || agent === 'claude' || agent === 'codex'
}

export function buildAcceptedAgentPromptDelivery(args: {
  requestId: string
  foregroundAgent: TerminalAgent | null | undefined
  launchAgent: TerminalAgent | null | undefined
  processIncarnation: string
  generation: number
  submit: RuntimeTerminalPromptSubmit
}): {
  settlementAgent: 'antigravity' | 'claude' | 'codex' | null
  inputAccepted: RuntimeTerminalPromptDelivery
} {
  const settlementAgent = isTerminalSendSettlementAgent(args.foregroundAgent)
    ? args.foregroundAgent
    : isTerminalSendSettlementAgent(args.launchAgent)
      ? args.launchAgent
      : null
  return {
    settlementAgent,
    inputAccepted: {
      requestId: args.requestId,
      stages: ['input_accepted'],
      provider: settlementAgent ?? 'unsupported',
      observation: settlementAgent ? 'supported' : 'unsupported',
      processIncarnation: args.processIncarnation,
      generation: args.generation,
      submit: args.submit
    }
  }
}
