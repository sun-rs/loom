import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { accountVersion, verifiedAccountVersion } from '../adapters/accounts/versions.mjs';
import { completedClaudeTurns, provesClaudeTurnEnd } from '../relay/sources.mjs';
import { transcriptFor } from '../cli/sessions.mjs';
import { nativeClaude } from './executables.mjs';
import { resolveAccountDir } from './global-registry.mjs';

const maxContext = 400_000;
const senior = new Set(['leader', 'auditor', 'super']);
export const requiresClaudeRecoveryProof = row => row.cli === 'claude' && senior.has(row.role);

export function claudeRecoveryProfile(cwd, env = process.env) {
  try {
    const entry = nativeClaude({ env });
    const output = execFileSync(entry, ['--version'], {
      cwd, env, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const version = accountVersion(output.trim().split(/\s+/, 1)[0]);
    return verifiedAccountVersion('claude', version) && { entry, version, cwd: realpathSync(cwd) };
  } catch { return null; }
}

export function claudeRecoveryProof(row, job, env = process.env) {
  if (row.backend !== 'tui' || row.endedAt == null || !row.sessionId || !job?.claudeRecoveryProfile ||
      job.claudeRecovery || job.accountDir !== resolveAccountDir('claude', env)) return false;
  try {
    const profile = claudeRecoveryProfile(row.cwd, env);
    const original = job.claudeRecoveryProfile;
    if (!profile || profile.entry !== original.entry || profile.version !== original.version ||
        profile.cwd !== original.cwd || profile.cwd !== row.cwd) return false;
    // 续接模块使用，阶段④随续接模块重做
    const turns = completedClaudeTurns(transcriptFor(row), row.sessionId);
    const turn = turns.at(-1);
    const finishedBackgrounds = new Set(turns.filter(provesClaudeTurnEnd).flatMap(item => item.backgroundPrompts ?? []));
    if (turns.some(item => item.status === 'paused' && !item.prompts.some(prompt => finishedBackgrounds.has(prompt)))) return false;
    const context = turn?.calls?.at(-1)?.inputTokens;
    return Boolean(turn && provesClaudeTurnEnd(turn) && turn.reply &&
      Number.isFinite(context) && context > 0 && context < maxContext && Date.parse(turn.endedAt) <= row.endedAt);
  } catch { return false; }
}
