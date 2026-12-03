import { probeDaemonProcessIdentity } from './orca/daemon-incarnation-evidence.ts';
import { readMacosProcessStartedAtMs } from './orca/daemon-process-inspection.ts';
import { readDaemonProcessIncarnation } from './orca/daemon-ready-identity.ts';
import type { ParsedDaemonPid } from './orca/daemon-pid-file-parse.ts';
import { posixProcessGroupHasLiveLeader, posixProcessGroupQuiet } from './orca/process-tree-termination.ts';

type ProcessIdentity = Pick<ParsedDaemonPid, 'pid' | 'startedAtMs' | 'linuxStartTicks' | 'bootId'>;
export type ProcessRecord = ProcessIdentity & Partial<Pick<ParsedDaemonPid, 'entryPath' | 'launchNonce'>>;

export async function processRecord(pid: number): Promise<ProcessIdentity | null> {
  if (process.platform === 'linux') {
    const incarnation = await readDaemonProcessIncarnation(pid);
    return incarnation && { pid, startedAtMs: null, ...incarnation };
  }
  const startedAtMs = await readMacosProcessStartedAtMs(pid);
  return startedAtMs === null ? null : { pid, startedAtMs, linuxStartTicks: null, bootId: null };
}

export async function processInstance(record: ProcessRecord, entry = 'supervisor.ts') {
  return (await probeDaemonProcessIdentity({
    identity: record, linuxStartTicks: record.linuxStartTicks ?? undefined, bootId: record.bootId ?? undefined,
  }, {
    entry,
    marker: record.launchNonce ?? '',
  })).state;
}

export async function registeredGroupIsGone(record: ProcessRecord): Promise<boolean> {
  if (await processInstance(record, 'app-server') !== 'gone') return false;
  return await posixProcessGroupQuiet(record.pid) ||
    await posixProcessGroupHasLiveLeader(record.pid) && await processInstance(record, 'app-server') === 'gone';
}
