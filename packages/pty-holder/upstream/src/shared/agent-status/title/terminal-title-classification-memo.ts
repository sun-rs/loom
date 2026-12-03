// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-status/title/terminal-title-classification-memo.ts

/** Pure title classifiers can reuse verdicts across unrelated store writes; changed titles become new keys, so no invalidation signal is needed. */
import { memoizeStringResult } from '../../collections/string-result-cache'

/** Bound growth across session length while keeping the live pane/title working set cached. */
const MAX_MEMOIZED_TITLES = 1024

export function memoizeTitleClassification<T>(
  classify: (title: string) => T
): (title: string) => T {
  return memoizeStringResult(classify, MAX_MEMOIZED_TITLES)
}
