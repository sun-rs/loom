// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/ingress/terminal-query-reply-delivery.ts

import type { PtyStartupReplyDelivery } from './pty-startup-reply-delivery'
import {
  extractOnlyTerminalQueryReplies,
  isOscColorQueryReply,
  needsCookedEchoSafeQueryReply
} from '../../protocol/queries/terminal-query-reply'

/** Return true only after writing the whole payload. Cooked-echo-risk-only replies arm echo protection and bypass startup gating.
 * Keep CPR/DA/mixed payloads on the host’s ordered path so replies cannot splice into buffered startup commands; accepted writes retain caller order. */
export function deliverTerminalQueryReplyPayload(
  data: string,
  delivery: Pick<PtyStartupReplyDelivery, 'answer'>,
  suppressOscColorReplies = false
): boolean {
  const replies = extractOnlyTerminalQueryReplies(data)
  if (!replies || !replies.every(needsCookedEchoSafeQueryReply)) {
    return false
  }
  let accepted = false
  for (const reply of replies) {
    accepted =
      (suppressOscColorReplies && isOscColorQueryReply(reply)) || delivery.answer(reply) || accepted
  }
  return accepted
}
