import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { claudeApiEnvKeys } from '../adapters/claude/launch.mjs';
import { locate } from '../adapters/claude/locate.mjs';
import { readProjectAccountsConfig } from '../cli/policy.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { claudeSlotEnvironment, requireClaudeSlotDirectory } from '../lib/accounts/claude.mjs';
import { claudeProfiles, hasClaudeAccountSelection } from '../lib/accounts/profiles.mjs';
import { claudeStatusIdentity, expectsClaudeIdentity, matchesClaudeIdentity } from '../lib/agent-accounts/lib/accounts/claude-identity.mjs';
import { nativeClaude } from './executables.mjs';

const exec = promisify(execFile);
const mismatch = detail => new CommandError('resume-mismatch', detail);

export async function proveClaudeSlot(profile, cwd, env = process.env) {
  const directory = requireClaudeSlotDirectory(profile.configDir);
  if (!expectsClaudeIdentity(profile)) throw new CommandError('account-mismatch', 'Claude slot requires expectedIdentity or expectedEmail');
  const entry = nativeClaude({ env });
  const childEnv = { ...env, ...claudeSlotEnvironment(profile.configDir), DISABLE_AUTOUPDATER: '1' };
  for (const key of [...claudeApiEnvKeys, 'CLAUDECODE', 'CLAUDE_CODE_PROJECT_DIR_NAME']) delete childEnv[key];
  let status;
  try {
    const result = await exec(entry, ['auth', 'status', '--json'], { cwd, env: childEnv, timeout: 5000, maxBuffer: 8192 });
    status = JSON.parse(result.stdout);
  } catch { /* Native output can contain sensitive information. Report only the verification result. */ }
  if (directory !== requireClaudeSlotDirectory(profile.configDir) || !matchesClaudeIdentity(profile, status)) throw new CommandError('account-mismatch', 'Claude CCP could not verify the registered slot identity');
  const evidence = [directory, profile.expectedIdentity ?? null, profile.expectedEmail?.toLowerCase() ?? null, claudeStatusIdentity(status)];
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}

export async function checkClaudeBinding(accounts, job, cwd, requestedDir, env) {
  const ref = job.account?.accountRef ?? job.accountRef;
  const recorded = job.accountDir;
  if (requestedDir != null && resolve(requestedDir) !== recorded) {
    throw mismatch('Requested directory differs from the recorded Claude slot');
  }
  if (!ref && !hasClaudeAccountSelection(accounts)) return false;
  const account = claudeProfiles(accounts).find(item => item.accountRef === ref);
  if (!account || account.configDir !== recorded || !job.claudeIdentity) {
    throw mismatch('The recorded Claude slot is missing, unverified or has been rebound');
  }
  let identity;
  try { identity = await proveClaudeSlot(account, cwd, env); }
  catch (error) {
    if (!['account-mismatch', 'invalid-account-directory'].includes(error.code)) throw error;
    throw mismatch(error.message);
  }
  if (identity !== job.claudeIdentity) throw mismatch('The recorded Claude slot identity has changed');
  return true;
}

export async function locateClaudeSlotTranscript(row, configDir) {
  try {
    requireClaudeSlotDirectory(configDir);
    const path = await locate({ sessionId: row.sessionId, cwd: row.cwd, configDir, projectDirName: null });
    const info = path && lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile() && info.nlink === 1 && realpathSync(path) === path) return path;
  } catch (error) {
    if (!['invalid-account-directory', 'ENOENT', 'ENOTDIR', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }
  return null;
}

export async function checkClaudeResume(project, row, job, requestedDir) {
  const registered = await checkClaudeBinding(readProjectAccountsConfig(project), job, row.cwd, requestedDir);
  if (!registered) return false;
  const path = await locateClaudeSlotTranscript(row, job.accountDir);
  if (!path || path !== row.transcriptPath) throw mismatch('The recorded Claude transcript is unavailable in its original slot');
  return true;
}
