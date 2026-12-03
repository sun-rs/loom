// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts

import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '@loom/pty-holder-protocol/protocol/daemon-create-or-attach-result'
import type { PtySpawnResult } from '../../upstream/src/main/providers/pty/spawn-result'

export function providerSequenceFromCreateOrAttach(
  result: CreateOrAttachResult
): PtySpawnResult['providerSequence'] {
  if (result.isNew) {
    return { value: 0, generation: 'reset' }
  }
  return typeof result.snapshot?.outputSequence === 'number'
    ? { value: result.snapshot.outputSequence, generation: 'continued' }
    : undefined
}
