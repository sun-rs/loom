// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/input/terminal-agent-prompt.ts

import type { DraftState, PtyEffect, PtySnapshot } from '@loom/pty-holder-protocol/pty-host-contract'

type PromptStages = {
  inspectDraft(expected: PtySnapshot, pastedText?: string): Promise<DraftState>
  paste(expected: PtySnapshot, text: string): Promise<PtyEffect>
  submit(expected: PtySnapshot): Promise<PtyEffect>
  skipWrite(stage: 'paste' | 'submit', reason: string): Promise<unknown>
}

/** Unix owner delivery uses the same two-stage prompt order and leaves withheld drafts in place. */
export async function writeTerminalAgentPrompt(
  writer: PromptStages,
  text: string,
  expected: PtySnapshot
): Promise<void> {
  const beforeWrite = await writer.inspectDraft(expected)
  if (beforeWrite !== 'empty') {
    await writer.skipWrite('paste', 'paste_preflight_failed')
    await writer.skipWrite('submit', 'paste_not_accepted')
    return
  }

  // Send the whole bracketed paste frame together through the physical owner.
  const initialWrite = await writer.paste(expected, text)
  if (initialWrite.kind !== 'accepted') {
    if (initialWrite.kind === 'refused') await writer.skipWrite('paste', initialWrite.reason)
    await writer.skipWrite('submit', 'paste_not_accepted')
    return
  }

  // A withheld Enter leaves the pasted text in place. Verify the caught-up composer first.
  const withheldFor = await writer.inspectDraft(expected, text) !== 'exact'
  if (withheldFor) {
    await writer.skipWrite('submit', 'submit_preflight_failed')
  } else {
    const submitted = await writer.submit(expected)
    if (submitted.kind === 'refused') await writer.skipWrite('submit', submitted.reason)
  }
}
