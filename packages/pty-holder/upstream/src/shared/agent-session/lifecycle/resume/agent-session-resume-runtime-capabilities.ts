// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/lifecycle/resume/agent-session-resume-runtime-capabilities.ts

// Probe before Kimi host-authority resume: older ensureAgentSession enums reject it with invalid_argument, which launch fallback cannot retry.
export const AGENT_SESSION_CURSOR_RESUME_RUNTIME_CAPABILITY =
  'agent-session.cursor-resume.v1' as const
export const AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY = 'agent-session.kimi-resume.v1' as const
export const AGENT_SESSION_OPENCODE2_RESUME_RUNTIME_CAPABILITY =
  'agent-session.opencode2-resume.v1' as const
export const AGENT_SESSION_MUSE_RESUME_RUNTIME_CAPABILITY = 'agent-session.muse-resume.v1' as const
export const AGENT_SESSION_DSH_RESUME_RUNTIME_CAPABILITY = 'agent-session.dsh-resume.v1' as const
export const AGENT_SESSION_KIRO_RESUME_RUNTIME_CAPABILITY = 'agent-session.kiro-resume.v1' as const
export const AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY =
  'agent-session.hermes-resume.v1' as const
export const AGENT_SESSION_CODEBUDDY_RESUME_RUNTIME_CAPABILITY =
  'agent-session.codebuddy-resume.v1' as const
export const AGENT_SESSION_QODER_CN_RESUME_RUNTIME_CAPABILITY =
  'agent-session.qoder-cn-resume.v1' as const
export const AGENT_SESSION_QWEN_CODE_RESUME_RUNTIME_CAPABILITY =
  'agent-session.qwen-code-resume.v1' as const
export const AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY =
  'agent-session.qoder-resume.v1' as const
export const AGENT_SESSION_ZCODE_RESUME_RUNTIME_CAPABILITY =
  'agent-session.zcode-resume.v1' as const

export const AGENT_SESSION_RESUME_RUNTIME_CAPABILITIES = [
  AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_CURSOR_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_OPENCODE2_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_MUSE_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_DSH_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_KIRO_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_QODER_CN_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_QWEN_CODE_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_CODEBUDDY_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_ZCODE_RESUME_RUNTIME_CAPABILITY
] as const
