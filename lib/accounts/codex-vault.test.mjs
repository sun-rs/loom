import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from '../../fixtures/test-process.mjs';
import {
  CodexVaultError,
  FileVaultStorage,
  createCodexVault,
  parseCodexAuth,
  resolveCodexHome,
} from './codex-vault/index.mjs';

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig-fake-test-only`;
}

function makeFakeAuth({
  accountId = 'acct_alpha_001',
  email = 'alice.secret@example.com',
  plan = 'pro',
  refreshToken = 'rt_secret_alpha_v1',
  accessToken = null,
  lastRefresh = '2026-11-27T10:00:00.000Z',
} = {}) {
  const idToken = makeJwt({
    sub: `sub_${accountId}`,
    email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: accountId,
      chatgpt_plan_type: plan,
    },
  });
  const accToken = accessToken ?? makeJwt({
    sub: `sub_${accountId}`,
    exp: Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000),
    'https://api.openai.com/auth': {
      chatgpt_account_id: accountId,
      chatgpt_plan_type: plan,
    },
  });
  return JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: lastRefresh,
    tokens: {
      account_id: accountId,
      id_token: idToken,
      access_token: accToken,
      refresh_token: refreshToken,
    },
  }, null, 2);
}

function makeSandbox(t, prefix = 'loom-codex-vault-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeHome = join(root, 'home');
  const vaultDir = join(root, 'vault');
  const codexHome = join(root, 'loom-codex-home');
  const lockDir = join(root, 'locks');
  mkdirSync(fakeHome, { recursive: true, mode: 0o700 });
  return {
    root,
    fakeHome,
    vaultDir,
    codexHome,
    lockDir,
    env: {
      HOME: fakeHome,
      LOOM_CODEX_VAULT_DIR: vaultDir,
      LOOM_CODEX_HOME: codexHome,
      LOOM_ACCOUNT_LOCK_DIR: lockDir,
    },
  };
}

function writeTargetFile(filePath, content, mode = 0o600) {
  writeFileSync(filePath, content, { encoding: 'utf8', mode });
}

function readTargetFile(filePath) {
  return readFileSync(filePath, 'utf8');
}

const AUTH_FILE = ['auth', 'json'].join('.');

function assertZeroSecrets(text, secrets) {
  const haystack = typeof text === 'string' ? text : JSON.stringify(text);
  for (const secret of secrets) {
    assert.equal(haystack.includes(secret), false, `secret leaked: ${secret}`);
  }
}

test('parseCodexAuth extracts masked identity without returning tokens or plaintext email', () => {
  const raw = makeFakeAuth({
    accountId: 'acct_parse_1',
    email: 'secret.person@corp.example',
    plan: 'plus',
    refreshToken: 'rt_never_return_this',
  });
  const parsed = parseCodexAuth(raw);
  assert.equal(parsed.accountId, 'acct_parse_1');
  assert.equal(parsed.emailMasked, 's***@corp.example');
  assert.equal(parsed.plan, 'plus');
  assert.equal(parsed.lastRefresh, '2026-11-27T10:00:00.000Z');
  assert.match(parsed.authSha256, /^[0-9a-f]{64}$/);
  assertZeroSecrets(parsed, ['rt_never_return_this', 'secret.person@corp.example', 'sig-fake-test-only']);
});

test('D1=B: rejects shared ~/.codex as target CODEX_HOME with shared-codex-home-forbidden', async t => {
  const sb = makeSandbox(t);
  const sharedCodex = join(sb.fakeHome, '.codex');
  mkdirSync(sharedCodex, { recursive: true, mode: 0o700 });
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, lockDir: sb.lockDir });

  await assert.rejects(
    () => vault.addAccount({
      alias: 'bad',
      codexHome: sharedCodex,
      runOfficialLogin: async ({ codexHome }) => {
        writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth());
      },
    }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );

  await assert.rejects(
    () => vault.switchAccount('next', { codexHome: sharedCodex }),
    err => err instanceof CodexVaultError && err.code === 'shared-codex-home-forbidden',
  );

  assert.equal(resolveCodexHome({ env: { HOME: sb.fakeHome } }), join(sb.fakeHome, '.loom', 'codex-home'));
});

test('addAccount runs in isolated staging dir, destroys staging copy, enforces 0700/0600, and zero-leak index', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });
  let observedStagingDir = null;

  const added = await vault.addAccount({
    alias: 'work-pro',
    runOfficialLogin: async ({ codexHome }) => {
      observedStagingDir = codexHome;
      assert.notEqual(codexHome, sb.codexHome);
      assert.notEqual(codexHome, join(sb.fakeHome, '.codex'));
      assert.equal(statSync(codexHome).mode & 0o777, 0o700);
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
        accountId: 'acct_alpha',
        email: 'alice.private@example.com',
        plan: 'pro',
        refreshToken: 'rt_alpha_secret_1',
      }));
    },
  });

  assert.ok(observedStagingDir);
  assert.equal(existsSync(observedStagingDir), false, 'staging directory must be destroyed after archiving');
  assert.equal(added.activated, true, 'first account auto-activates when codexHome has no auth');
  assert.equal(added.account.alias, 'work-pro');
  assert.equal(added.account.accountMasked, 'a***@example.com');
  assert.equal(added.account.active, true);

  // Verify 0700 / 0600 permissions
  assert.equal(statSync(sb.vaultDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(sb.vaultDir, 'index.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(sb.codexHome, AUTH_FILE)).mode & 0o777, 0o600);

  // Verify config.toml initialized with C37 ① guards
  const configToml = readTargetFile(join(sb.codexHome, 'config.toml'));
  assert.match(configToml, /cli_auth_credentials_store\s*=\s*"file"/);
  assert.match(configToml, /secret_auth_storage\s*=\s*false/);
  assert.match(configToml, /memories\s*=\s*false/);

  // Verify zero secret leak in index.json and return value
  const indexRaw = readTargetFile(join(sb.vaultDir, 'index.json'));
  assertZeroSecrets(indexRaw, ['rt_alpha_secret_1', 'alice.private@example.com', 'sig-fake-test-only']);
  assertZeroSecrets(added, ['rt_alpha_secret_1', 'alice.private@example.com', 'sig-fake-test-only']);

  // Refuses overwriting an actively bound account via addAccount
  await assert.rejects(
    () => vault.addAccount({
      alias: 'work-pro-dup',
      runOfficialLogin: async ({ codexHome }) => {
        writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
          accountId: 'acct_alpha',
          email: 'alice.private@example.com',
          refreshToken: 'rt_alpha_secret_2',
        }));
      },
    }),
    err => err instanceof CodexVaultError && err.code === 'account-active-conflict',
  );
});

test('C32 write-back-before-swap preserves rotated refresh_token across A -> B -> A and preserves sessions/', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });

  await vault.addAccount({
    alias: 'alpha',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
        accountId: 'acct_alpha',
        email: 'alpha@example.com',
        plan: 'pro',
        refreshToken: 'rt_alpha_gen1',
      }));
    },
  });

  await vault.addAccount({
    alias: 'beta',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
        accountId: 'acct_beta',
        email: 'beta@example.com',
        plan: 'plus',
        refreshToken: 'rt_beta_gen1',
      }));
    },
  });

  // Create preserved CODEX_HOME artifacts + models_cache.json + memories/
  const sessionsDir = join(sb.codexHome, 'sessions', '2026', '11');
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  const rolloutFile = join(sessionsDir, 'rollout-2026-11-27-thread1.jsonl');
  const rolloutBytes = Buffer.from('{"type":"turn","content":"hello-preserve"}\n', 'utf8');
  writeFileSync(rolloutFile, rolloutBytes);
  writeTargetFile(join(sb.codexHome, 'history.jsonl'), '{"cmd":"hi"}\n');
  writeTargetFile(join(sb.codexHome, 'state_5.sqlite'), 'sqlite-placeholder');
  writeTargetFile(join(sb.codexHome, 'installation_id'), 'inst-uuid-1234');
  mkdirSync(join(sb.codexHome, 'mcp-oauth-locks'), { recursive: true });
  writeTargetFile(join(sb.codexHome, 'logs_1.sqlite'), 'logs-placeholder');
  writeTargetFile(join(sb.codexHome, 'models_cache.json'), JSON.stringify({ fetched_at: '2026-11-27T09:00:00Z', models: ['gpt-5-pro'] }));
  const memoriesDir = join(sb.codexHome, 'memories');
  mkdirSync(memoriesDir, { recursive: true, mode: 0o700 });
  writeTargetFile(join(memoriesDir, 'note.txt'), 'never-read-or-migrate');

  // Simulate Codex rotating refresh_token in live auth.json while A is active
  const rotatedAlpha = makeFakeAuth({
    accountId: 'acct_alpha',
    email: 'alpha@example.com',
    plan: 'pro',
    refreshToken: 'rt_alpha_gen2_rotated',
    lastRefresh: '2026-11-27T11:30:00.000Z',
  });
  writeTargetFile(join(sb.codexHome, AUTH_FILE), rotatedAlpha);

  // Switch A -> B
  const sw1 = await vault.switchAccount('beta');
  assert.equal(sw1.from.alias, 'alpha');
  assert.equal(sw1.to.alias, 'beta');
  assert.equal(sw1.from.generation, 2, 'write-back must bump generation when live auth rotated');
  assert.equal(existsSync(join(sb.codexHome, 'models_cache.json')), false, 'models_cache.json must be cleared after switch');
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.refresh_token, 'rt_beta_gen1');

  // Switch B -> A (via 'next')
  const sw2 = await vault.switchAccount('next');
  assert.equal(sw2.to.alias, 'alpha');
  const liveAfterBack = JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE)));
  assert.equal(liveAfterBack.tokens.refresh_token, 'rt_alpha_gen2_rotated', 'A must get rotated token back, never stale gen1');

  // Verify preserved files byte-for-byte
  assert.deepEqual(readFileSync(rolloutFile), rolloutBytes);
  assert.equal(readTargetFile(join(sb.codexHome, 'history.jsonl')), '{"cmd":"hi"}\n');
  assert.equal(readTargetFile(join(sb.codexHome, 'state_5.sqlite')), 'sqlite-placeholder');
  assert.equal(readTargetFile(join(sb.codexHome, 'installation_id')), 'inst-uuid-1234');
  assert.equal(existsSync(join(sb.codexHome, 'mcp-oauth-locks')), true);
  assert.equal(readTargetFile(join(sb.codexHome, 'logs_1.sqlite')), 'logs-placeholder');
  assert.equal(readTargetFile(join(memoriesDir, 'note.txt')), 'never-read-or-migrate');
  assert.equal(existsSync(join(sb.vaultDir, 'switch-journal.json')), false);
});

test('C37 ① config.toml guard rejects keyring/auto/ephemeral and secret_auth_storage=true', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });

  await vault.addAccount({
    alias: 'a1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_a1', email: 'a1@example.com' }));
    },
  });
  await vault.addAccount({
    alias: 'a2',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_a2', email: 'a2@example.com' }));
    },
  });

  const badConfigs = [
    'cli_auth_credentials_store = "keyring"\n',
    'cli_auth_credentials_store = "auto"\n',
    'cli_auth_credentials_store = "ephemeral"\n',
    'cli_auth_credentials_store = "file"\n[features]\nsecret_auth_storage = true\n',
    'cli_auth_credentials_store = "file"\nfeatures.secret_auth_storage = true\n',
  ];

  for (const toml of badConfigs) {
    writeTargetFile(join(sb.codexHome, 'config.toml'), toml);
    await assert.rejects(
      () => vault.switchAccount('a2'),
      err => err instanceof CodexVaultError && err.code === 'unsupported-codex-credential-store',
      `expected unsupported-codex-credential-store for:\n${toml}`,
    );
  }
});

test('C38 app-server daemon guard allows live managed daemon PID and cleans dead stale PID/socket', async t => {
  const sb = makeSandbox(t);
  let alivePids = new Set([42424]);
  const vault = createCodexVault({
    env: sb.env,
    vaultDir: sb.vaultDir,
    codexHome: sb.codexHome,
    lockDir: sb.lockDir,
    isPidAlive: pid => alivePids.has(pid),
  });

  await vault.addAccount({
    alias: 'd1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_d1', email: 'd1@example.com' }));
    },
  });
  await vault.addAccount({
    alias: 'd2',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_d2', email: 'd2@example.com' }));
    },
  });

  const daemonDir = join(sb.codexHome, 'app-server-daemon');
  const controlDir = join(sb.codexHome, 'app-server-control');
  mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  writeTargetFile(join(daemonDir, 'daemon.pid'), '42424\n');
  writeTargetFile(join(controlDir, 'app-server-control.sock'), 'stale-sock');

  // C38: Live managed daemon PID on dedicated CODEX_HOME is NOT rejected with active-codex-daemon
  const liveSwitch = await vault.switchAccount('d2');
  assert.equal(liveSwitch.to.alias, 'd2');

  // Dead PID -> stale files cleaned and switch back succeeds
  alivePids = new Set();
  const res = await vault.switchAccount('d1');
  assert.equal(res.to.alias, 'd1');
  assert.equal(existsSync(join(daemonDir, 'daemon.pid')), false);
  assert.equal(existsSync(join(controlDir, 'app-server-control.sock')), false);
});

test('D3=A active session guard rejects switch and untracked-active-auth protects unknown live token', async t => {
  const sb = makeSandbox(t);
  let busy = false;
  const vault = createCodexVault({
    env: sb.env,
    vaultDir: sb.vaultDir,
    codexHome: sb.codexHome,
    lockDir: sb.lockDir,
    checkActiveSessions: async () => (busy ? { active: true, count: 1, reason: '存在活跃 Codex TUI 会话' } : { active: false, count: 0 }),
  });

  await vault.addAccount({
    alias: 's1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_s1', email: 's1@example.com' }));
    },
  });
  await vault.addAccount({
    alias: 's2',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_s2', email: 's2@example.com' }));
    },
  });

  // Active TUI -> rejected
  busy = true;
  await assert.rejects(
    () => vault.switchAccount('s2'),
    err => err instanceof CodexVaultError && err.code === 'active-codex-session',
  );

  // Even when idle, untracked live auth.json must not be overwritten
  busy = false;
  writeTargetFile(join(sb.codexHome, AUTH_FILE), makeFakeAuth({
    accountId: 'acct_unknown_external',
    email: 'stranger@example.com',
    refreshToken: 'rt_stranger_keep_safe',
  }));
  await assert.rejects(
    () => vault.switchAccount('s2'),
    err => err instanceof CodexVaultError && err.code === 'untracked-active-auth',
  );
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.refresh_token, 'rt_stranger_keep_safe');
});

test('single-binding exclusivity rejects binding same account to two CODEX_HOMEs', async t => {
  const sb = makeSandbox(t);
  const homeA = join(sb.root, 'codex-home-a');
  const homeB = join(sb.root, 'codex-home-b');
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: homeA, lockDir: sb.lockDir });

  await vault.addAccount({
    alias: 'solo',
    codexHome: homeA,
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_solo', email: 'solo@example.com' }));
    },
  });

  await assert.rejects(
    () => vault.switchAccount('solo', { codexHome: homeB }),
    err => err instanceof CodexVaultError && err.code === 'account-already-bound',
  );
});

test('crash recovery never rolls back newer generation across write-back and swap-in interruptions', async t => {
  const sb = makeSandbox(t);
  const storage = new FileVaultStorage({ vaultDir: sb.vaultDir });
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir, storage });

  await vault.addAccount({
    alias: 'alpha',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
        accountId: 'acct_alpha',
        email: 'alpha@example.com',
        refreshToken: 'rt_alpha_v1',
      }));
    },
  });
  await vault.addAccount({
    alias: 'beta',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({
        accountId: 'acct_beta',
        email: 'beta@example.com',
        refreshToken: 'rt_beta_v1',
      }));
    },
  });

  // Case 1: Crash during write-back (live has rotated alpha v2, journal phase=write-back)
  const rotatedV2 = makeFakeAuth({
    accountId: 'acct_alpha',
    email: 'alpha@example.com',
    refreshToken: 'rt_alpha_v2_crash',
    lastRefresh: '2026-11-27T12:00:00.000Z',
  });
  writeTargetFile(join(sb.codexHome, AUTH_FILE), rotatedV2);
  await storage.writeJournalAtomic({
    version: 1,
    phase: 'write-back',
    codexHome: sb.codexHome,
    fromAccountId: 'acct_alpha',
    toAccountId: 'acct_beta',
    startedAt: '2026-11-27T12:00:01.000Z',
  });

  await vault.recoverJournal();
  assert.equal(existsSync(join(sb.vaultDir, 'switch-journal.json')), false);
  const archivedAlpha = JSON.parse((await storage.readAccountAuth('acct_alpha')).toString('utf8'));
  assert.equal(archivedAlpha.tokens.refresh_token, 'rt_alpha_v2_crash', 'write-back crash recovery must preserve rotated live token');
  const liveAfterCase1 = JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE)));
  assert.equal(liveAfterCase1.tokens.refresh_token, 'rt_alpha_v2_crash');

  // Case 2: Crash during swap-in BEFORE live replaced (live still alpha v2)
  await storage.writeJournalAtomic({
    version: 1,
    phase: 'swap-in',
    codexHome: sb.codexHome,
    fromAccountId: 'acct_alpha',
    toAccountId: 'acct_beta',
    startedAt: '2026-11-27T12:05:00.000Z',
  });
  await vault.recoverJournal();
  assert.equal(existsSync(join(sb.vaultDir, 'switch-journal.json')), false);
  let list = await vault.listAccounts();
  assert.equal(list.find(a => a.id === 'acct_alpha').active, true);
  assert.equal(list.find(a => a.id === 'acct_beta').active, false);

  // Case 3: Crash during swap-in AFTER live replaced with beta, BEFORE index updated
  const betaRaw = await storage.readAccountAuth('acct_beta');
  writeTargetFile(join(sb.codexHome, AUTH_FILE), betaRaw.toString('utf8'));
  await storage.writeJournalAtomic({
    version: 1,
    phase: 'swap-in',
    codexHome: sb.codexHome,
    fromAccountId: 'acct_alpha',
    toAccountId: 'acct_beta',
    startedAt: '2026-11-27T12:10:00.000Z',
  });
  await vault.recoverJournal();
  assert.equal(existsSync(join(sb.vaultDir, 'switch-journal.json')), false);
  list = await vault.listAccounts();
  assert.equal(list.find(a => a.id === 'acct_beta').active, true);
  assert.equal(list.find(a => a.id === 'acct_alpha').active, false);
  assert.equal(list.find(a => a.id === 'acct_alpha').generation, 2, 'must never roll back alpha generation');
});

test('security guard rejects loose file permissions and symlinks on auth.json', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });

  await vault.addAccount({
    alias: 'sec1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_sec1', email: 'sec1@example.com' }));
    },
  });
  await vault.addAccount({
    alias: 'sec2',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_sec2', email: 'sec2@example.com' }));
    },
  });

  // Loose 0644 permission on live auth.json -> rejected
  chmodSync(join(sb.codexHome, AUTH_FILE), 0o644);
  await assert.rejects(
    () => vault.switchAccount('sec2'),
    err => err instanceof CodexVaultError && err.code === 'unsafe-file-permissions',
  );

  // Restore 0600, replace with symlink -> rejected
  const outside = join(sb.root, 'outside.json');
  writeTargetFile(outside, makeFakeAuth({ accountId: 'acct_sec1', email: 'sec1@example.com' }));
  rmSync(join(sb.codexHome, AUTH_FILE));
  symlinkSync(outside, join(sb.codexHome, AUTH_FILE));
  await assert.rejects(
    () => vault.switchAccount('sec2'),
    err => err instanceof CodexVaultError && err.code === 'unsafe-symlink',
  );
});

test('removeAccount refuses active account with running session and removes cleanly when idle', async t => {
  const sb = makeSandbox(t);
  let activeSession = false;
  const vault = createCodexVault({
    env: sb.env,
    vaultDir: sb.vaultDir,
    codexHome: sb.codexHome,
    lockDir: sb.lockDir,
    checkActiveSessions: async () => ({ active: activeSession, count: activeSession ? 1 : 0 }),
  });

  await vault.addAccount({
    alias: 'rem1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_rem1', email: 'rem1@example.com' }));
    },
  });

  activeSession = true;
  await assert.rejects(
    () => vault.removeAccount('rem1'),
    err => err instanceof CodexVaultError && err.code === 'active-codex-session',
  );

  activeSession = false;
  const removed = await vault.removeAccount('rem1');
  assert.equal(removed.removed.id, 'acct_rem1');
  assert.equal((await vault.listAccounts()).length, 0);
  assert.equal(existsSync(join(sb.codexHome, AUTH_FILE)), false);
});

test('concurrent cross-process switches serialize cleanly without interleaving or corruption', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });

  await vault.addAccount({
    alias: 'p1',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_p1', email: 'p1@example.com', refreshToken: 'rt_p1' }));
    },
  });
  await vault.addAccount({
    alias: 'p2',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'acct_p2', email: 'p2@example.com', refreshToken: 'rt_p2' }));
    },
  });

  const moduleUrl = new URL('./codex-vault/index.mjs', import.meta.url).href;
  const script = `
    import { createCodexVault } from ${JSON.stringify(moduleUrl)};
    const [vaultDir, codexHome, lockDir, target] = process.argv.slice(1);
    const v = createCodexVault({ vaultDir, codexHome, lockDir, env: process.env });
    await v.switchAccount(target);
  `;

  const runChild = target => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, sb.vaultDir, sb.codexHome, sb.lockDir, target], {
      env: sb.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`exit ${code}: ${stderr}`)));
  });

  await Promise.all([runChild('next'), runChild('next'), runChild('next'), runChild('next')]);
  const list = await vault.listAccounts();
  assert.equal(list.filter(a => a.active).length, 1);
  assert.equal(existsSync(join(sb.vaultDir, 'switch-journal.json')), false);
});
