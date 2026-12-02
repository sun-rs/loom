import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { constants, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeApiEnvKeys } from '../adapters/claude/launch.mjs';
import { launchTerminal } from '../lib/agent-session/lib/lifecycle.mjs';
import { CLAUDE, CLIS, launchEnvironment, normalizedAgyAccount } from '../lib/agent-session/lib/providers.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';
import { herdrCommands } from '../daemon/herdr-layout.mjs';
import { validateCcpClaudeEntry } from '../daemon/claude-ccp.mjs';
import { missingExecutable, resolveClaudeExecutable } from '../daemon/executables.mjs';
import { accountEnvironment, requireAgyAccount } from '../daemon/worker-environment.mjs';
import { absoluteCommand } from '../runtimes/tui/transport.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { requireClaudeSlotDirectory } from '../lib/accounts/claude.mjs';
import { activeAccount, selectedClaudeAccount } from '../lib/accounts/profiles.mjs';
import { CommandError } from './sessions.mjs';
import { roleEnvironmentKeys } from './launch-environment.mjs';
import { agyAccountFingerprint, observeAgyAccount } from './launch-verification.mjs';
import { redactText } from '../lib/agent-accounts/lib/accounts/view.mjs';

export const manualClis = CLIS;
const userSpace = '用户';
const paneEntry = fileURLToPath(new URL('./launch-environment.mjs', import.meta.url));

function useCodexHome(account) {
  const env = { ...process.env, HOME: userInfo().homedir };
  const explicit = account?.configDir || env.LOOM_CODEX_HOME?.trim() || env.CODEX_HOME?.trim();
  const home = resolveCodexHome({ codexHome: explicit, env });
  return explicit || statSync(home, { throwIfNoEntry: false })?.isDirectory()
    ? { CODEX_HOME: assertNotSharedCodexHome(home) } : {};
}

export function foreground(argv, cwd) {
  // Inherit the active pane's TTY. The caller stays alive only to return the status and observe AGY startup.
  const child = spawn(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
  return Object.assign(completion, { pid: child.pid });
}

async function openUserPane(commands, { cli, cwd, argv }) {
  const findSpace = async () => (await commands.spaces()).find(space => !space.machine && space.name === userSpace);
  const launchId = randomUUID();
  const name = `loom-${cli}-${launchId.slice(0, 12)}`;
  const inSpace = space => launchTerminal(commands.hc, {
    argv, cwd, name, labels: { 'herdr.space': space.id }, launchId,
  });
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
    return { ...created, address: created.terminal };
  });
}

function approvedClaude(checkEntry) {
  const home = userInfo().homedir;
  const env = { ...process.env, HOME: home };
  const entry = validateCcpClaudeEntry(CLAUDE, env);
  try { checkEntry(entry, { env }); }
  catch (error) {
    if (!missingExecutable(error)) throw error;
    throw new CommandError('ccp-required', `Claude requires an available CCP entry at ${entry}`);
  }
  return entry;
}

export async function launchManualCli({ cli, args }, {
  cwd = process.cwd(), resolveExecutable = absoluteCommand, checkClaudeEntry = resolveClaudeExecutable,
  connectHerdr = herdrCommands, report = console.error, runForeground = foreground,
} = {}) {
  const accounts = resolveAccounts();
  const account = cli === 'agy' ? requireAgyAccount(accounts) :
    cli === 'claude' ? selectedClaudeAccount(accounts) : activeAccount(accounts, cli);
  if (cli === 'claude' && account) {
    const flags = args.slice(0, args.indexOf('--') < 0 ? args.length : args.indexOf('--'));
    if (flags.some(arg => /^(?:--resume|--continue|--session-id|--from-pr|--fork-session)(?:=|$)|^-[a-z]*[rc]/.test(arg))) {
      throw new CommandError('resume-mismatch', 'Use loom resume for Claude sessions with a registered account');
    }
    requireClaudeSlotDirectory(account.configDir);
  }
  const login = cli === 'codex' ? useCodexHome(account) : accountEnvironment(cli, account);
  const binary = cli === 'claude' ? approvedClaude(checkClaudeEntry) : await resolveExecutable(cli);
  const nativeTmp = tmpdir();
  const environment = { ...launchEnvironment(cli, binary, login.ANTIGRAVITY_APP_DATA_DIR), ...login,
    ...(cli === 'claude' && { HOME: userInfo().homedir }),
    ...(cli === 'claude' && account && Object.fromEntries(claudeApiEnvKeys.map(key => [key, null]))), ...(cli === 'agy' && { TMPDIR: nativeTmp }) };
  const unset = [...roleEnvironmentKeys(),
    ...Object.keys(environment).filter(key => environment[key] === null)].flatMap(key => ['-u', key]);
  const set = Object.entries(environment).flatMap(([key, value]) => value === null ? [] : [`${key}=${value}`]);
  const argv = ['/usr/bin/env', ...unset, ...set, binary, ...args];
  const since = Date.now();
  if (!process.env.HC_TERMINAL_ID) {
    // The fixed shell program quotes the positional parameters individually. No CLI text is shell source.
    const verification = cli === 'agy' ? ['--verify-agy', nativeTmp, String(since), agyAccountFingerprint(account.authAccount)] : [];
    const paneArgv = ['/bin/sh', '-c', 'exec "$@"', 'loom-cli', process.execPath, paneEntry, ...verification, ...argv];
    const commands = await connectHerdr();
    const pane = await openUserPane(commands, { cli, cwd, argv: paneArgv });
    const label = redactText(account?.alias ?? account?.accountRef ?? '当前登录');
    const checking = cli === 'agy' ? ' · 账号核验中，可用 loom accounts 查看' : '';
    report(`${cli} · ${pane.address} (${userSpace}) · 账号 ${label}${checking}`);
    return 0;
  }
  const child = runForeground(argv, cwd);
  if (cli !== 'agy') return await child;
  let ended = false;
  const running = Promise.resolve(child).finally(() => { ended = true; });
  const verify = observeAgyAccount(nativeTmp, child?.pid, since, () => ended).then(actual => {
    if (actual && normalizedAgyAccount(account.authAccount) !== normalizedAgyAccount(actual)) {
      report(`agy account mismatch (actual ${actual}, expected ${account.authAccount})`);
    }
  });
  const [code] = await Promise.all([running, verify]);
  return code;
}
