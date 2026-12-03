// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/agent-status/lifecycle/agent-lead-status-fold.ts

type AgentStatusState = 'working' | 'done' | 'waiting' | 'blocked';
type AgentChildWorkLiveness = 'working' | 'monitoring' | 'waiting' | 'none';
type AgentWorkingMode = 'monitoring';
type AgentMainAgentStatus = { state: AgentStatusState; outcome?: 'failure' | 'cancellation' | 'success' };

export type AgentLeadStatusFoldInput = {
  /** Lead state wins except human-waiting children outrank working. */
  leadState: AgentStatusState
  childWorkLiveness: AgentChildWorkLiveness
}

export type AgentLeadStatusResolution = {
  stateName: AgentStatusState
  workingMode?: AgentWorkingMode
}

/** Share child-wait/live-work/monitoring policy across lanes. Lead verdicts never retire surviving shells or subagents; only their own end or session death does. */
export function foldAgentLeadStatus(input: AgentLeadStatusFoldInput): AgentLeadStatusResolution {
  // Keep the lead's own waiting/blocked vocabulary before considering child waits.
  if (input.leadState === 'waiting' || input.leadState === 'blocked') {
    return { stateName: input.leadState }
  }
  if (input.childWorkLiveness === 'waiting') {
    return { stateName: 'waiting' }
  }
  if (input.leadState !== 'done') {
    return { stateName: input.leadState }
  }
  if (input.childWorkLiveness === 'working') {
    return { stateName: 'working' }
  }
  if (input.childWorkLiveness === 'monitoring') {
    return { stateName: 'working', workingMode: 'monitoring' }
  }
  return { stateName: 'done' }
}

/** A turn held open by live work still counts as finished when it failed, or when only monitoring holds a turn the user started; agent work holds it until the row reaches done, and a turn the agent started itself stays held by a monitor that will wake it again. */
export function heldTurnCountsAsFinished(
  resolution: AgentLeadStatusResolution,
  outcome: AgentMainAgentStatus['outcome'],
  selfStarted: boolean
): boolean {
  return outcome === 'failure' || (resolution.workingMode === 'monitoring' && !selfStarted)
}

/** Derive child-held status from lead and combined states; storing it could contradict either fact. */
export function isAgentStatusHeldOpenByChildWork(row: {
  state: AgentStatusState
  mainAgent?: Pick<AgentMainAgentStatus, 'state'>
}): boolean {
  return row.mainAgent?.state === 'done' && row.state !== 'done'
}
