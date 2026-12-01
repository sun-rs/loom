import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { foreground } from './launch.mjs';
import { main } from './loom.mjs';

function env(t, key, value) {
  const previous = process.env[key];
  const set = name => name === undefined ? delete process.env[key] : process.env[key] = name;
  set(value);
  t.after(() => set(previous));
}

function fixture(t, insideHc = true) {
  env(t, 'HC_TERMINAL_ID', insideHc ? 'tfixture' : undefined);
  env(t, 'LOOM_CLAUDE_CCP_BIN', undefined);
  const cwd = mkdtempSync(join(tmpdir(), 'loom-launch-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const project = join(cwd, 'accounts');
  const configDir = join(cwd, 'login', '.gemini', 'antigravity-cli');
  const codexHome = join(cwd, 'codex home');
  mkdirSync(join(project, '.project'), { recursive: true });
  const profiles = [
    { cli: 'agy', accountRef: 'other', configDir: join(cwd, 'other'), models: ['model'], authAccount: 'other@example.test' },
    { cli: 'agy', accountRef: 'active', configDir, models: ['model'], authAccount: 'expected@example.test' },
  ];
  const accounts = { profiles, activeProfiles: { agy: 'active' }, codexAutoSwitch: { codexHome } };
  const policy = (rows = accounts) => writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({ accounts: rows }));
  policy();
  const messages = [];
  const options = { cwd, report: message => messages.push(message), resolveExecutable: cli => join(cwd, cli) };
  return { cwd, project, configDir, codexHome, messages, options, policy, accounts };
}

const args = ['--flag', 'a b', '--flag', '', '--', "a'\";$(printf unsafe)`printf unsafe`\n中文", '--help-all', '--project', '/native'];
const identity = ['LOOM_CAPABILITY', 'LOOM_ADDR', 'LOOM_ROLE', 'LOOM_PROJECT', 'LOOM_EXTERNAL_SUPER', 'HC_TERMINAL_ID',
  'OAR_SESSION_ID', 'LOOM_HOST_ADDR', 'LOOM_HOST_PROJECT', 'LOOM_SENIOR_TOOL_LOG', 'LOOM_SENIOR_TOOL_PROJECT'];

function witness(f, cli) {
  const receipt = join(f.cwd, 'receipt.json');
  writeFileSync(join(f.cwd, cli), `#!${process.execPath}\n` +
    `const {writeFileSync} = require('node:fs');\n` +
    `const rolePresent = ${JSON.stringify(identity)}.some(key => Object.hasOwn(process.env, key));\n` +
    `writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({rolePresent, argv: process.argv.slice(2)}));\n`, { mode: 0o700 });
  return () => JSON.parse(readFileSync(receipt, 'utf8'));
}

test('Claude runs in the current hc terminal, uses CCP and forwards the entire native argv', async t => {
  const f = fixture(t);
  let command;
  const code = await main(['claude', '--project', f.project, ...args], { ...f.options,
    connectHerdr: assert.fail, resolveExecutable: assert.fail,
    checkClaudeEntry: path => assert.equal(path, '/Users/sun/.local/bin/claude'),
    runForeground: (argv, cwd) => { command = argv; assert.equal(cwd, f.cwd); return 17; },
  });
  assert.equal(code, 17);
  assert.ok(command.includes('CLAUDE_CODE_ENTRYPOINT=loom'));
  for (const key of identity) assert.equal(command[command.indexOf(key) - 1], '-u');
  assert.deepEqual(command.slice(command.indexOf('/Users/sun/.local/bin/claude') + 1), args);
});

test('Codex starts a fresh hc terminal in the local 用户 space with the project home', async t => {
  const f = fixture(t, false);
  const receipt = witness(f, 'codex');
  let command;
  const code = await main(['codex', '--project', f.project, ...args], { ...f.options,
    runForeground: assert.fail, connectHerdr: async () => ({
      spaces: async () => [{ id: 'remote', name: '用户', machine: 'host' }, { id: 'sp-user', name: '用户' }],
      hc: async (verb, ...argv) => {
        assert.equal(verb, 'run');
        assert.equal(argv[argv.indexOf('--cwd') + 1], f.cwd);
        assert.ok(argv.includes('herdr.space=sp-user'));
        command = argv.slice(argv.indexOf('--') + 1);
        assert.deepEqual(command.slice(0, 4), ['/bin/sh', '-c', 'exec "$@"', 'loom-cli']);
        assert.equal(await foreground(command, f.cwd), 0);
        return { address: 'tmanual', name: argv[argv.indexOf('--name') + 1] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.match(f.messages.join('\n'), /tmanual/);
  assert.ok(command.includes(`CODEX_HOME=${f.codexHome}`));
  assert.deepEqual(command.slice(command.indexOf(join(f.cwd, 'codex')) + 1), args);
  assert.deepEqual(receipt(), { rolePresent: false, argv: args });
});

test('the first external manual launch creates the local 用户 space and starts there', async t => {
  const f = fixture(t, false);
  const code = await main(['claude', '--project', f.project, '--help'], { ...f.options,
    checkClaudeEntry: () => {},
    runForeground: assert.fail, connectHerdr: async () => ({
      spaces: async () => [{ id: 'remote', name: '用户', machine: 'host' }], hc: assert.fail,
      app: async (verb, { name, folder, argv }) => {
        assert.equal(verb, 'space.new');
        assert.equal(name, '用户');
        assert.equal(folder, f.cwd);
        assert.deepEqual(argv.slice(-2), ['/Users/sun/.local/bin/claude', '--help']);
        return { terminal: 'tfirst' };
      },
    }),
  });
  assert.equal(code, 0);
  assert.match(f.messages.join('\n'), /tfirst/);
});

test('agy injects the active profile and reports the launched account mismatch without blocking', async t => {
  const f = fixture(t);
  const native = ['--conversation', 'id', '--', '--flag'];
  const code = await main(['agy', '--project', f.project, ...native], { ...f.options,
    runForeground: argv => {
      assert.ok(argv.includes(`ANTIGRAVITY_APP_DATA_DIR=${f.configDir}`));
      assert.ok(argv.includes(`HOME=${join(f.cwd, 'login')}`));
      assert.ok(argv.includes(`GEMINI_HOME=${join(f.cwd, 'login', '.gemini')}`));
      assert.ok(argv.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1'));
      const launch = argv.slice(argv.indexOf(join(f.cwd, 'agy')) + 1);
      assert.equal(launch[0], '--log-file');
      assert.deepEqual(launch.slice(2), native);
      writeFileSync(launch[1], 'I1201 12:17:42.123456   12345 oauth.go:100] OAuth: Authenticated successfully as actual@example.test\n');
      return 0;
    },
  });
  assert.equal(code, 0);
  assert.match(f.messages.join('\n'), /mismatch.*actual@example\.test.*expected@example\.test/);
});

test('agy keeps the native exit code when the startup log has no account evidence', async t => {
  const f = fixture(t);
  assert.equal(await main(['agy', '--project', f.project, '--help'], { ...f.options, runForeground: () => 9 }), 9);
  assert.match(f.messages.join('\n'), /unverified.*actual unknown/);
});

test('agy passes native conversation and stops consuming project options at the separator', async t => {
  const f = fixture(t);
  for (const key of identity.filter(key => key !== 'HC_TERMINAL_ID')) env(t, key, key === 'LOOM_PROJECT' ? f.project : 'synthetic-role');
  const receipt = witness(f, 'agy');
  for (const args of [['--conversation', 'c1'], ['--', '--project', 'x'], ['--conversation', 'c1', '--project', 'x']]) {
    assert.equal(await main(['agy', ...args], f.options), 0);
    const { rolePresent, argv } = receipt();
    assert.equal(rolePresent, false);
    assert.equal(argv[0], '--log-file');
    assert.deepEqual(argv.slice(2), args);
  }
  assert.deepEqual(readdirSync(join(f.project, '.project')), ['policy.json']);
});

test('agy refuses an inactive or incomplete profile and Claude refuses an alternate entry', async t => {
  const f = fixture(t);
  const stdout = t.mock.method(console, 'log', () => {});
  const opts = { ...f.options, resolveExecutable: assert.fail, checkClaudeEntry: assert.fail, connectHerdr: assert.fail, runForeground: assert.fail };
  const { profiles } = f.accounts;
  f.policy({ profiles: [profiles[1]] });
  assert.notEqual(await main(['agy', '--project', f.project], opts), 0);
  f.policy({ ...f.accounts, profiles: [profiles[0], { ...profiles[1], authAccount: undefined }] });
  assert.notEqual(await main(['agy', '--project', f.project], opts), 0);
  const native = join(f.cwd, 'claude');
  const nativeReceipt = witness(f, 'claude');
  env(t, 'PATH', `${f.cwd}:${process.env.PATH}`);
  env(t, 'LOOM_CLAUDE_CCP_BIN', native);
  assert.notEqual(await main(['claude', '--help'], opts), 0);
  assert.match(stdout.mock.calls.map(call => call.arguments[0]).join('\n'), /authAccount.*ccp-required/s);
  assert.throws(nativeReceipt, { code: 'ENOENT' });
});

test('unavailable hc or a failed space creation cannot fall back to the foreground', async t => {
  const f = fixture(t, false);
  const stdout = t.mock.method(console, 'log', () => {});
  for (const connectHerdr of [() => { throw new Error('hc unavailable'); }, async () => ({
    spaces: async () => [], hc: assert.fail, app: async () => { throw new Error('space creation failed'); },
  })]) {
    const code = await main(['codex', '--project', f.project, '--version'], { ...f.options, connectHerdr, runForeground: assert.fail });
    assert.notEqual(code, 0);
  }
  assert.match(stdout.mock.calls.map(call => call.arguments[0]).join('\n'), /hc unavailable.*space creation failed/s);
  assert.deepEqual(f.messages, []);
});

test('agy consumes a project before an explicit separator and leaves the other arguments intact', async t => {
  const f = fixture(t);
  const args = ['--conversation', 'c1', '--project', f.project, '--', '--project', 'native'];
  const code = await main(['agy', ...args], { ...f.options, runForeground: command => {
    assert.deepEqual(command.slice(command.indexOf(join(f.cwd, 'agy')) + 3),
      ['--conversation', 'c1', '--', '--project', 'native']);
    return 0;
  } });
  assert.equal(code, 0);
});

test('help lists manual launch syntax while help tokens after the CLI stay native', async t => {
  const { mock } = t;
  const log = mock.method(console, 'log', () => {});
  await main(['--help']);
  await main(['help', 'agy']);
  for (const call of log.mock.calls) assert.match(call.arguments[0], /loom agy \[--project DIR\] \[CLI args…\]/);
});
