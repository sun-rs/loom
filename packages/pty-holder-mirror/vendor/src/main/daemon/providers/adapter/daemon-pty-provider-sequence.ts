// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts

import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '/Users/sun/Code/cube-wt/pty-host-1/packages/pty-holder/protocol/daemon-create-or-attach-result.ts'


export function providerSequenceFromCreateOrAttach(
  result: CreateOrAttachResult
): { value: number; generation: 'reset' | 'continued' } | undefined {
  if (result.isNew) {
    return { value: 0, generation: 'reset' }
  }
  return typeof result.snapshot?.outputSequence === 'number'
    ? { value: result.snapshot.outputSequence, generation: 'continued' }
    : undefined
}
