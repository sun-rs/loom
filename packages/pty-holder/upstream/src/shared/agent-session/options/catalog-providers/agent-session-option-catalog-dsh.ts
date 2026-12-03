// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh.ts

import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// DSH ACP advertises model-specific reasoning_effort options; '' maps to 'default' in DSH_ACP_DIALECT.
export const DSH_EFFORT_LEVELS: readonly string[] = [
  'default',
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

// Why: DSH supports session-only model/effort overrides natively over ACP chat, not via CLI flags.
export const DSH_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {},
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: DSH_EFFORT_LEVELS.map((level) => ({ value: level, label: level })),
        defaultValue: ''
      },
      apply: {}
    }
  ]
}
