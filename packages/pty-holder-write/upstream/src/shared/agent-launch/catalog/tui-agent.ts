// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-launch/catalog/tui-agent.ts

export type TuiAgent =
  | 'claude'
  | 'claude-agent-teams' // Claude Code Agent Teams via Orca native panes
  | 'codebuddy'
  | 'openclaude'
  | 'codex'
  | 'autohand'
  | 'opencode'
  | 'opencode2' // OpenCode 2 beta
  | 'mimo-code'
  | 'pi' // Pi (pi.dev)
  | 'omp' // OMP (omp.sh)
  | 'qoder'
  | 'qoder-cn' // Qoder CLI China
  | 'antigravity'
  | 'aider'
  | 'goose'
  | 'amp'
  | 'kilo' // Kilocode
  | 'kiro'
  | 'crush' // Charm/Crush
  | 'aug' // Augment/Auggie
  | 'cline' // Cline
  | 'codebuff'
  | 'freebuff'
  | 'command-code'
  | 'continue'
  | 'cursor'
  | 'droid' // Factory Droid
  | 'kimi'
  | 'mistral-vibe'
  | 'qwen-code'
  | 'rovo' // Rovo Dev
  | 'hermes' // Hermes Agent
  | 'openclaw'
  | 'copilot'
  | 'grok'
  | 'devin'
  | 'ante' // Ante (Antigma Labs)
  | 'trae'
  | 'muse' // Muse (Meta `muse` CLI)
  | 'zcode' // ZCode (Z.ai `zcode` CLI)
  | 'prime-agent' // Prime Agent (Prime Intellect)
  | 'dsh' // DeepSeek Harness (`dsh`, launched through its `dsh-tui` terminal profile)
  | 'reasonix' // Reasonix (DeepSeek-native, `reasonix` CLI)
  | 'jcode'
