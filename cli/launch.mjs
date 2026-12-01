import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE, launchManualTui } from '../lib/agent-session/index.mjs';
import { launchTerminal } from '../lib/agent-session/lib/lifecycle.mjs';
import { assertNotSharedCodexHome, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { withFileLock } from '../lib/accounts/file-lock.mjs';
import { herdrCommands } from '../daemon/herdr-layout.mjs';
import { agyLoginEnvironment, configuredAgyAccount } from '../daemon/worker-environment.mjs';
import { absoluteCommand } from '../runtimes/tui/transport.mjs';
import { readPolicy } from './policy.mjs';
import { projectDirectory } from './project.mjs';
import { CommandError } from './sessions.mjs';

export const manualClis = ['agy', 'claude', 'codex'];
const userSpace = '用户';

export function manualInvocation(argv) {
  const scoped = argv[0] === '--project';
  const [cli, ...args] = scoped ? argv.slice(2) : argv;
  if (manualClis.includes(cli)) return { cli, args, project: scoped ? argv[1] : undefined };
}

function codexEnvironment(project) {
  const { accounts } = readPolicy(project, { optional: true });
  const codexHome = accounts?.codexAutoSwitch?.codexHome;
  const home = resolveCodexHome({ codexHome });
  if (codexHome || process.env.LOOM_CODEX_HOME?.trim() || statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    return { CODEX_HOME: assertNotSharedCodexHome(home) };
  }
  return {};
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

export async function launchManualCli({ cli, args, project }, {
  cwd = process.cwd(), resolveExecutable = absoluteCommand, connectHerdr = herdrCommands, report = console.error, runForeground,
} = {}) {
  const directory = projectDirectory(project, cwd);
  const agy = cli === 'agy' ? configuredAgyAccount(directory) : undefined;
  const environment = agy ? agyLoginEnvironment(agy.configDir) : cli === 'codex' ? codexEnvironment(directory) : {};
  const binary = cli === 'claude' ? CLAUDE : await resolveExecutable(cli);
  const openPane = async argv => {
    const terminal = await openUserPane(await connectHerdr(), { cli, cwd, argv });
    report(`Started ${cli} in hc terminal ${terminal} (${userSpace})`);
  };
  return launchManualTui({ cli, binary, cwd, args, environment, expectedAccount: agy?.authAccount }, { openPane, report, runForeground });
}
