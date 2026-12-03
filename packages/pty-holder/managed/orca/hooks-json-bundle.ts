// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/main/antigravity/hooks-json-bundle.ts

import type { AntigravityEvent } from './agy-hook-events'
import { buildManagedCommandHook } from './hook-config-schema'

export function buildEventDefinition(
  event: Pick<AntigravityEvent, 'schema'>,
  command: string,
  timeout: number
) {
  return event.schema === 'tool'
    ? { matcher: '*', hooks: [buildManagedCommandHook(command, timeout)] }
    : { type: 'command', command, timeout }
}
