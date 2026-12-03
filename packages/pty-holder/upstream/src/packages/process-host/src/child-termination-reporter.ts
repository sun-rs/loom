// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/packages/process-host/src/child-termination-reporter.ts

export type ChildTerminationReporter = {
  report: () => void
  reportIf: (confirmed: boolean) => void
}

export function createChildTerminationReporter(
  callback?: () => void,
  secondary?: () => void
): ChildTerminationReporter {
  let reported = false
  const report = (): void => {
    if (reported) {
      return
    }
    reported = true
    callback?.()
    secondary?.()
  }
  return { report, reportIf: (confirmed) => (confirmed ? report() : undefined) }
}
