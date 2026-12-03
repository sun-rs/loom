// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/output/shell-ready-marker-timing.ts

/** Share marker timing across daemon/relay/local transports to prevent double startup delivery and unnecessary waits. */

/** zsh precmd/bash PROMPT_COMMAND emit when input is ready; other wrapped shells emit during startup before the reader. */
export function shellReadyMarkerComesFromLineEditor(shellPath: string): boolean {
  const shellName = shellPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
  return shellName === 'bash' || shellName === 'zsh'
}
