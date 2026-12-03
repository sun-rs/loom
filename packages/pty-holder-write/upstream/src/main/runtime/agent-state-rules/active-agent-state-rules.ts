// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/agent-state-rules/active-agent-state-rules.ts

import { BUNDLED_AGENT_STATE_RULE_FILES } from './agent-state-rules-catalog.ts'
import { BUNDLED_AGENT_STATE_RULES_VERSION } from './agent-state-rules-bundle.ts'
import type { AgentStateRulesFile } from './agent-state-rules-schema.ts'

/** Precedence: override, downloaded, bundled. */
export type AgentStateRulesSource = 'bundled' | 'downloaded' | 'override'

export type ActiveAgentStateRules = {
  files: readonly AgentStateRulesFile[]
  version: number
  source: AgentStateRulesSource
}

export const BUNDLED_AGENT_STATE_RULES: ActiveAgentStateRules = {
  files: BUNDLED_AGENT_STATE_RULE_FILES,
  version: BUNDLED_AGENT_STATE_RULES_VERSION,
  source: 'bundled'
}

let active = BUNDLED_AGENT_STATE_RULES

/** Cache by file-array identity to keep unchanged-rule polling cheap. */
export function compiledFromActiveAgentStateRules<T>(
  compile: (files: readonly AgentStateRulesFile[]) => T
): () => T {
  let compiled: { files: readonly AgentStateRulesFile[]; value: T } | null = null
  return () => {
    if (compiled?.files !== active.files) {
      compiled = { files: active.files, value: compile(active.files) }
    }
    return compiled.value
  }
}
