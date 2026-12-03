// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/runtime/agent-state-rules/agent-state-rules-catalog.ts

import { AgentStateRulesFileSchema, type AgentStateRulesFile } from './agent-state-rules-schema.ts'
import antigravity from './antigravity.json' with { type: 'json' }
import claude from './claude.json' with { type: 'json' }
import cline from './cline.json' with { type: 'json' }
import codex from './codex.json' with { type: 'json' }
import copilot from './copilot.json' with { type: 'json' }
import cursor from './cursor.json' with { type: 'json' }
import dsh from './dsh.json' with { type: 'json' }
import hermes from './hermes.json' with { type: 'json' }
import omp from './omp.json' with { type: 'json' }
import opencode from './opencode.json' with { type: 'json' }
import opencode2 from './opencode2.json' with { type: 'json' }
import pi from './pi.json' with { type: 'json' }
import primeAgent from './prime-agent.json' with { type: 'json' }
import unknownPane from './unknown-pane.json' with { type: 'json' }

export function parseAgentStateRuleFiles(files: readonly unknown[]): AgentStateRulesFile[] {
  const parsed = files.map((file, index) => {
    const result = AgentStateRulesFileSchema.safeParse(file)
    if (!result.success) {
      throw new Error(`agent state rules file ${index}: ${result.error.message}`)
    }
    return result.data
  })
  const seen = new Set<AgentStateRulesFile['id']>()
  for (const file of parsed) {
    if (seen.has(file.id)) {
      throw new Error(`agent state rules: two files for ${file.id}`)
    }
    seen.add(file.id)
  }
  return parsed
}

/** The checked-in rule files exactly as bundled. */
export const RAW_BUNDLED_AGENT_STATE_RULE_FILES: readonly unknown[] = [
  antigravity,
  claude,
  cline,
  codex,
  copilot,
  cursor,
  dsh,
  hermes,
  omp,
  opencode,
  opencode2,
  pi,
  primeAgent,
  unknownPane
]

// Inline imports keep packaged/headless builds independent of resource paths.
// Not parsed at load: zod-validating them cost ~25 ms of orcad startup on every launch.
export const BUNDLED_AGENT_STATE_RULE_FILES: readonly AgentStateRulesFile[] =
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: trusted bundled JSON is authored to this schema; untrusted overrides are parsed.
  RAW_BUNDLED_AGENT_STATE_RULE_FILES as readonly AgentStateRulesFile[]
