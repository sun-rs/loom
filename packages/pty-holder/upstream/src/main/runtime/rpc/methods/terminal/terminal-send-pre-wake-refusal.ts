// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/rpc/methods/terminal/terminal-send-pre-wake-refusal.ts

import { assertTerminalSendTextWithinLimit } from './terminal-input-delivery'

export async function assertTerminalSendTextsWithinLimit(params: {
  text?: string
}): Promise<void> {
  await assertTerminalSendTextWithinLimit(params.text)
}
