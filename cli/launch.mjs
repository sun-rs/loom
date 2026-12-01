import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { constants, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { launchTerminal } from '../lib/agent-session/lib/lifecycle.mjs';
import { CLAUDE, CLIS, accountName, launchEnvironment, normalizedAgyAccount } from '../lib/agent-session/lib/providers.mjs';
import { readPrefix, until } from '../lib/agent-session/lib/system.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';
import { herdrCommands } from '../daemon/herdr-layout.mjs';
import { validateCcpClaudeEntry } from '../daemon/claude-ccp.mjs';
import { missingExecutable, resolveClaudeExecutable } from '../daemon/executables.mjs';
import { accountEnvironment, requireAgyAccount } from '../daemon/worker-environment.mjs';
import { absoluteCommand } from '../runtimes/tui/transport.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { activeAccount } from '../lib/accounts/profiles.mjs';
import { CommandError } from './sessions.mjs';

export const manualClis = CLIS;
const userSpace = '用户';
const roleKeys = ['LOOM_PROJECT', 'LOOM_ROLE', 'LOOM_ADDR', 'LOOM_CAPABILITY', 'LOOM_EXTERNAL_SUPER', 'HC_TERMINAL_ID',
  'OAR_SESSION_ID', 'LOOM_BIN', 'LOOM_NODE', 'LOOM_NODE_ROOT', 'LOOM_RELEASE_ID', 'LOOM_SKILL_ROOT', 'LOOM_HOOK_RELEASE', 'LOOM_WORKER_TMP',
  'LOOM_SENIOR_TOOL_LOG', 'LOOM_SENIOR_TOOL_PROJECT', 'LOOM_HOST_ADDR', 'LOOM_HOST_PROJECT',
  'LOOM_HOST_GUARD', 'LOOM_HOST_EXPIRES', 'LOOM_HOST_CARD_GRANT', 'LOOM_HOST_UNCONFINED', 'LOOM_WORKER_HC_BIN', 'LOOM_WORKER_HC_SPACE'];
const agyLogin = /^[IWEF]\d{4} [\d:.]+[ \t]+(\d+)[ \t]+[^\]\r\n]+\][ \t]+(?:OAuth:[ \t]+)?(?:authenticated|logged in|signed in)(?: successfully)? (?:as|with account)[ \t]*[:=]?[ \t]*([\w.+@-]+)(?=[ \t\r]*\n)/gim;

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

async function reportAgyAccount(directory, pid, since, expected, report, ended) {
  // agy writes cli-*.log under TMPDIR/log by default. Only accept evidence from this launch.
  const actual = Number.isSafeInteger(pid) && await until(async () => {
    const logDir = join(directory, 'log');
    const info = await lstat(logDir).catch(() => null);
    const files = info?.isDirectory() ? await readdir(logDir, { withFileTypes: true }).catch(() => []) : [];
    for (const file of files) {
      if (!file.isFile() || !/^cli-.*\.log$/.test(file.name)) continue;
      const path = join(logDir, file.name);
      const stat = await lstat(path).catch(() => null);
      if (!stat?.isFile() || stat.birthtimeMs < since) continue;
      const text = await readPrefix(path, 128 * 1024, { since }).catch(() => '');
      const account = accountName([...text.matchAll(agyLogin)].findLast(match => Number(match[1]) === pid)?.[2]);
      if (account) return account;
    }
    return ended() ? true : null;
  }, 10_000, 200);
  const status = typeof actual !== 'string' ? 'unverified' :
    normalizedAgyAccount(expected) === normalizedAgyAccount(actual) ? 'verified' : 'mismatch';
  report(`agy account ${status} (actual ${typeof actual === 'string' ? actual : 'unknown'}, expected ${expected})`);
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
  const account = cli === 'agy' ? requireAgyAccount(accounts) : activeAccount(accounts, cli);
  const login = cli === 'codex' ? useCodexHome(account) : accountEnvironment(cli, account);
  const binary = cli === 'claude' ? approvedClaude(checkClaudeEntry) : await resolveExecutable(cli);
  const nativeTmp = tmpdir();
  const environment = { ...launchEnvironment(cli, binary, login.ANTIGRAVITY_APP_DATA_DIR), ...login,
    ...(cli === 'claude' && { HOME: userInfo().homedir }), ...(cli === 'agy' && { TMPDIR: nativeTmp }) };
  const unset = [...new Set([...roleKeys,
    ...Object.keys(process.env).filter(key => /^(LOOM_(?:HOST|WORKER_HC|ROLE|SENIOR)_)/.test(key)),
    ...Object.keys(environment).filter(key => environment[key] === null)])].flatMap(key => ['-u', key]);
  const set = Object.entries(environment).flatMap(([key, value]) => value === null ? [] : [`${key}=${value}`]);
  const argv = ['/usr/bin/env', ...unset, ...set, binary, ...args];
  const since = Date.now();
  if (!process.env.HC_TERMINAL_ID) {
    // The fixed shell program quotes the positional parameters individually. No CLI text is shell source.
    const paneArgv = ['/bin/sh', '-c', 'exec "$@"', 'loom-cli', ...argv];
    const commands = await connectHerdr();
    const pane = await openUserPane(commands, { cli, cwd, argv: paneArgv });
    report(`Started ${cli} in hc terminal ${pane.address} (${userSpace})`);
    if (cli === 'agy') {
      const observed = pane.pid ? pane : await Promise.resolve()
        .then(() => commands.hc('get', pane.address)).catch(() => pane);
      await reportAgyAccount(nativeTmp, observed?.pid, since, account.authAccount, report, () => observed?.state === 'finished');
    }
    return 0;
  }
  const child = runForeground(argv, cwd);
  if (cli !== 'agy') return await child;
  let ended = false;
  const running = Promise.resolve(child).finally(() => { ended = true; });
  const [code] = await Promise.all([running, reportAgyAccount(nativeTmp, child?.pid, since, account.authAccount, report, () => ended)]);
  return code;
}
