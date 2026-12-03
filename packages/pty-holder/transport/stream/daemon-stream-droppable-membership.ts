// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/transport/stream/daemon-stream-droppable-membership.ts

import {
  backgroundSessionDropCapChars,
  backgroundSessionKeepTailChars,
  dropOldestQueuedForSession
} from './daemon-stream-keep-tail-drop'
import type { PendingStreamDataBatch } from './daemon-stream-data-batch'

export function evaluateDroppableEnqueue(
  batch: PendingStreamDataBatch,
  sessionId: string,
  queuedBefore: number,
  queuedAfter: number,
  isSessionDroppable: (sessionId: string) => boolean,
  salvageDroppedData: (dropped: string) => string
): void {
  let sessionDroppable: boolean
  if (queuedBefore <= 0) {
    sessionDroppable = isSessionDroppable(sessionId)
    if (queuedAfter > 0 && sessionDroppable) {
      batch.droppableQueuedSessionIds.add(sessionId)
    } else {
      batch.droppableQueuedSessionIds.delete(sessionId)
    }
  } else {
    sessionDroppable = batch.droppableQueuedSessionIds.has(sessionId)
  }
  if (!sessionDroppable) {
    return
  }

  const droppableQueued = batch.droppableQueuedSessionIds.size
  const dropCap = backgroundSessionDropCapChars(droppableQueued)
  const keepTail = backgroundSessionKeepTailChars(droppableQueued)
  if (queuedAfter > dropCap) {
    dropOldestQueuedForSession(batch, sessionId, keepTail, salvageDroppedData)
  }
  if (droppableQueued > (batch.lastEvaluatedDroppableSessionCount ?? 0)) {
    // Shared budget tightened, so producers that stopped enqueueing must also be re-trimmed.
    for (const [queuedSessionId, queued] of Array.from(batch.queuedCharsBySession)) {
      if (
        queued > dropCap &&
        queuedSessionId !== sessionId &&
        batch.droppableQueuedSessionIds.has(queuedSessionId)
      ) {
        dropOldestQueuedForSession(batch, queuedSessionId, keepTail, salvageDroppedData)
      }
    }
  }
  batch.lastEvaluatedDroppableSessionCount = droppableQueued
}

export function refreshDroppableSessionMembership(
  batches: Iterable<PendingStreamDataBatch>,
  sessionId: string,
  droppable: boolean
): void {
  for (const batch of batches) {
    if ((batch.queuedCharsBySession.get(sessionId) ?? 0) > 0 && droppable) {
      batch.droppableQueuedSessionIds.add(sessionId)
    } else {
      batch.droppableQueuedSessionIds.delete(sessionId)
    }
  }
}
