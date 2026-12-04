// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/process-scopes/daemon-rttime-limit.ts

import { readZeroRtTimeLimit } from '../upstream/src/main/startup/linux-runtime/linux-rttime-limit'

// Why: PTYs inherit the daemon's RLIMIT_RTTIME, so a zero limit can kill terminal jobs.
export function warnWhenRealtimeTimeoutIsZero(
  log: (event: string, details?: Record<string, unknown>) => void,
  platform: NodeJS.Platform = process.platform,
  limitsPath = '/proc/self/limits'
): void {
  const limit = readZeroRtTimeLimit(platform, limitsPath)
  if (!limit) {
    return
  }
  log('rttime-limit-zero', {
    ...limit,
    hint:
      'Terminals inherit a zero RLIMIT_RTTIME, so the kernel may kill their jobs (exit 137 or 152). ' +
      'Installing and enabling RealtimeKit (rtkit), then rebooting, often restores a nonzero limit; ' +
      'if this keeps appearing, check the launcher, desktop session, or systemd unit (LimitRTTIME) that starts the terminal holder.'
  })
}
