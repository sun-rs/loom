import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { constants, homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { launchTerminal } from '../lib/agent-session/lib/lifecycle.mjs';
import { accountName, claudeEnvironment, launchEnvironment, normalizedAgyAccount } from '../lib/agent-session/lib/providers.mjs';
import { readPrefix, until } from '../lib/agent-session/lib/system.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';
import { herdrCommands } from '../daemon/herdr-layout.mjs';
import { defaultCcpClaudeEntry, validateCcpClaudeEntry } from '../daemon/claude-ccp.mjs';
import { missingExecutable, resolveClaudeExecutable } from '../daemon/executables.mjs';
import { agyLoginEnvironment } from '../daemon/worker-environment.mjs';
import { absoluteCommand } from '../runtimes/tui/transport.mjs';
import { readPolicy } from './policy.mjs';
import { projectDirectory } from './project.mjs';
import { CommandError } from './sessions.mjs';

export const manualClis = ['agy', 'claude', 'codex'];
const userSpace = '用户';
const roleKeys = ['LOOM_PROJECT', 'LOOM_ROLE', 'LOOM_ADDR', 'LOOM_CAPABILITY', 'LOOM_EXTERNAL_SUPER', 'HC_TERMINAL_ID',
  'OAR_SESSION_ID', 'LOOM_HOST_ADDR', 'LOOM_HOST_PROJECT', 'LOOM_SENIOR_TOOL_LOG', 'LOOM_SENIOR_TOOL_PROJECT',
  'LOOM_HOST_GUARD', 'LOOM_HOST_EXPIRES', 'LOOM_HOST_CARD_GRANT', 'LOOM_WORKER_HC_BIN', 'LOOM_WORKER_HC_SPACE'];
const agyLogin = /^(?:(?:\[[^\]\r\n]+\][ \t]*)*|[IWEF]\d{4} [\d:.]+[ \t]+\d+[ \t]+[^\]\r\n]+\][ \t]+)(?:OAuth:[ \t]+)?(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*([\w.+@-]+)(?=[ \t\r]*\n)/gim;

export function manualInvocation(argv) {
  const [cli, ...args] = argv;
  const separator = args.indexOf('--');
  const option = args[0] === '--project' ? 0 : args.slice(0, Math.max(0, separator)).indexOf('--project');
  if (option < 0) return { cli, args };
  const project = args[option + 1];
  if (!project || !isAbsolute(project)) throw new CommandError('invalid-arguments', '--project requires an absolute directory');
  return { cli, project, args: [...args.slice(0, option), ...args.slice(option + 2)] };
}

function useCodexHome(accounts) {
  const codexHome = accounts.codexAutoSwitch?.codexHome;
  const home = resolveCodexHome({ codexHome });
  if (codexHome || process.env.LOOM_CODEX_HOME?.trim() || statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    return { CODEX_HOME: assertNotSharedCodexHome(home) };
  }
  return {};
}

export function foreground(argv, cwd) {
  // Inherit the active pane's TTY. The caller stays alive only to return the status and observe AGY startup.
  const child = spawn(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

async function openUserPane(commands, { cli, cwd, argv }) {
  const findSpace = async () => (await commands.spaces()).find(space => !space.machine && space.name === userSpace);
  const launchId = randomUUID();
  const name = `loom-${cli}-${launchId.slice(0, 12)}`;
  const inSpace = async space => (await launchTerminal(commands.hc, {
    argv, cwd, name, labels: { 'herdr.space': space.id }, launchId,
  })).address;
  const space = await findSpace();
  if (space) return inSpace(space);
  // A simultaneous first launch can create the space before this caller gets the lock.
  return withFileLock('user-space', { lockDir: join(tmpdir(), 'loom-manual-launch'), deadline: performance.now() + 10_000 }, async () => {
    const existing = await findSpace();
    if (existing) return inSpace(existing);
    const created = await commands.app('space.new', { name: userSpace, tab: name, folder: cwd, argv, focus: true }).catch(async error => {
      if (error.code === 'herdr-unavailable') {
        const visible = await findSpace().catch(() => null);
        const terminal = visible?.tabs?.find(tab => tab.name === name)?.terminals?.[0]?.terminal;
        if (terminal) return { terminal };
      }
      throw error;
    });
    if (!/^t[0-9a-z]+$/.test(created.terminal)) throw new CommandError('hc-launch-unconfirmed', 'Could not confirm the hc terminal');
    return created.terminal;
  });
}

async function reportAgyAccount(log, expected, report, ended) {
  const actual = log && await until(async () => {
    const text = await readPrefix(log, 128 * 1024).catch(() => '');
    return accountName([...text.matchAll(agyLogin)].at(-1)?.[1]) ?? (ended() ? true : null);
  }, 10_000, 200);
  const status = typeof actual !== 'string' ? 'unverified' :
    normalizedAgyAccount(expected) === normalizedAgyAccount(actual) ? 'verified' : 'mismatch';
  report(`agy account ${status} (actual ${typeof actual === 'string' ? actual : 'unknown'}, expected ${expected})`);
}

function approvedClaude(checkEntry) {
  const home = homedir();
  const env = { ...process.env, HOME: home };
  const entry = validateCcpClaudeEntry(defaultCcpClaudeEntry({ HOME: home }), env);
  try { checkEntry(entry, { env }); }
  catch (error) {
    if (!missingExecutable(error)) throw error;
    throw new CommandError('ccp-required', `Claude requires an available CCP entry at ${entry}`);
  }
  return entry;
}

export async function launchManualCli({ cli, args, project }, {
  cwd = process.cwd(), resolveExecutable = absoluteCommand, checkClaudeEntry = resolveClaudeExecutable,
  connectHerdr = herdrCommands, report = console.error, runForeground = foreground,
} = {}) {
  const accounts = cli === 'claude' ? {} : readPolicy(projectDirectory(project, cwd), { optional: true }).accounts ?? {};
  const active = accounts.activeProfiles?.agy;
  const agy = cli === 'agy' && active && accounts.profiles?.find(row => row.cli === 'agy' && row.accountRef === active);
  if (cli === 'agy' && !agy?.authAccount) {
    throw new CommandError('invalid-account-directory', 'agy requires accounts.activeProfiles.agy with a configured authAccount');
  }
  const login = agy ? agyLoginEnvironment(agy.configDir) : cli === 'codex' ? useCodexHome(accounts) : {};
  const binary = cli === 'claude' ? approvedClaude(checkClaudeEntry) : await resolveExecutable(cli);
  const environment = cli === 'claude' ? claudeEnvironment(binary) :
    { ...launchEnvironment(cli, binary, login.ANTIGRAVITY_APP_DATA_DIR), ...login };
  const unset = [...roleKeys, ...Object.keys(environment).filter(key => environment[key] === null)].flatMap(key => ['-u', key]);
  const set = Object.entries(environment).flatMap(([key, value]) => value === null ? [] : [`${key}=${value}`]);
  const logDir = agy && await mkdtemp(join(tmpdir(), 'loom-agy-launch-')).catch(() => null);
  const log = logDir && join(logDir, 'startup.log');
  const argv = ['/usr/bin/env', ...unset, ...set, binary, ...(log ? ['--log-file', log] : []), ...args];
  try {
    if (!process.env.HC_TERMINAL_ID) {
      // The fixed shell program quotes the positional parameters individually. No CLI text is shell source.
      const paneArgv = ['/bin/sh', '-c', 'exec "$@"', 'loom-cli', ...argv];
      const terminal = await openUserPane(await connectHerdr(), { cli, cwd, argv: paneArgv });
      report(`Started ${cli} in hc terminal ${terminal} (${userSpace})`);
      if (agy) await reportAgyAccount(log, agy.authAccount, report, () => false);
      return 0;
    }
    if (!agy) return await runForeground(argv, cwd);
    let ended = false;
    const running = Promise.resolve(runForeground(argv, cwd)).finally(() => { ended = true; });
    const [code] = await Promise.all([running, reportAgyAccount(log, agy.authAccount, report, () => ended)]);
    return code;
  } finally {
    if (logDir) await rm(logDir, { recursive: true, force: true }).catch(() => {});
  }
}
