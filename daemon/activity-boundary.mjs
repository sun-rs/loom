import { chmodSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { activityStorage, privateActivityDirectory } from '../lib/activity-paths.mjs';
import { writeState } from './io.mjs';

export const activitySeatbeltRules = () => activityStorage().aliases.flatMap(path => [
  `(deny file-read* (subpath ${JSON.stringify(path)}))`,
  `(deny file-write* (subpath ${JSON.stringify(path)}))`,
]);

// macOS Codex applies Seatbelt to tools itself. A different outer profile
// prevents the inner profile from loading. Linux still needs the bwrap mount.
export const needsActivityWrapper = row => row.role === 'worker' &&
  (process.platform !== 'darwin' || row.cli !== 'codex');

const shell = arg => "'" + arg.replaceAll("'", "'\\''") + "'";

export function wrapWorkerActivity(env, executable) {
  let launch;
  if (process.platform === 'darwin' && lstatSync('/usr/bin/sandbox-exec', { throwIfNoEntry: false })) {
    const policy = ['(version 1)', '(allow default)', ...activitySeatbeltRules()].join('\n');
    launch = ['/usr/bin/sandbox-exec', '-p', policy, executable];
  } else if (process.platform === 'linux' && lstatSync('/usr/bin/bwrap', { throwIfNoEntry: false })) {
    const { canonical } = activityStorage();
    privateActivityDirectory(canonical);
    // Keep the rest of the filesystem visible and cover the canonical tree
    // with an empty read-only mount in the worker's mount namespace.
    launch = ['/usr/bin/bwrap', '--unshare-user', '--disable-userns', '--unshare-pid', '--bind', '/', '/',
      '--proc', '/proc', '--tmpfs', canonical, '--remount-ro', canonical,
      '--cap-drop', 'ALL', '--', executable];
  } else {
    throw Object.assign(new Error('No process isolation available for worker activity storage'), { code: 'activity-isolation-unavailable' });
  }
  const path = join(dirname(env.TMPDIR), 'activity-native');
  writeState(path, `#!/bin/sh\nexec ${launch.map(shell).join(' ')} "$@"\n`);
  chmodSync(path, 0o700);
  return path;
}
