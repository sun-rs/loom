import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const roleKeys = [
  'LOOM_PROJECT', 'LOOM_ROLE', 'LOOM_ADDR', 'LOOM_CAPABILITY', 'LOOM_EXTERNAL_SUPER', 'HC_TERMINAL_ID',
  'OAR_SESSION_ID', 'LOOM_BIN', 'LOOM_NODE', 'LOOM_NODE_ROOT', 'LOOM_RELEASE_ID', 'LOOM_SKILL_ROOT', 'LOOM_HOOK_RELEASE', 'LOOM_WORKER_TMP',
  'LOOM_SENIOR_OVERRIDE', 'LOOM_SENIOR_TOOL_LOG', 'LOOM_SENIOR_TOOL_PROJECT', 'LOOM_HOST_ADDR', 'LOOM_HOST_PROJECT',
  'LOOM_HOST_GUARD', 'LOOM_HOST_EXPIRES', 'LOOM_HOST_CARD_GRANT', 'LOOM_HOST_UNCONFINED', 'LOOM_WORKER_HC_BIN', 'LOOM_WORKER_HC_SPACE',
];

export function roleEnvironmentKeys(env = process.env) {
  return [...new Set([...roleKeys, ...Object.keys(env).filter(key => /^LOOM_(?:HOST|WORKER_HC|ROLE|SENIOR)_/.test(key))])];
}

if (import.meta.main) {
  // A new pane inherits Herdr's environment, which can differ from the launcher's environment.
  for (const key of roleEnvironmentKeys()) delete process.env[key];
  let argv = process.argv.slice(2);
  if (argv[0] === '--verify-agy') {
    const [, directory, since, fingerprint, ...native] = argv;
    const verifier = fileURLToPath(new URL('./launch-verification.mjs', import.meta.url));
    // execve preserves this PID. The verifier can report only into the new pane.
    const child = spawn(process.execPath, [verifier, directory, String(process.pid), since, fingerprint],
      { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', () => {});
    child.unref();
    argv = native;
  }
  process.execve(argv[0], argv, process.env);
}
