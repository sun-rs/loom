#!/bin/sh
set -eu

if [ "${1:-}" = --help ]; then
  cat <<'HELP'
Usage: scripts/verify-cli-launch-2.sh
From outside hc, Super runs the candidate checkout with Herdr, Node and all five CLIs available.
The script uses a temporary LOOM_ACCOUNTS_FILE, mock account metadata and two copied fixture policies.
Each native CLI receives exactly ["--version"] in a real hc TTY.

Expected output:
  accounts migrate dry-run exit=0
  accounts migrate apply exit=0
  accounts switch exit=0
  created <terminal ID> for each of six new terminals
  outside <agy|claude|codex|opencode|kimi> argv=["--version"] exit=0 (one row per CLI)
  inside <agy|claude|codex|opencode|kimi> argv=["--version"] exit=0 (one row per CLI)
  outside agy account=<unverified|verified|mismatch> (accounts redacted)
  inside agy account=<unverified|verified|mismatch> (accounts redacted)
  remaining=0

Save the receipt for Auditor. The native version output stays in the disposable terminals.
HELP
  exit
fi

if [ "$#" -ne 0 ]; then
  printf '%s\n' 'This script takes no arguments. See --help.' >&2
  exit 2
fi
if [ -n "${HC_TERMINAL_ID:-}" ]; then
  printf '%s\n' 'Run from outside hc so the script can exercise both paths.' >&2
  exit 2
fi

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/loom-verify-cli.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

cat > "$scratch/audit.mjs" <<'NODE'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, script, mode, root, target, ...rest] = process.argv;
const clis = ['agy', 'claude', 'codex', 'opencode', 'kimi'];
const flag = '--version';
const receipt = (path, value) => {
  writeFileSync(path + '.tmp', JSON.stringify(value), { mode: 0o600 });
  renameSync(path + '.tmp', path);
};
const read = path => JSON.parse(readFileSync(path, 'utf8'));

if (mode === 'native') {
  const [cli, ...argv] = rest;
  const offset = argv[0] === '/bin/sh' ? 6 : 0;
  if (offset) {
    assert.deepEqual(argv.slice(0, offset), ['/bin/sh', '-c', 'exec "$@"', 'loom-cli', process.execPath,
      join(root, 'cli', 'launch-environment.mjs')]);
  }
  assert.equal(argv[offset], '/usr/bin/env');
  let binary = offset + 1;
  while (argv[binary] === '-u') binary += 2;
  while (/^[A-Z_][A-Z0-9_]*=/.test(argv[binary])) binary++;
  assert.ok(typeof argv[binary] === 'string' && isAbsolute(argv[binary]), 'native executable missing');
  if (cli === 'claude') assert.equal(argv[binary], '/Users/sun/.local/bin/claude');
  const args = argv.slice(binary + 1);
  assert.deepEqual(args, [flag]);
  assert.ok(process.env.HC_TERMINAL_ID && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY,
    'test command requires a real hc TTY');
  // Invoke the exact command handed off by Loom and retain only the allowlisted argument and exit code.
  const result = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit', timeout: 10_000, killSignal: 'SIGKILL' });
  const exit = result.status ?? (result.signal ? 128 + constants.signals[result.signal] : 1);
  receipt(target, { argv: args, exit });
  process.exitCode = exit;
} else {
  const fromRoot = path => import(pathToFileURL(join(root, path)).href);
  const { main } = await fromRoot('cli/loom.mjs');
  const { foreground } = await fromRoot('cli/launch.mjs');
  const outDir = dirname(script);
  const project = join(outDir, 'workspace');
  process.env.LOOM_ACCOUNTS_FILE = join(outDir, 'accounts.json');
  const print = console.log;
  async function run(args, options) {
    const error = console.error;
    console.log = console.error = () => {};
    try { return await main(args, options); }
    finally { console.log = print; console.error = error; }
  }
  const file = (side, cli) => join(outDir, side + '-' + cli + '.json');
  const witness = (side, cli, argv) => [process.execPath, script, 'native', root, file(side, cli), cli, ...argv];
  const monitor = (log, side) => message => {
    const status = /^agy account (verified|mismatch|unverified)\b/.exec(message)?.[1];
    if (status) log.push(side + ' agy account=' + status + ' (accounts redacted)');
  };
  function summary(side, cli, result) {
    assert.deepEqual(result.argv, [flag]);
    return side + ' ' + cli + ' argv=' + JSON.stringify(result.argv) + ' exit=' + result.exit;
  }
  if (mode === 'outside') mkdirSync(project, { mode: 0o700 });
  process.chdir(project);

  async function verifyAccounts() {
    const pilots = ['loom-pilot2', 'loom-pilot-cell'];
    const copies = pilots.map(pilot => {
      const dir = join(outDir, pilot);
      mkdirSync(join(dir, '.project'), { recursive: true, mode: 0o700 });
      const fixture = read(join(root, 'cli', 'fixtures', pilot + '-accounts.json'));
      for (const row of fixture.accounts.profiles) {
        row.configDir = join(outDir, 'slots', row.accountRef, '.gemini', 'antigravity-cli');
        mkdirSync(row.configDir, { recursive: true, mode: 0o700 });
      }
      receipt(join(dir, '.project', 'policy.json'), fixture);
      return dir;
    });
    const migrate = ['accounts', 'migrate', ...copies, '--json'];
    const dryRun = await run(migrate);
    assert.equal(dryRun, 0);
    assert.equal(existsSync(process.env.LOOM_ACCOUNTS_FILE), false);
    print('accounts migrate dry-run exit=' + dryRun);
    const applied = await run([...migrate, '--apply']);
    assert.equal(applied, 0);
    assert.ok(copies.every(dir => read(join(dir, '.project', 'policy.json')).accounts === undefined));
    print('accounts migrate apply exit=' + applied);
    const switched = await run(['accounts', 'switch', 'agy', 'agy-conquer9799', '--project', project]);
    assert.equal(switched, 0);
    const doc = read(process.env.LOOM_ACCOUNTS_FILE);
    assert.equal(doc.accounts.activeProfiles.agy, 'agy-conquer9799');
    print('accounts switch exit=' + switched);
    for (const cli of ['codex', 'opencode', 'kimi']) {
      const configDir = join(outDir, 'slots', cli);
      mkdirSync(configDir, { mode: 0o700 });
      doc.accounts.profiles.push({ cli, accountRef: 'fixture', configDir, models: ['fixture'] });
      doc.accounts.activeProfiles[cli] = 'fixture';
    }
    receipt(process.env.LOOM_ACCOUNTS_FILE, doc);
  }

  if (mode === 'inside') {
    assert.ok(process.env.HC_TERMINAL_ID && process.stdin.isTTY, 'missing inner hc TTY');
    const log = [];
    const exits = [];
    for (const cli of clis) {
      const exit = await run([cli, flag], { runForeground: (argv, cwd) => foreground(witness('inside', cli, argv), cwd),
        report: monitor(log, 'inside'), connectHerdr: assert.fail });
      const result = read(file('inside', cli));
      log.push(summary('inside', cli, result));
      assert.equal(exit, result.exit);
      exits.push(exit);
    }
    receipt(file('inside', 'driver'), { log, exits });
  } else {
    const { herdrCommands } = await fromRoot('daemon/herdr-layout.mjs');
    const { launchTerminal } = await fromRoot('lib/agent-session/lib/lifecycle.mjs');
    const { until } = await fromRoot('lib/agent-session/lib/system.mjs');
    let commands;
    const owned = new Set();
    const stopped = new AbortController();
    process.on('SIGINT', () => stopped.abort());
    process.on('SIGTERM', () => stopped.abort());

    const track = address => {
      assert.match(address, /^t[0-9a-z]+$/);
      if (!owned.has(address)) print('created ' + address);
      owned.add(address);
    };
    const get = target => commands.hc('get', target).catch(error => {
      if (error.code !== 'not-found') throw error;
      return null;
    });
    const userSpace = async () => (await commands.spaces()).find(space => space.name === '用户' && !space.machine);

    async function waitReceipt(path) {
      // macOS directory watches can miss the witness's atomic rename.
      const result = await until(() => {
        stopped.signal.throwIfAborted();
        try { return read(path); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }, 25_000);
      if (!result) throw new Error('Timed out waiting for ' + basename(path));
      return result;
    }

    function auditedTransport(cli) {
      return {
        ...commands,
        async hc(verb, ...args) {
          if (verb !== 'run') return commands.hc(verb, ...args);
          const split = args.indexOf('--');
          const name = args[args.indexOf('--name') + 1];
          try {
            const started = await commands.hc(verb, ...args.slice(0, split + 1), ...witness('outside', cli, args.slice(split + 1)));
            track(started.address);
            return started;
          } catch (error) {
            const terminal = await get(name).catch(() => null);
            if (terminal) track(terminal.address);
            throw error;
          }
        },
        async app(verb, input) {
          assert.equal(verb, 'space.new');
          try {
            const started = await commands.app(verb, { ...input, argv: witness('outside', cli, input.argv) });
            track(started.terminal);
            return started;
          } catch (error) {
            const space = await userSpace().catch(() => null);
            const terminal = space?.tabs?.find(tab => tab.name === input.tab)?.terminals?.[0]?.terminal;
            if (terminal) track(terminal);
            throw error;
          }
        },
      };
    }

    async function remove(address) {
      const terminal = await get(address);
      if (!terminal) return;
      if (terminal.state !== 'finished') {
        if (terminal.keep) await commands.hc('keep', address, '--off');
        try { await commands.hc('kill', address); }
        catch (error) { if ((await get(address))?.state !== 'finished') throw error; }
        if ((await get(address))?.state !== 'finished') await commands.hc('wait', address, '--timeout', '3');
      }
      if (await get(address)) await commands.hc('rm', address);
      assert.equal(await get(address), null);
    }

    let failed = false;
    try {
      await verifyAccounts();
      commands = await herdrCommands();
      for (const cli of clis) {
        stopped.signal.throwIfAborted();
        const log = [];
        assert.equal(await run([cli, flag], { connectHerdr: async () => auditedTransport(cli), report: monitor(log, 'outside') }), 0);
        const result = await waitReceipt(file('outside', cli));
        console.log(summary('outside', cli, result));
        for (const line of log) console.log(line);
        failed ||= result.exit !== 0;
      }
      stopped.signal.throwIfAborted();
      const name = 'manual-check-' + basename(outDir).slice(-8).toLowerCase();
      try {
        const pane = await launchTerminal(commands.hc, { cwd: project, name,
          labels: { 'herdr.space': (await userSpace()).id }, argv: [process.execPath, script, 'inside', root, project] });
        track(pane.address);
      } catch (error) {
        const terminal = await get(name).catch(() => null);
        if (terminal) track(terminal.address);
        throw error;
      }
      const results = await waitReceipt(file('inside', 'driver'));
      for (const line of results.log) console.log(line);
      failed ||= results.exits.some(exit => exit !== 0);
    } catch (error) {
      failed = true;
      console.error('Verification stopped (' + (error.code === 'ERR_ASSERTION' ? 'assertion' : 'transport or receipt') + ').');
    } finally {
      for (const address of owned) {
        try { await remove(address); owned.delete(address); }
        catch { console.error('Cleanup failed for ' + address); }
      }
      console.log('remaining=' + owned.size);
      process.exitCode = failed || owned.size ? 1 : 0;
    }
  }
}
NODE

"$root/bin/loom-node" "$scratch/audit.mjs" outside "$root"
