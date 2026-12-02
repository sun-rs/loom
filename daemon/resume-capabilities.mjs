import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { accountVersion, verifiedAccountVersion } from '../lib/agent-accounts/adapters/accounts/versions.mjs';
import { transcriptFor } from '../cli/sessions.mjs';
import { provesIdleClaudeSession } from '../lib/agent-session/lib/claude-turn-evidence.mjs';
import { claudeSlotEnvironment } from '../lib/accounts/claude.mjs';
import { claudeEnvironment } from '../lib/agent-session/lib/providers.mjs';
import { completedClaudeTurns } from '../relay/sources.mjs';
import { validateCcpClaudeEntry } from './claude-ccp.mjs';
import { nativeClaude } from './executables.mjs';
import { resolveAccountDir } from './global-registry.mjs';
import { resumeAvailability } from '../lib/agent-session/lib/lifecycle.mjs';

const shellQuote = value => JSON.stringify(String(value));
const seniors = new Set(['leader', 'auditor', 'super']);
export const needsClaudeRecoveryReview = row => row.cli === 'claude' && seniors.has(row.role);

export function claudeEntryProfile(cwd, env = process.env, configDir = env.CLAUDE_CONFIG_DIR) {
  try {
    const entry = nativeClaude({ env });
    const settings = { ...env, ...claudeEnvironment(entry), ...claudeSlotEnvironment(configDir) };
    for (const key of Object.keys(settings)) {
      if (settings[key] === null) delete settings[key];
    }
    const output = execFileSync(entry, ['--version'], {
      cwd, env: settings, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const version = accountVersion(output.trim().split(/\s+/, 1)[0]);
    return verifiedAccountVersion('claude', version) && { entry, version, cwd: realpathSync(cwd) };
  } catch { return null; }
}

function claudeRecoveryReady(row, job, env) {
  if (row.backend !== 'tui' || row.endedAt == null || job.claudeRecovery ||
      !job.account && job.accountDir !== resolveAccountDir('claude', env)) return false;
  const configDir = job.claudeConfigDir === undefined ? job.account?.configDir : job.claudeConfigDir;
  const profile = claudeEntryProfile(row.cwd, env, configDir);
  const previous = job.claudeRecoveryProfile;
  if (!profile || !previous || profile.cwd !== row.cwd ||
      profile.entry !== previous.entry || profile.version !== previous.version || profile.cwd !== previous.cwd) return false;
  try { return provesIdleClaudeSession(completedClaudeTurns(transcriptFor(row), row.sessionId), row.endedAt); }
  catch { return false; }
}

export function freshHandoffCommand(project, row, job) {
  if (!row || row.role === 'super') return 'loom up --fresh';
  const cwd = row.cwd ?? project;
  const parts = ['loom', 'spawn', row.role, '--project', shellQuote(project), '--cwd', shellQuote(cwd)];
  if (row.role === 'worker') {
    if (row.task) parts.push('--task', row.task);
    if (row.wave) parts.push('--wave', row.wave);
    const handoff = job?.workerHandoff?.path;
    const prompt = handoff
      ? `Read worker handoff ${handoff} and continue task ${row.task ?? ''}.`
      : `Continue task ${row.task ?? ''} in ${cwd} from the existing worktree state.`;
    parts.push(shellQuote(prompt));
    return parts.join(' ');
  }
  if (row.addr) parts.push('--handover-from', shellQuote(row.addr));
  parts.push("$'## Do now\\n- Reconcile outstanding work against the last verified handover evidence.'");
  return parts.join(' ');
}

function normalizedVersion(version) {
  const parsed = accountVersion(version);
  return parsed ? parsed.replace(/^v/i, '') : null;
}

export function nativeResumeCapability({ cli, backend = 'tui', sessionId, cliVersion, ccpBridge, project, row, job, env } = {}) {
  const effectiveSessionId = sessionId ?? row?.sessionId ?? null;
  const effectiveCli = cli ?? row?.cli;
  const effectiveBackend = backend ?? row?.backend ?? 'tui';
  const effectiveVersion = cliVersion ?? job?.cliVersion ?? null;
  const freshCommand = freshHandoffCommand(project, row, job);
  const resumeCommand = row?.role === 'super'
    ? 'loom up --resume'
    : row?.addr && project
      ? `loom resume ${row.addr} --project ${shellQuote(project)}`
      : undefined;

  if (!effectiveSessionId) {
    return {
      supported: false,
      status: 'missing-session-id',
      reason: '无法原生续接：未记录原生会话 ID',
      freshCommand,
    };
  }

  if (effectiveCli === 'claude') {
    let supported = Boolean(ccpBridge?.ready);
    if (job) {
      try {
        if (job.launchEntry != null) validateCcpClaudeEntry(job.launchEntry, env);
        nativeClaude({ env });
        supported = true;
      } catch {
        supported = false;
      }
    }
    if (supported && row && job && needsClaudeRecoveryReview(row)) {
      supported = claudeRecoveryReady(row, job, env) &&
        (cliVersion === undefined || job.claudeRecoveryProfile?.version === cliVersion);
    }
    return {
      supported,
      status: supported ? 'supported' : 'not-ready',
      viaCcp: true,
      reason: supported ? '经 Claude CCP 入口续接' : 'Claude CCP 续接不可用：检查 CCP 入口与会话记录',
      ...(supported && resumeCommand && { resumeCommand }),
      freshCommand,
    };
  }

  const unavailable = resumeAvailability(effectiveCli, effectiveBackend, normalizedVersion(effectiveVersion), effectiveVersion);
  if (unavailable) return { supported: false, status: 'unsupported', reason: unavailable, freshCommand };

  return {
    supported: true,
    status: 'supported',
    reason: effectiveCli === 'codex'
      ? (effectiveBackend === 'headless' ? 'Codex thread/resume' : 'Codex TUI resume')
      : effectiveCli === 'agy'
        ? (effectiveBackend === 'headless' ? 'agy ACP session/load' : 'agy --conversation')
        : 'OpenCode ACP session/load',
    ...(resumeCommand && { resumeCommand }),
    freshCommand,
  };
}
