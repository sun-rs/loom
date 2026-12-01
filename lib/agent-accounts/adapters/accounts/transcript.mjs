import { accountTime, parseClaudeTranscriptLine, parseCodexRolloutLine } from './passive.mjs';

export function parseTranscript(provider, payload, binding) {
  if (!['codex', 'claude'].includes(provider) || !binding.sessionId || !Number.isFinite(binding.startedAt)) {
    throw new TypeError('Transcript requires a provider, sessionId, and startedAt');
  }
  const lines = Array.isArray(payload) ? payload : String(payload ?? '').split('\n');
  const rows = lines.map(line => {
    if (typeof line !== 'string') return line;
    try { return JSON.parse(line); } catch { return null; }
  });
  const observations = [];
  let codexMeta;
  let claudeVersion;
  let sequence = Number.isSafeInteger(binding.sequence) ? binding.sequence : 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    sequence++;
    if (provider === 'codex' && row.type === 'session_meta') {
      codexMeta = row.payload?.id === binding.sessionId && (!row.payload.cwd || row.payload.cwd === binding.cwd) ?
        { cliVersion: row.payload.cli_version } : null;
      continue;
    }
    const observedAt = accountTime(row.timestamp ?? row.created_at);
    const session = row.sessionId ?? row.session_id;
    if (!observedAt || Date.parse(observedAt) < binding.startedAt || session && session !== binding.sessionId) continue;
    const ctx = { ...binding, sequence, isReplay: true };
    if (provider === 'codex' && codexMeta) {
      observations.push(...parseCodexRolloutLine(row, { ...ctx, cliVersion: binding.cliVersion ?? codexMeta.cliVersion }));
    } else if (provider === 'claude' && session === binding.sessionId &&
        !row.isSidechain && !row.agent_id && !row.agentId && !row.parent_tool_use_id && !row.parentToolUseId) {
      if (typeof row.version === 'string') claudeVersion = row.version;
      observations.push(...parseClaudeTranscriptLine(row, { ...ctx, cliVersion: binding.cliVersion ?? claudeVersion }));
    }
  }
  return observations.map(row => ({ ...row, replayed: true }));
}
