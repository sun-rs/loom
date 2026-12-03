import type {
  DaemonAuditGoneReason,
  DaemonEvidenceSource,
  DaemonProcessGoneReason,
  DaemonProcessPresentReason,
  DaemonProcessUnknownReason
} from './daemon-audit-eligibility.ts'

// Oracle contract validated 2026-07-29; omitted proofs remain unknown.
export const DAEMON_GONE_PROOFS = {
  linux: ['pid_missing', 'linux_boot_changed', 'linux_start_ticks_mismatch', 'linux_zombie'],
  darwin: ['pid_missing']
} as const satisfies Readonly<
  Record<'linux' | 'darwin', readonly DaemonAuditGoneReason[]>
>

export type DaemonEvidenceSources = readonly [DaemonEvidenceSource, ...DaemonEvidenceSource[]]

export type ExactDaemonIncarnation = {
  identity: { pid: number; startedAtMs: number | null }
  linuxStartTicks?: string
  bootId?: string
}

export type DaemonProcessEvidence =
  | {
      state: 'present'
      reason: DaemonProcessPresentReason
      evidenceSources: DaemonEvidenceSources
    }
  | {
      state: 'gone'
      reason: DaemonProcessGoneReason
      evidenceSources: DaemonEvidenceSources
      exactIncarnation: ExactDaemonIncarnation
    }
  | {
      state: 'unknown'
      reason: DaemonProcessUnknownReason
      evidenceSources: DaemonEvidenceSources
    }

export type ProcessSignalEvidence = 'occupied' | 'permission_denied' | 'missing' | 'unavailable'

export type ProcessLivenessVerdict =
  | { status: 'live' }
  | { status: 'unverifiable'; reason: string }
  | { status: 'exited' }

export type LinuxStatEvidence =
  | { status: 'present'; value: string }
  | { status: 'missing' }
  | { status: 'unavailable' }

export type DaemonProcessProbeDependencies = {
  platform?: NodeJS.Platform
  signalProcess?: (pid: number) => ProcessSignalEvidence
  readLinuxStat?: (pid: number) => Promise<LinuxStatEvidence>
  readBootIdentity?: () => Promise<string | undefined>
  readCommandLine?: (pid: number, platform: NodeJS.Platform) => Promise<string | undefined>
  readProcessStartedAtMs?: (pid: number) => Promise<number | null>
}
