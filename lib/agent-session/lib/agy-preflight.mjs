import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { command, fail, readPrefix } from './system.mjs';

export async function probeAgyFileStorage({ binary, stateDir, run = command }) {
  const scratch = await mkdtemp(join(stateDir, 'agy-probe-'));
  try {
    const executable = await realpath(binary).catch(() => { throw fail('agy-executable-unavailable'); });
    const root = await realpath(scratch);
    const policy = [
      '(version 1)', '(deny default)', '(allow process-fork)',
      `(allow process-exec (literal ${JSON.stringify(executable)}))`,
      '(allow sysctl-read)', '(allow file-read-metadata)',
      `(allow file-map-executable (subpath "/System") (subpath "/usr/lib") (literal ${JSON.stringify(executable)}))`,
      // dyld opens the root directory while locating the shared cache.
      '(allow file-read-data (literal "/") (subpath "/System") (subpath "/usr/lib") (literal "/private/etc/hosts") (literal "/dev/null") (literal "/dev/urandom"))',
      `(allow file-read-data (literal ${JSON.stringify(executable)}) (subpath ${JSON.stringify(root)}))`,
      `(allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))`,
      '(deny network*)',
      // The CLI starts a loopback listener before it selects token storage.
      '(allow network-bind (local ip "localhost:*"))',
      '(allow network-inbound (local ip "localhost:*"))',
    ].join('\n');
    const execute = (args, env) => run('/usr/bin/sandbox-exec', ['-p', policy, executable, ...args], {
      cwd: root, env, timeout: 10000,
    });
    const app = join(root, 'antigravity-cli');
    await mkdir(app, { mode: 0o700 });
    const env = {
      PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root,
      GEMINI_HOME: root, ANTIGRAVITY_APP_DATA_DIR: app, AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    };
    const version = await execute(['--version'], env);
    if (version.code !== 0 || !/(?:^|\s)v?1\.5\.20(?:\s|$)/.test(version.stdout + '\n' + version.stderr)) {
      throw fail('agy-probe-version-unconfirmed');
    }
    const log = join(root, 'probe.log');
    const isolated = await execute(['--log-file', log, 'models'], env);
    const diagnostics = [isolated.stdout, isolated.stderr, await readPrefix(log, 128 * 1024)].join('\n');
    const evidence = diagnostics.split('\n').some(line => /file(?:[- ]based| token)? (?:token )?storage/i.test(line) &&
      /\bforced\b|\bAGY_CLI_FORCE_FILE_TOKEN_STORAGE(?:=1)?\b/i.test(line) && !/ignored|unsupported|fall(?:ing)? back/i.test(line));
    if (!evidence) throw fail('agy-file-storage-unconfirmed');
    return { version: '1.5.20', fileStorage: true, evidence: 'forced-file-diagnostic' };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
