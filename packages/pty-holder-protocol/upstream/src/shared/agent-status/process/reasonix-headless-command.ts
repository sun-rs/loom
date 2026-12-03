// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-status/process/reasonix-headless-command.ts

import { isPrintModeHeadlessOneShotCommand } from './print-mode-headless-command'

// Reasonix runs headless via `-p`/`--print` or the `run` subcommand; neither hosts the interactive TUI.
export function isReasonixHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (tokens.slice(1).some((token) => token === 'run')) {
    return true
  }
  return isPrintModeHeadlessOneShotCommand(tokens)
}
