import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowNativeQuestions, toolGuardEnabled } from '../cli/policy.mjs';
import { codexHookArgs } from '../adapters/codex/launch.mjs';
import { codexEnvironmentArgs } from '../cli/project.mjs';
import { codexFastArgs } from './executables.mjs';
import { codexNoApproval, codexNoQuestions, workerCodexArgs } from './worker-environment.mjs';
import { codexMemoryArgs } from '../lib/agent-memory/memory/launch-config.mjs';
import { eventPath } from './io.mjs';

export function codexHomeEnvironment(row, job) {
  const codexHome = job?.codexHome ?? row?.codexHome;
  return codexHome && !job?.account?.configDir ? { CODEX_HOME: codexHome } : {};
}

export function codexConfiguration(project, row, managed, isolated, { freshHeadlessWorker = false } = {}) {
  const host = Boolean(row.hostGrant);
  const codexHome = row.codexHome;
  const toolsEnv = host ? isolated : row.role === 'worker' ? { ...isolated, CODEX_HOME: join(isolated.HOME, '.codex') } : {};
  const effectiveCodexHome = codexHome ?? process.env.CODEX_HOME;
  if (effectiveCodexHome && /(?:provider-homes|(?:^|\/)memories|(?:^|\/)\.env)/.test(effectiveCodexHome)) {
    throw new Error('Unsupported CODEX_HOME for loom');
  }
  const questions = freshHeadlessWorker ? codexNoQuestions : ['-c',
    `features.default_mode_request_user_input=${allowNativeQuestions(project, row.role)}`];
  return [...codexMemoryArgs(), ...questions, ...codexFastArgs(row.fast),
    ...(!host && freshHeadlessWorker ? codexNoApproval : []),
    ...(host ? ['-c', 'sandbox_mode="danger-full-access"', ...codexNoApproval, '-c',
      `sqlite_home=${JSON.stringify(isolated.CODEX_SQLITE_HOME)}`, '-c', `log_dir=${JSON.stringify(isolated.TMPDIR)}`,
      '-c', 'mcp_servers={}', '-c', 'web_search="disabled"', '-c', 'features.plugins=false', '-c', 'features.apps=false',
      '-c', 'features.hooks=true'] :
      row.role === 'worker' ? workerCodexArgs(project, row, isolated) : ['-c', 'sandbox_mode="workspace-write"']),
    ...(host || toolGuardEnabled(project, row.role) ? codexHookArgs([
      process.execPath, fileURLToPath(new URL('../adapters/codex/hook-capture.mjs', import.meta.url)),
      ...(host ? [eventPath(project, row.addr).replace(/\.jsonl$/, '.host-tools.jsonl')] : []),
    ], { PreToolUse: 'pre_tool_use' }) : []),
    '-c', 'check_for_update_on_startup=false', ...codexEnvironmentArgs({ ...managed, ...toolsEnv }),
    '-c', `projects.${JSON.stringify(row.cwd)}.trust_level="trusted"`];
}
