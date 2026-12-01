import { join } from 'node:path';
import { readAgentState } from '../lib/agent-state/index.mjs';
import { runtimeDirectory } from '../cli/project.mjs';

export const agentStateDirectory = project => join(runtimeDirectory(project), 'agent-state');

export function offlineAgentRows(project) {
  return new Map(readAgentState(agentStateDirectory(project)).map(row => [row.address, row]));
}

export function boundAgentRow(row, lookup, job) {
  const address = row.backend === 'headless' ? `oar:${row.addr}` : row.pane;
  const observed = address && lookup(address);
  if (!observed || observed.cli && observed.cli !== row.cli ||
      row.backend === 'headless' && row.sessionId && observed.sessionId !== row.sessionId ||
      row.backend === 'tui' && (observed.loomAddr !== row.addr || !job?.paneBinding ||
        observed.created !== job.paneBinding.createdAt || observed.pid !== job.paneBinding.pid)) return;
  return observed;
}

export function agentStatus(row, lookup, { job, offline = false, hcOnline = true } = {}) {
  const bound = boundAgentRow(row, lookup, job);
  const observed = bound?.closed ? undefined : bound;
  const limitation = ({
    opencode: row.backend === 'tui' && 'idle cannot distinguish success from failure',
    agy: 'done reports late. While an agy timer is pending, hc stays working with no turn increment or boundary. ' +
      'No hc field, including data.records, distinguishes this state. Inputs received during the wait can merge into the same turn.',
    kimi: 'official subscription route unavailable',
    dsh: 'state reporting unsupported',
  })[row.cli];
  const retained = job?.retention;
  const released = job?.closed || retained?.releasedAt != null && !retained.resuming;
  const state = row.endedAt != null ? 'exited' : released ? 'released' :
    row.cli === 'dsh' ? 'unreported' : observed?.state ?? 'unreported';
  const reason = observed?.kind ?? undefined;
  const stateSince = observed?.since ?? undefined;
  const evidence = job?.agyAuth?.evidence;
  const agyAuth = evidence === 'verified' || evidence === 'mismatch' ? evidence : 'unverified';
  return { state, ...(stateSince != null && { stateSince }), ...(reason && { reason }),
    ...(row.cli === 'agy' && { agyAuth }), ...(limitation && { limitation }),
    ...((offline || row.backend === 'tui' && !hcOnline) && { offline: true }) };
}
