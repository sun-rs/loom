// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts

import { restoreProjectedComposerDraft } from '../../../daemon/emulation/terminal-screen-projection.ts'
import { isCompleteAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection.ts'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer.ts'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts.ts'

/** A dialog on a screen, read with the composer's draft put back, unless that draft is exactly the
 *  brief: its own text may read like a dialog. Any other draft may be a dialog's selected row. */
export function readSubmitHoldOnScreen(
  screen: { lines: string[]; draft?: string },
  briefDrafts: readonly string[]
): RuntimeTerminalWaitBlockedReason | null {
  const holdsBrief = briefDrafts.some((brief) => isCompleteAgentPromptDraft(screen.draft, brief))
  const lines = holdsBrief
    ? screen.lines
    : restoreProjectedComposerDraft(screen.lines, screen.draft)
  return findTerminalWaitBlockedSignal(lines.join('\n').toLowerCase(), { wholeText: true })?.reason ?? null
}
