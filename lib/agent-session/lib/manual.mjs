import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountName, CLAUDE, launchEnvironment, nativeArgv, normalizedAgyAccount } from './providers.mjs';
import { fail, readPrefix, until } from './system.mjs';

const roleEnvironment = { LOOM_PROJECT: null, LOOM_ROLE: null, LOOM_ADDR: null, LOOM_CAPABILITY: null, LOOM_EXTERNAL_SUPER: null };
const agyLogin = /^(?:(?:\[[^\]\r\n]+\][ \t]*)*|[IWEF]\d{4} [\d:.]+[ \t]+\d+[ \t]+[^\]\r\n]+\][ \t]+OAuth:[ \t]+)(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*([\w.+@-]+)(?=[ \t\r]*\n)/gim;

function foreground(argv, cwd) {
  const child = spawn(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

async function reportAgyAccount(log, expected, report, ended) {
  const actual = log && await until(async () => {
    const text = await readPrefix(log, 128 * 1024).catch(() => '');
    return accountName([...text.matchAll(agyLogin)].at(-1)?.[1]) ?? (ended() ? true : null);
  }, 10_000, 200);
  const status = typeof actual !== 'string' ? 'unverified' : !expected ? 'observed' :
    normalizedAgyAccount(expected) === normalizedAgyAccount(actual) ? 'verified' : 'mismatch';
  report(`agy account ${status} (actual ${typeof actual === 'string' ? actual : 'unknown'}, expected ${expected ?? 'unknown'})`);
}

export async function launchManualTui({ cli, binary, cwd, args, environment, expectedAccount }, {
  openPane, runForeground = foreground, report = console.error,
} = {}) {
  if (cli === 'claude' && binary !== CLAUDE) throw fail('ccp-required', 'Claude requires the approved entry');
  const launchEnv = { ...roleEnvironment, ...launchEnvironment(cli, binary, environment.ANTIGRAVITY_APP_DATA_DIR), ...environment };
  const logDir = cli === 'agy' && await mkdtemp(join(tmpdir(), 'loom-agy-launch-')).catch(() => null);
  const log = logDir ? join(logDir, 'startup.log') : null;
  const argv = nativeArgv(binary, log ? ['--log-file', log, ...args] : args, launchEnv);
  try {
    if (!process.env.HC_TERMINAL_ID) {
      await openPane(argv);
      if (cli === 'agy') await reportAgyAccount(log, expectedAccount, report, () => false);
      return 0;
    }
    if (cli !== 'agy') return await runForeground(argv, cwd);
    let ended = false;
    const running = Promise.resolve(runForeground(argv, cwd)).finally(() => { ended = true; });
    const [code] = await Promise.all([running, reportAgyAccount(log, expectedAccount, report, () => ended)]);
    return code;
  } finally {
    if (logDir) await rm(logDir, { recursive: true, force: true }).catch(() => {});
  }
}
