import { join } from 'node:path';
import { planRecovery, readRoster, writeRosterObservations } from '../lib/agent-lifecycle/index.mjs';
import { globalDir } from './global-registry.mjs';

export const superRosterPath = env => join(globalDir(env), 'lifecycle-roster.json');

export async function observeSuper(record, { env, at, live }) {
  if (!record?.cli || !record.cwd || live && !record.hcAddress) return;
  const path = superRosterPath(env);
  const prior = readRoster(path, { detail: true, limit: 1 }).items[0];
  const timestamp = record.lastOnlineAt ?? at;
  const hcAddress = record.hcAddress ?? prior?.session.hcAddress ?? 'super';
  const launchId = !live && prior ? prior.session.launchId : 'super:' + hcAddress + ':' + timestamp;
  return writeRosterObservations(path, [{
    project: 'global', role: 'super', id: 'super', effort: record.effort, worktree: record.cwd,
    startedAt: prior?.startedAt ?? timestamp, lastActivityAt: timestamp,
    status: live ? 'live' : record.cleanExit ? 'closed' : 'offline',
    liveSince: live ? timestamp : null, endedAt: live ? undefined : at,
    offlineReason: live ? null : record.cleanExit ? 'closed' : 'terminal-offline',
    resumable: !record.cleanExit && Boolean(record.sessionId),
    session: { cli: record.cli, cwd: record.cwd, model: record.model ?? 'default',
      launchId, channel: 'tui', hcAddress, space: 'loom', sessionId: record.sessionId },
  }], at);
}

export function superRecovery(env) {
  return planRecovery(readRoster(superRosterPath(env), { detail: true, limit: 1 }).items)[0].steps[0];
}
