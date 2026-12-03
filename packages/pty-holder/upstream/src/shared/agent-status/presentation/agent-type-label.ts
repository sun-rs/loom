// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-status/presentation/agent-type-label.ts

import type { AgentType } from '@loom/pty-holder-protocol/upstream/src/shared/agent-status/contracts/agent-status-types'

// Share agent names across desktop and mobile.
const WELL_KNOWN_LABELS: Record<string, string> = {
  claude: 'Claude',
  codebuddy: 'CodeBuddy',
  openclaude: 'OpenClaude',
  codex: 'Codex',
  qoder: 'Qoder CLI',
  qodercli: 'Qoder CLI',
  antigravity: 'Antigravity',
  amp: 'Amp',
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
  opencode2: 'OpenCode 2',
  'mimo-code': 'MiMo Code',
  kilo: 'Kilocode',
  cline: 'Cline',
  cursor: 'Cursor',
  aider: 'Aider',
  pi: 'Pi',
  omp: 'OMP',
  'prime-agent': 'Prime Agent',
  droid: 'Droid',
  'command-code': 'Command Code',
  grok: 'Grok',
  hermes: 'Hermes',
  goose: 'Goose',
  devin: 'Devin',
  ante: 'Ante',
  trae: 'Trae',
  kimi: 'Kimi',
  muse: 'Muse',
  zcode: 'ZCode',
  dsh: 'DeepSeek Harness',
  dsb: 'DeepSeek Build',
  reasonix: 'Reasonix',
  jcode: 'Jcode',
  kiro: 'Kiro'
}

export function formatAgentTypeLabel(agentType: AgentType | null | undefined): string {
  if (!agentType || agentType === 'unknown') {
    return 'Agent'
  }
  // Capitalize well-known names nicely; pass through custom names as-is
  return WELL_KNOWN_LABELS[agentType] ?? agentType
}

/** The agent named as its product names itself (Claude Code, not Claude), for setup and settings copy. */
export function formatAgentProductName(agentType: AgentType | null | undefined): string {
  return agentType === 'claude' ? 'Claude Code' : formatAgentTypeLabel(agentType)
}
