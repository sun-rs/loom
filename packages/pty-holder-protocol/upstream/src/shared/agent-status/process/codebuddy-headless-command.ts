// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/process/codebuddy-headless-command.ts

import { agentArgOptionTokens } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { isPrintModeHeadlessOneShotCommand, optionName } from './print-mode-headless-command'

const NON_INTERACTIVE_FLAGS = new Set(['--serve', '--acp', '--bg', '--background'])

export function isCodebuddyNonInteractiveCommand(tokens: readonly string[]): boolean {
  return (
    isPrintModeHeadlessOneShotCommand(tokens) ||
    agentArgOptionTokens(tokens)
      .slice(1)
      .some((token) => NON_INTERACTIVE_FLAGS.has(optionName(token)))
  )
}
