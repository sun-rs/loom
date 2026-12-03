// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/terminal/wait/blocked-tail-screen-clear.ts

/** Whether the headless emulator still has queued PTY chunks to apply. */
export function isHeadlessScreenLagging(
  headless: { outputSequence: number } | undefined,
  outputSequence: number
): boolean {
  return headless !== undefined && headless.outputSequence !== outputSequence
}
