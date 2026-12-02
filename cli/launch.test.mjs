import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { execFile } from '../fixtures/test-process.mjs';
import { foreground, launchManualCli } from './launch.mjs';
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
  const project = cwd;
  const table = join(cwd, 'global-accounts.json');
  env(t, 'LOOM_ACCOUNTS_FILE', table);
  const configDir = join(cwd, 'login', '.gemini', 'antigravity-cli');
  const codexHome = join(cwd, 'codex home');
  mkdirSync(join(project, '.project'), { recursive: true });
  const profiles = [
    { cli: 'agy', accountRef: 'other', configDir: join(cwd, 'other'), models: ['model'], authAccount: 'other@example.test' },
    { cli: 'agy', accountRef: 'active', configDir, models: ['model'], authAccount: 'expected@example.test' },
  ];
  profiles.push({ cli: 'codex', accountRef: 'active', configDir: codexHome, models: ['model'] });
  const accounts = { profiles, activeProfiles: { agy: 'active', codex: 'active' } };
  const global = rows => writeFileSync(table, JSON.stringify({ accounts: rows }), { mode: 0o600 });
  const policy = (rows = accounts) => writeFileSync(join(project, '.project', 'policy.json'), JSON.stringify({ accounts: rows }));
  policy({ profiles: [profiles[0]], activeProfiles: { agy: 'other' } });
  global(accounts);
  const messages = [];
  const options = { cwd, report: message => messages.push(message), resolveExecutable: cli => join(cwd, cli) };
  return { cwd, project, configDir, codexHome, messages, options, table, global, accounts };
}

const args = ['--flag', 'a b', '--flag', '', '--', "a'\";$(printf unsafe)`printf unsafe`\n中文", '--help-all', '--project', '/native'];
const identity = ['LOOM_CAPABILITY', 'LOOM_ADDR', 'LOOM_ROLE', 'LOOM_PROJECT', 'LOOM_EXTERNAL_SUPER', 'HC_TERMINAL_ID',
  'OAR_SESSION_ID', 'LOOM_HOST_ADDR', 'LOOM_HOST_PROJECT', 'LOOM_SENIOR_TOOL_LOG', 'LOOM_SENIOR_TOOL_PROJECT',
  'LOOM_HOST_FUTURE', 'LOOM_WORKER_HC_FUTURE', 'LOOM_HOST_HC_ONLY', 'LOOM_WORKER_HC_ONLY',
  'LOOM_SENIOR_OVERRIDE', 'LOOM_HOST_GUARD', 'LOOM_HOST_EXPIRES', 'LOOM_HOST_CARD_GRANT', 'LOOM_WORKER_HC_BIN', 'LOOM_WORKER_HC_SPACE'];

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
  unlinkSync(f.table);
  const home = join(f.cwd, 'slot-home');
  const entry = '/Users/sun/.local/bin/claude';
  env(t, 'HOME', home);
  let command;
  const code = await main(['claude', '--project', f.project, ...args], { ...f.options,
    connectHerdr: assert.fail, resolveExecutable: assert.fail,
    checkClaudeEntry: (path, { env }) => { assert.equal(path, entry); assert.notEqual(env.HOME, home); },
    runForeground: (argv, cwd) => { command = argv; assert.equal(cwd, f.cwd); return 17; },
  });
  assert.equal(code, 17);
  assert.ok(command.includes('CLAUDE_CODE_ENTRYPOINT=loom'));
  assert.ok(command.includes(`OAR_CLAUDE_BIN=${entry}`));
  assert.deepEqual(command.slice(command.indexOf(entry)), [entry, '--project', f.project, ...args]);
});

test('Codex starts a fresh hc terminal in the local 用户 space with the global home', async t => {
  const f = fixture(t, false);
  const receipt = witness(f, 'codex');
  const code = await main(['codex', '--project', f.project, ...args], { ...f.options,
    runForeground: assert.fail, connectHerdr: async () => ({
      spaces: async () => [{ id: 'remote', name: '用户', machine: 'host' }, { id: 'sp-user', name: '用户' }],
      hc: async (verb, ...argv) => {
        assert.equal(verb, 'run');
        assert.equal(argv[argv.indexOf('--cwd') + 1], f.cwd);
        assert.ok(argv.includes('herdr.space=sp-user'));
        const command = argv.slice(argv.indexOf('--') + 1);
        assert.deepEqual(command.slice(0, 4), ['/bin/sh', '-c', 'exec "$@"', 'loom-cli']);
        assert.ok(command.includes(`CODEX_HOME=${f.codexHome}`));
        assert.equal(await foreground(command, f.cwd), 0);
        return { address: 'tmanual', name: argv[argv.indexOf('--name') + 1] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.deepEqual(receipt(), { rolePresent: false, argv: ['--project', f.project, ...args] });
});

test('outside hc AGY returns one receipt before login evidence exists', async t => {
  const f = fixture(t, false);
  const commands = [];
  const code = await main(['agy', '--version'], { ...f.options,
    runForeground: assert.fail, connectHerdr: async () => ({
      spaces: async () => [{ id: 'sp-user', name: '用户' }],
      hc: async (verb, ...argv) => {
        commands.push(verb);
        return { address: 'tmanual', name: argv[argv.indexOf('--name') + 1] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.deepEqual(commands, ['run']);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0], /tmanual.*active.*账号核验中.*loom accounts/);
});

test('outside hc verifies the pane PID and reports a confirmed mismatch only in the pane', async t => {
  const f = fixture(t, false);
  env(t, 'TMPDIR', f.cwd);
  mkdirSync(join(f.cwd, 'log'));
  writeFileSync(join(f.cwd, 'agy'), `#!${process.execPath}\n` +
    `const { writeFileSync } = require('node:fs');\n` +
    `writeFileSync(${JSON.stringify(join(f.cwd, 'log', 'cli-fixture.log'))}, ` +
    `'I1201 12:17:42.123456   ' + process.pid + ' oauth.go:100] OAuth: Authenticated successfully as other@example.test\\n');\n` +
    'setTimeout(() => {}, 400);\n', { mode: 0o700 });
  let pane;
  const code = await main(['agy'], { ...f.options, runForeground: assert.fail,
    connectHerdr: async () => ({ spaces: async () => [{ id: 'sp-user', name: '用户' }],
      hc: async (verb, ...args) => {
        assert.equal(verb, 'run');
        const [command, ...argv] = args.slice(args.indexOf('--') + 1);
        pane = promisify(execFile)(command, argv, { cwd: f.cwd, timeout: 5_000 });
        return { address: 'tmanual', name: args[args.indexOf('--name') + 1] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0], /账号核验中/);
  const { stderr } = await pane;
  assert.equal(stderr, 'agy 账号不匹配，请用 loom accounts 核对。\n');
});

test('agy injects the active profile and reports the launched account mismatch without blocking', async t => {
  const f = fixture(t);
  env(t, 'TMPDIR', f.cwd);
  const code = await main(['agy', '--project', '/x', '--version'], { ...f.options,
    runForeground: argv => {
      assert.ok(argv.includes(`ANTIGRAVITY_APP_DATA_DIR=${f.configDir}`));
      assert.ok(argv.includes(`HOME=${join(f.cwd, 'login')}`));
      assert.ok(argv.includes(`GEMINI_HOME=${join(f.cwd, 'login', '.gemini')}`));
      assert.ok(argv.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1'));
      assert.deepEqual(argv.slice(argv.indexOf(join(f.cwd, 'agy')) + 1), ['--project', '/x', '--version']);
      const logDir = join(f.cwd, 'log');
      mkdirSync(logDir);
      const login = (pid, name) => `I1201 12:17:42.123456   ${pid} oauth.go:100] OAuth: Authenticated successfully as ${name}\n`;
      writeFileSync(join(logDir, 'cli-fixture.log'), login(12345, 'actual@example.test') + login(1, 'unrelated@example.test'));
      return Object.assign(Promise.resolve(0), { pid: 12345 });
    },
  });
  assert.equal(code, 0);
  assert.match(f.messages.join('\n'), /mismatch.*actual@example\.test.*expected@example\.test/);
});

test('agy forwards conversations, protects the separator, and clears inherited role identity', async t => {
  const f = fixture(t);
  for (const key of identity.filter(key => key !== 'HC_TERMINAL_ID')) env(t, key, key === 'LOOM_PROJECT' ? f.project : 'synthetic-role');
  const receipt = witness(f, 'agy');
  const conversation = ['--conversation', 'c1'];
  const tail = ['--', '--project', 'x'];
  const lateProject = [...conversation, '--project', 'x'];
  for (const input of [conversation, tail, lateProject, [...conversation, '--project', f.project, ...tail],
    ['--project', '/x'], ['--help'], args]) {
    assert.equal(await main(['agy', ...input], f.options), 0);
    const { rolePresent, argv } = receipt();
    assert.deepEqual({ rolePresent, argv }, { rolePresent: false, argv: input });
  }
  assert.deepEqual(f.messages, []);
  assert.deepEqual(readdirSync(join(f.project, '.project')), ['policy.json']);
});

test('agy refuses an inactive or incomplete profile and Claude refuses an alternate entry', async t => {
  const f = fixture(t);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const opts = { ...f.options, resolveExecutable: assert.fail, checkClaudeEntry: assert.fail, connectHerdr: assert.fail, runForeground: assert.fail };
  const { profiles } = f.accounts;
  unlinkSync(f.table);
  assert.notEqual(await main(['agy', '--project', f.project], opts), 0);
  f.global({ ...f.accounts, profiles: [{ ...profiles[1], authAccount: undefined }, profiles[2]] });
  assert.notEqual(await main(['agy', '--project', f.project], opts), 0);
  unlinkSync(f.table);
  const native = join(f.cwd, 'claude');
  const nativeReceipt = witness(f, 'claude');
  env(t, 'PATH', `${f.cwd}:${process.env.PATH}`);
  env(t, 'LOOM_CLAUDE_CCP_BIN', native);
  assert.notEqual(await main(['claude', '--help'], opts), 0);
  assert.match(stderr.mock.calls.map(call => call.arguments[0]).join('\n'), /agy.*authAccount.*ccp-required/s);
  assert.throws(nativeReceipt, { code: 'ENOENT' });
});

test('unavailable hc or a failed space creation cannot fall back to the foreground', async t => {
  const f = fixture(t, false);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  for (const connectHerdr of [() => { throw new Error('hc unavailable'); }, async () => ({
    spaces: async () => [], hc: assert.fail, app: async () => { throw new Error('space creation failed'); },
  })]) {
    const code = await main(['codex', '--project', f.project, '--version'], { ...f.options, connectHerdr, runForeground: assert.fail });
    assert.notEqual(code, 0);
  }
  assert.match(stderr.mock.calls.map(call => call.arguments[0]).join('\n'), /hc unavailable.*space creation failed/s);
});

test('help lists manual launch syntax while help tokens after the CLI stay native', async t => {
  const write = process.stdout.write.bind(process.stdout);
  const chunks = [];
  t.mock.method(process.stdout, 'write', (chunk, ...args) => {
    if (typeof chunk !== 'string') return write(chunk, ...args);
    chunks.push(chunk);
    return true;
  });
  await main(['--help']);
  await main(['help', 'agy']);
  assert.equal(chunks.length, 2);
  for (const output of chunks) assert.match(output, /loom agy \[<cli-args>…\]/);
  assert.match(chunks[1], /clears\s+HC_TERMINAL_ID/);
});

for (const cli of ['opencode', 'kimi']) {
  test(`${cli} preserves native arguments and clears role identity both inside and outside hc`, async t => {
    const f = fixture(t);
    for (const key of identity.filter(key => key !== 'HC_TERMINAL_ID' && !key.endsWith('_HC_ONLY'))) {
      env(t, key, 'synthetic-role');
    }
    const receipt = witness(f, cli);
    writeFileSync(join(f.project, '.project', 'policy.json'), 'intentionally invalid');
    const input = ['--version', ...args];
    assert.equal(await main([cli, ...input], f.options), 0);
    assert.deepEqual(receipt(), { rolePresent: false, argv: input });
    env(t, 'HC_TERMINAL_ID', undefined);
    const native = ['--help', ...args];
    const code = await main([cli, ...native], { ...f.options, runForeground: assert.fail,
      connectHerdr: async () => ({ spaces: async () => [], hc: assert.fail, app: async (verb, options) => {
        assert.equal(verb, 'space.new');
        assert.equal(options.name, '用户');
        assert.equal(options.folder, f.cwd);
        // Herdr owns the new pane's environment and can have variables absent from the caller.
        env(t, 'LOOM_HOST_HC_ONLY', 'synthetic-herdr-host');
        env(t, 'LOOM_WORKER_HC_ONLY', 'synthetic-herdr-scope');
        assert.equal(await foreground(options.argv, f.cwd), 0);
        return { terminal: 'tmanual' };
      } }),
    });
    assert.equal(code, 0);
    assert.deepEqual(receipt(), { rolePresent: false, argv: native });
  });
}

test('Kimi with an active global account receives the native home override', async t => {
  const f = fixture(t);
  const configDir = join(f.cwd, 'kimi-home');
  f.global({ profiles: [{ cli: 'kimi', accountRef: 'primary', configDir, models: ['model'] }],
    activeProfiles: { kimi: 'primary' } });
  assert.equal(await main(['kimi', '--version'], { ...f.options, runForeground: argv => {
    assert.ok(argv.includes(`KIMI_CODE_HOME=${configDir}`));
    assert.deepEqual(argv.slice(argv.indexOf(join(f.cwd, 'kimi')) + 1), ['--version']);
    return 0;
  } }), 0);
});

test('manual Claude rejects ambiguous slots and binds both directory settings when selected', async t => {
  const f = fixture(t);
  const profiles = ['a', 'b'].map(accountRef => {
    const configDir = join(f.cwd, accountRef);
    mkdirSync(configDir);
    return { cli: 'claude', accountRef, configDir, models: ['sonnet'] };
  });
  const launch = (args, overrides) => launchManualCli({ cli: 'claude', args }, { ...f.options,
    checkClaudeEntry: assert.fail, runForeground: assert.fail, ...overrides });
  f.global({ profiles });
  await assert.rejects(launch(['--help']), /activeProfiles.claude/);
  f.global({ profiles, activeProfiles: { claude: 'b' } });
  await assert.rejects(launch(['--resume=old']), { code: 'resume-mismatch' });
  assert.equal(await launch(['--help'], {
    checkClaudeEntry: path => assert.equal(path, '/Users/sun/.local/bin/claude'),
    runForeground(argv) {
      for (const key of ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR']) {
        assert.ok(argv.includes(key + '=' + profiles[1].configDir));
      }
      return 0;
    },
  }), 0);
});
