import { isAbsolute, join, relative, resolve } from 'node:path';
import { CommandError } from '../cli/sessions.mjs';
import { CLAUDE, nativeClaudeVersionsPattern } from '../lib/agent-session/lib/providers.mjs';
export { nativeClaudeVersionsPattern } from '../lib/agent-session/lib/providers.mjs';

const validEntryPath = path => typeof path === 'string' && isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path);
function fixtureHome(home) {
  const root = process.env.LOOM_TEST_FIXTURE_ROOT;
  return root && validEntryPath(home) && !/^(?:\.\.(?:\/|$)|\/)/.test(relative(root, home));
}

export function defaultCcpClaudeEntry(env = process.env) {
  const expected = fixtureHome(env.HOME) ? join(env.HOME, '.local', 'bin', 'claude') : CLAUDE;
  const configured = env.LOOM_CLAUDE_CCP_BIN;
  if (configured && (!validEntryPath(configured) || resolve(configured) !== expected)) {
    throw new CommandError('ccp-required', `LOOM_CLAUDE_CCP_BIN must point to the CCP entry (${expected})`);
  }
  return expected;
}

export function isCcpClaudeEntry(entry, env = process.env) {
  if (typeof entry !== 'string' || !isAbsolute(entry) || /[\x00-\x1f\x7f]/.test(entry)) return false;
  if (nativeClaudeVersionsPattern.test(entry)) return false;
  let expected;
  try { expected = defaultCcpClaudeEntry(env); }
  catch { return false; }
  return resolve(entry) === expected;
}

export function validateCcpClaudeEntry(entry, env = process.env) {
  const expected = defaultCcpClaudeEntry(env);
  const candidate = entry ?? expected;
  if (!isCcpClaudeEntry(candidate, env)) {
    throw new CommandError('ccp-required',
      `Claude must launch through the CCP entry (${expected}); refusing ${candidate ?? '(unset)'}`);
  }
  return resolve(candidate);
}

export function claudeCcpNotReady(operation = 'Claude operation') {
  return new CommandError('not-ready',
    `${operation} via CCP requires an available CCP launcher`);
}

export function createClaudeCcpBridge(impl = {}) {
  const ready = Boolean(impl.ready);
  return {
    ready,
    async launchSuper(request = {}) {
      const entry = validateCcpClaudeEntry(request.entry, request.env);
      if (typeof impl.launchSuper === 'function') return impl.launchSuper({ ...request, entry });
      throw claudeCcpNotReady('Claude Super launch');
    },
    async resumeSuper(request = {}) {
      const entry = validateCcpClaudeEntry(request.entry, request.env);
      if (typeof impl.resumeSuper === 'function') return impl.resumeSuper({ ...request, entry });
      throw claudeCcpNotReady('Claude Super resume');
    },
    async resumeSession(request = {}) {
      const entry = validateCcpClaudeEntry(request.entry, request.env);
      if (typeof impl.resumeSession === 'function') return impl.resumeSession({ ...request, entry });
      throw claudeCcpNotReady('Claude session resume');
    },
  };
}
