import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { spawn } from '../../fixtures/test-process.mjs';
import {
  CodexVaultError,
  FileVaultStorage,
  assertNotSharedCodexHome,
  codexAccountID,
  codexChatGPTKnown,
  codexName,
  codexOtherWorkspace,
  codexSignInKnown,
  codexTokenWorkspace,
  codexUser,
  codexWho,
  codexWorkspacesApart,
  createAuthMemo,
  createCodexVault,
  dedupeCodexLogins,
  fileHolds,
  nameAlike,
  nextAccountOnForget,
  parseCodexAuth,
  pickNextAccountInOrder,
  readCodexStoreSetting,
  resolveCodexHome,
  sameCodexLogin,
  sameRefreshToken,
  sortCodexAccounts,
  staleCodexModelsCache,
  writeChangedAtomicSecure,
} from './codex-vault/index.mjs';

test('D1=B: isolated HOME still refuses the system user shared Codex home', t => {
  const { fakeHome } = makeSandbox(t);
  const target = join(userInfo().homedir, '.codex', 'nested');
  const originalHome = process.env.HOME;
  t.after(() => { if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome; });
  process.env.HOME = fakeHome;
  assert.throws(() => assertNotSharedCodexHome(target), { code: 'shared-codex-home-forbidden' });
});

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

test('invariant [persistence] verified switch journal survives until daemon confirmation', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env });
  for (const accountId of ['alpha', 'beta']) {
    await vault.addAccount({ alias: accountId, runOfficialLogin: async ({ codexHome }) =>
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId })) });
  }
  const result = await vault.switchAccount('beta', { requireDaemonVerification: true });
  assert.equal((await vault.storage.readJournal()).phase, 'verify-daemon');
  assert.equal((await vault.recoverJournal()).pending, true);
  await assert.rejects(vault.switchAccount('alpha', { requireDaemonVerification: true }), { code: 'switch-awaiting-verification' });
  await vault.confirmDaemonSwitch(result.switchId, 'beta');
  assert.equal(await vault.storage.readJournal(), null);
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

// ============================================================================
// Ported Magpie Go unit tests (C39 + C41 Batch 3 @ 3b7a657)
// ============================================================================

test('[magpie account_test.go:TestAccountsAreProviders] codexAccountID prefers tokens.account_id and falls back to id_token chatgpt_account_id', () => {
  const withDirect = {
    tokens: {
      account_id: 'ws-direct',
      id_token: makeJwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'ws-claim' } }),
    },
  };
  assert.equal(codexAccountID(withDirect), 'ws-direct');

  const withFallback = {
    tokens: {
      id_token: makeJwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'ws-claim' } }),
    },
  };
  assert.equal(codexAccountID(withFallback), 'ws-claim');
  assert.equal(codexAccountID({ tokens: {} }), '');
});

test('[magpie account_test.go:TestCodexSignInPlan] parseCodexAuth extracts chatgpt_plan_type and rejects missing/apikey auth', () => {
  const raw = makeFakeAuth({ accountId: 'acct_plan_pro', email: 'me@example.com', plan: 'pro' });
  const parsed = parseCodexAuth(raw);
  assert.equal(parsed.plan, 'pro');

  assert.throws(
    () => parseCodexAuth(JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake', tokens: { account_id: 'acct_1', access_token: 'x' } })),
    err => err instanceof CodexVaultError && err.code === 'invalid-auth-payload',
  );
  assert.throws(
    () => parseCodexAuth(''),
    err => err instanceof CodexVaultError && err.code === 'invalid-auth-payload',
  );
});

test('[magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] sameRefreshToken matches exact refresh_token and rejects mismatch or malformed JSON', () => {
  const raw = makeFakeAuth({ accountId: 'acct_rt', refreshToken: 'r-work' });
  assert.equal(sameRefreshToken(raw, 'r-work'), true);
  assert.equal(sameRefreshToken(Buffer.from(raw, 'utf8'), 'r-work'), true);
  assert.equal(sameRefreshToken(raw, 'r-other'), false);
  assert.equal(sameRefreshToken(raw, ''), false);
  assert.equal(sameRefreshToken('{cut off', 'r-work'), false);
});

test('[magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] writeLiveAuthIfRefreshMatches refuses overwrite when live refresh_token rotated or switched', async t => {
  const sb = makeSandbox(t);
  const storage = new FileVaultStorage({ vaultDir: sb.vaultDir });
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });
  const liveOther = makeFakeAuth({ accountId: 'acct_me', email: 'me@example.com', refreshToken: 'r-me' });
  writeTargetFile(join(sb.codexHome, AUTH_FILE), liveOther);

  const staleRefresh = makeFakeAuth({ accountId: 'acct_work', email: 'work@example.com', refreshToken: 'r-work-2' });
  const res = await storage.writeLiveAuthIfRefreshMatches(sb.codexHome, 'r-work', Buffer.from(staleRefresh, 'utf8'));
  assert.equal(res.written, false);
  assert.equal(res.reason, 'refresh-token-changed');
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.refresh_token, 'r-me');
});

test('[magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] writeLiveAuthIfRefreshMatches writes atomically when live refresh_token still matches', async t => {
  const sb = makeSandbox(t);
  const storage = new FileVaultStorage({ vaultDir: sb.vaultDir });
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });
  const liveInitial = makeFakeAuth({ accountId: 'acct_work', email: 'work@example.com', refreshToken: 'r-work' });
  writeTargetFile(join(sb.codexHome, AUTH_FILE), liveInitial);

  const rotated = makeFakeAuth({ accountId: 'acct_work', email: 'work@example.com', refreshToken: 'r-work-2' });
  const res = await storage.writeLiveAuthIfRefreshMatches(sb.codexHome, 'r-work', Buffer.from(rotated, 'utf8'));
  assert.equal(res.written, true);
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.refresh_token, 'r-work-2');
  assert.equal(statSync(join(sb.codexHome, AUTH_FILE)).mode & 0o777, 0o600);
});

test('[magpie codex_who_memo_test.go:TestCodexWhoKeptByBytes] codexWho parses email and workspace from auth bytes and returns empty on malformed JSON', () => {
  const a = makeFakeAuth({ accountId: 'ws-a', email: 'a@example.com' });
  const b = makeFakeAuth({ accountId: 'ws-b', email: 'b@example.com' });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(codexWho(a), { email: 'a@example.com', workspace: 'ws-a' });
    assert.deepEqual(codexWho(Buffer.from(b, 'utf8')), { email: 'b@example.com', workspace: 'ws-b' });
    assert.deepEqual(codexWho('{'), { email: '', workspace: '' });
  }
});

test('[magpie codex_who_memo_test.go:TestAuthMemoBounded] createAuthMemo bounds cache to authMemoMax and recomputes evicted keys', () => {
  const memo = createAuthMemo(64);
  for (let i = 0; i < 3 * 64; i++) {
    const val = memo.of(`key-${i}`, () => i);
    assert.equal(val, i);
    assert.ok(memo.size() <= 64);
  }
  assert.equal(memo.of('fresh-key', () => -1), -1);
});

test('[magpie logins_test.go:TestCodexLogins] codexUser formats personal vs workspace plans (team/business/enterprise/edu)', () => {
  assert.equal(codexUser({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }), 'me@example.com');
  assert.equal(codexUser({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'team' } }), 'me@example.com · Team');
  assert.equal(codexUser({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'business' } }), 'me@example.com · Business');
  assert.equal(codexUser({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'enterprise' } }), 'me@example.com · Enterprise');
  assert.equal(codexUser({ email: 'me@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'edu' } }), 'me@example.com · Edu');
  assert.equal(codexUser({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'team' } }), '');
});

test('[magpie logins_test.go:TestCodexLogins] sameCodexLogin matches by email+workspace case-insensitively and separates different workspaces', () => {
  const a1 = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-one', email: 'me@example.com', plan: 'team' }) };
  const a1Upper = { user: 'ME@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-one', email: 'ME@example.com', plan: 'team' }) };
  const a2 = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-two', email: 'me@example.com', plan: 'team' }) };

  assert.equal(sameCodexLogin(a1, a1Upper), true);
  assert.equal(sameCodexLogin(a1, a2), false);
  assert.equal(sameCodexLogin({ user: 'me@example.com' }, { user: 'ME@example.com' }), true);
});

test('[magpie logins_test.go:TestCodexDuplicateLoginsCollapse] dedupeCodexLogins collapses duplicates keeping latest seen and preserving on/first/order', () => {
  const auth = makeFakeAuth({ accountId: 'ws-1', email: 'me@example.com', plan: 'plus' });
  const earlier = '2026-11-27T09:00:00.000Z';
  const later = '2026-11-27T10:00:00.000Z';
  const deduped = dedupeCodexLogins([
    { user: 'me@example.com', plan: 'plus', seen: earlier, on: true, first: true, order: 2, auth },
    { user: 'me@example.com', plan: 'plus', seen: later, on: false, first: false, order: 0, auth },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].seen, later);
  assert.equal(deduped[0].on, true);
  assert.equal(deduped[0].first, true);
  assert.equal(deduped[0].order, 2);
});

test('[magpie logins_test.go:TestCodexDuplicateLoginsCollapse] dedupeCodexLogins handles reverse order identically', () => {
  const auth = makeFakeAuth({ accountId: 'ws-1', email: 'me@example.com', plan: 'plus' });
  const earlier = '2026-11-27T09:00:00.000Z';
  const later = '2026-11-27T10:00:00.000Z';
  const deduped = dedupeCodexLogins([
    { user: 'me@example.com', plan: 'plus', seen: later, on: false, first: false, order: 0, auth },
    { user: 'me@example.com', plan: 'plus', seen: earlier, on: true, first: true, order: 3, auth },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].seen, later);
  assert.equal(deduped[0].on, true);
  assert.equal(deduped[0].first, true);
  assert.equal(deduped[0].order, 3);
});

test('[magpie codex_workspaces_test.go:TestCodexWorkspacesOfOneEmail] codexName disambiguates two Team seats of one email by workspace ID', () => {
  const wsOne = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-one-123456', email: 'me@example.com', plan: 'team' }) };
  const wsTwo = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-two-abcdef', email: 'me@example.com', plan: 'team' }) };

  const firstName = codexName([], wsOne);
  assert.equal(firstName, 'me@example.com · Team');
  const secondName = codexName([{ ...wsOne, user: firstName }], wsTwo);
  assert.equal(secondName, 'me@example.com · Team · ws-two-a');
  assert.notEqual(firstName.toLowerCase(), secondName.toLowerCase());
});

test('[magpie codex_workspaces_test.go:TestCodexWorkspacesSavedAlike] nameAlike assigns distinct names to previously colliding workspace logins', () => {
  const list = [
    { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-one', email: 'me@example.com', plan: 'team' }) },
    { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-two', email: 'me@example.com', plan: 'team' }) },
  ];
  const renamed = nameAlike(list);
  assert.equal(renamed.length, 2);
  assert.equal(renamed[0].user, 'me@example.com · Team');
  assert.equal(renamed[1].user, 'me@example.com · Team · ws-two');
});

test('[magpie codex_workspaces_test.go:TestCodexWorkspaceSessionIdentities] codexName preserves previously assigned disambiguated name on re-upsert', () => {
  const wsOne = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-one', email: 'me@example.com', plan: 'team' }) };
  const wsTwoSaved = { user: 'me@example.com · Team · ws-two', auth: makeFakeAuth({ accountId: 'ws-two', email: 'me@example.com', plan: 'team' }) };
  const wsTwoIncoming = { user: 'me@example.com · Team', auth: makeFakeAuth({ accountId: 'ws-two', email: 'me@example.com', plan: 'team', refreshToken: 'r-two-v2' }) };

  const kept = codexName([wsOne, wsTwoSaved], wsTwoIncoming);
  assert.equal(kept, 'me@example.com · Team · ws-two');
});

test('[magpie codex_workspaces_test.go:TestCodexWorkspacesOfOneEmail] vault archives and switches two workspaces of same email independently without overwriting', async t => {
  const sb = makeSandbox(t);
  const vault = createCodexVault({ env: sb.env, vaultDir: sb.vaultDir, codexHome: sb.codexHome, lockDir: sb.lockDir });

  const add1 = await vault.addAccount({
    alias: 'team-one',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'ws-one', email: 'me@example.com', plan: 'team', refreshToken: 'r-one' }));
    },
  });
  const add2 = await vault.addAccount({
    alias: 'team-two',
    runOfficialLogin: async ({ codexHome }) => {
      writeTargetFile(join(codexHome, AUTH_FILE), makeFakeAuth({ accountId: 'ws-two', email: 'me@example.com', plan: 'team', refreshToken: 'r-two' }));
    },
  });

  assert.equal(add1.account.id, 'ws-one');
  assert.equal(add2.account.id, 'ws-two');
  assert.equal((await vault.listAccounts()).length, 2);

  await vault.switchAccount('team-two');
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.account_id, 'ws-two');

  // Removing inactive workspace one must leave workspace two signed in
  await vault.removeAccount('team-one');
  assert.equal(existsSync(join(sb.codexHome, AUTH_FILE)), true);
  assert.equal(JSON.parse(readTargetFile(join(sb.codexHome, AUTH_FILE))).tokens.account_id, 'ws-two');
});

test('[magpie codex_workspace_switch_test.go:TestCodexAppWorkspaceSwitchReadsEachWorkspace] codexWorkspacesApart detects different workspaces sharing one refresh_token', () => {
  const personal = makeFakeAuth({ accountId: 'ws-personal', email: 'jd@example.com', plan: 'prolite', refreshToken: 'r-jd' });
  const team = makeFakeAuth({ accountId: 'ws-team', email: 'jd@example.com', plan: 'team', refreshToken: 'r-jd' });
  const personalAgain = makeFakeAuth({ accountId: 'ws-personal', email: 'jd@example.com', plan: 'prolite', refreshToken: 'r-jd' });

  assert.equal(codexWorkspacesApart(personal, team), true);
  assert.equal(codexWorkspacesApart(personal, personalAgain), false);
  assert.equal(codexWorkspacesApart('{bad', team), false);
});

test('[magpie codex_workspace_switch_test.go:TestCodexAppWorkspaceSwitchReadsEachWorkspace] codexTokenWorkspace and codexOtherWorkspace detect access_token routed to another workspace', () => {
  const accessForTeam = makeJwt({
    exp: Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000),
    'https://api.openai.com/auth': { chatgpt_account_id: 'ws-team', chatgpt_plan_type: 'team' },
  });
  assert.equal(codexTokenWorkspace(accessForTeam), 'ws-team');

  const savedPersonal = makeFakeAuth({ accountId: 'ws-personal', email: 'jd@example.com', plan: 'prolite', refreshToken: 'r-jd' });
  const heldTeam = makeFakeAuth({ accountId: 'ws-team', email: 'jd@example.com', plan: 'team', refreshToken: 'r-jd', accessToken: accessForTeam });
  assert.equal(codexOtherWorkspace(savedPersonal, heldTeam), true);
  assert.equal(codexOtherWorkspace(savedPersonal, savedPersonal), false);
});

test('[magpie logins_unchanged_test.go:TestWritePrivateSameBytesLeavesFile] fileHolds and writeChangedAtomicSecure leave unchanged 0600 file mtime intact', async t => {
  const sb = makeSandbox(t);
  const filePath = join(sb.root, 'unchanged.json');
  const bytes = Buffer.from('{}\n', 'utf8');
  const first = await writeChangedAtomicSecure(filePath, bytes, { mode: 0o600 });
  assert.equal(first.written, true);

  const oldTime = new Date(Date.now() - 3600_000);
  utimesSync(filePath, oldTime, oldTime);
  const mtimeBefore = statSync(filePath).mtimeMs;

  assert.equal(await fileHolds(filePath, bytes, 0o600), true);
  const second = await writeChangedAtomicSecure(filePath, bytes, { mode: 0o600 });
  assert.equal(second.written, false);
  assert.equal(statSync(filePath).mtimeMs, mtimeBefore);
});

test('[magpie logins_unchanged_test.go:TestUnchangedLoginsSaveKeepsFileAndParse] writeChangedAtomicSecure writes when content or mode differs', async t => {
  const sb = makeSandbox(t);
  const filePath = join(sb.root, 'changed.json');
  await writeChangedAtomicSecure(filePath, '{}\n', { mode: 0o600 });
  const res = await writeChangedAtomicSecure(filePath, '{"a":1}\n', { mode: 0o600 });
  assert.equal(res.written, true);
  assert.equal(readTargetFile(filePath), '{"a":1}\n');
});

test('[magpie codex_store_test.go:TestCodexStoreNotReadIsLeftAlone] readCodexStoreSetting parses file/keyring/auto/ephemeral and rejects unknown or malformed TOML', async t => {
  const sb = makeSandbox(t);
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });

  // No config.toml -> default file
  const def = await readCodexStoreSetting(sb.codexHome);
  assert.equal(def.mode, 'file');
  assert.equal(def.secrets, false);

  writeTargetFile(join(sb.codexHome, 'config.toml'), 'cli_auth_credentials_store = "ephemeral"\n');
  assert.equal((await readCodexStoreSetting(sb.codexHome)).mode, 'ephemeral');

  writeTargetFile(join(sb.codexHome, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n[features]\nsecret_auth_storage = true\n');
  const enc = await readCodexStoreSetting(sb.codexHome);
  assert.equal(enc.mode, 'keyring');
  assert.equal(enc.secrets, true);

  writeTargetFile(join(sb.codexHome, 'config.toml'), 'cli_auth_credentials_store = "bogus"\n');
  await assert.rejects(
    () => readCodexStoreSetting(sb.codexHome),
    err => err instanceof CodexVaultError && err.code === 'unsupported-codex-credential-store',
  );
});

test('[magpie codex_store_test.go:TestCodexSignInKnown] codexSignInKnown distinguishes signed-in, mid-rewrite empty/truncated JSON (known=false), logged-out (known=true), and unsupported stores', async t => {
  const sb = makeSandbox(t);
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });
  const authPath = join(sb.codexHome, AUTH_FILE);
  const whole = makeFakeAuth({ accountId: 'acct_known', email: 'me@example.com' });

  writeTargetFile(authPath, whole);
  let res = await codexSignInKnown(sb.codexHome);
  assert.equal(res.ok, true);
  assert.equal(res.known, true);

  // Mid-rewrite empty or truncated JSON -> ok=false, known=false
  for (const mid of ['', whole.slice(0, Math.floor(whole.length / 2))]) {
    writeTargetFile(authPath, mid);
    res = await codexSignInKnown(sb.codexHome);
    assert.equal(res.ok, false);
    assert.equal(res.known, false);
  }

  // Logged out (ENOENT) -> ok=false, known=true
  rmSync(authPath);
  res = await codexSignInKnown(sb.codexHome);
  assert.equal(res.ok, false);
  assert.equal(res.known, true);

  // Ephemeral store -> ok=false, known=true
  writeTargetFile(join(sb.codexHome, 'config.toml'), 'cli_auth_credentials_store = "ephemeral"\n');
  res = await codexSignInKnown(sb.codexHome);
  assert.equal(res.ok, false);
  assert.equal(res.known, true);
});

test('[magpie agent/codex_signin_gone_test.go:TestCodexGoneSignInIsNoChatGPT] codexChatGPTKnown handles forced_login_method=api, apikey mode, mid-rewrite JSON, and valid OAuth', async t => {
  const sb = makeSandbox(t);
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });
  const authPath = join(sb.codexHome, AUTH_FILE);
  const configPath = join(sb.codexHome, 'config.toml');

  writeTargetFile(authPath, makeFakeAuth({ accountId: 'acct_oauth', email: 'me@example.com' }));
  assert.deepEqual(await codexChatGPTKnown(sb.codexHome), { signedIn: true, known: true });

  // forced_login_method = "api"
  writeTargetFile(configPath, 'forced_login_method = "api"\n');
  assert.deepEqual(await codexChatGPTKnown(sb.codexHome), { signedIn: false, known: true });
  rmSync(configPath);

  // apikey mode
  writeTargetFile(authPath, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake' }));
  assert.deepEqual(await codexChatGPTKnown(sb.codexHome), { signedIn: false, known: true });

  // mid-rewrite truncated
  writeTargetFile(authPath, '{cut off');
  assert.deepEqual(await codexChatGPTKnown(sb.codexHome), { signedIn: false, known: false });
});

test('[magpie agent/codex.go:codexStaleCache] staleCodexModelsCache sets fetched_at to 1970-01-01T00:00:00Z preserving models and skips matching etag or already-aged cache', async t => {
  const sb = makeSandbox(t);
  mkdirSync(sb.codexHome, { recursive: true, mode: 0o700 });
  const cachePath = join(sb.codexHome, 'models_cache.json');
  writeTargetFile(cachePath, JSON.stringify({
    fetched_at: '2026-11-27T10:00:00Z',
    etag: 'v1-tag',
    models: [{ slug: 'gpt-5.4' }],
  }));

  // Matching tag -> no-op
  const skipped = await staleCodexModelsCache(sb.codexHome, { tag: 'v1-tag' });
  assert.equal(skipped.staled, false);
  assert.equal(JSON.parse(readTargetFile(cachePath)).fetched_at, '2026-11-27T10:00:00Z');

  // Non-matching tag -> epoch
  const aged = await staleCodexModelsCache(sb.codexHome, { tag: 'v2-tag' });
  assert.equal(aged.staled, true);
  const parsed = JSON.parse(readTargetFile(cachePath));
  assert.equal(parsed.fetched_at, '1970-01-01T00:00:00Z');
  assert.deepEqual(parsed.models, [{ slug: 'gpt-5.4' }]);

  // Already aged -> no-op
  const alreadyAged = await staleCodexModelsCache(sb.codexHome);
  assert.equal(alreadyAged.staled, false);
});

test('[magpie logins_test.go:TestCodexLogins] sortCodexAccounts orders by explicit order ascending then case-insensitive label', () => {
  const sorted = sortCodexAccounts([
    { id: 'c', alias: 'zulu', order: 0 },
    { id: 'b', alias: 'beta', order: 2 },
    { id: 'a', alias: 'Alpha', order: 0 },
    { id: 'd', alias: 'delta', order: 1 },
  ]);
  assert.deepEqual(sorted.map(a => a.id), ['d', 'b', 'a', 'c']);
});

test('[magpie switch_next_test.go:TestNextInOrder] pickNextAccountInOrder wraps circularly from active account and picks first with room', () => {
  const now = Date.parse('2026-11-27T10:00:00.000Z');
  const resetsAt = now + 3600_000;
  const accounts = [
    { id: 'a0', alias: 'zero', active: false },
    { id: 'a1', alias: 'one', active: true },
    { id: 'a2', alias: 'two', active: false },
  ];
  // Circular order after a1 is [a2, a0]
  const firstWithRoom = pickNextAccountInOrder(accounts, {
    currentAccountId: 'a1',
    thresholdPercent: 98,
    now,
    usageByAccount: {
      a2: { windows: [{ usedPercent: 10, resetsAt }] },
      a0: { windows: [{ usedPercent: 10, resetsAt }] },
    },
  });
  assert.equal(firstWithRoom.account.id, 'a2');
  assert.equal(firstWithRoom.over, false);

  // First spent, second (wrapped a0) has room
  const secondWithRoom = pickNextAccountInOrder(accounts, {
    currentAccountId: 'a1',
    thresholdPercent: 98,
    now,
    usageByAccount: {
      a2: { windows: [{ usedPercent: 99, resetsAt }] },
      a0: { windows: [{ usedPercent: 10, resetsAt }] },
    },
  });
  assert.equal(secondWithRoom.account.id, 'a0');
  assert.equal(secondWithRoom.over, false);
});

test('[magpie switch_next_test.go:TestNextInOrder] pickNextAccountInOrder picks account with most roomLeft when all are past threshold', () => {
  const now = Date.parse('2026-11-27T10:00:00.000Z');
  const resetsAt = now + 3600_000;
  const accounts = [
    { id: 'a0', active: false },
    { id: 'a1', active: true },
    { id: 'a2', active: false },
  ];
  const res = pickNextAccountInOrder(accounts, {
    currentAccountId: 'a1',
    thresholdPercent: 98,
    now,
    usageByAccount: {
      a2: { windows: [{ usedPercent: 99.5, resetsAt }] },
      a0: { windows: [{ usedPercent: 98.5, resetsAt }] },
    },
  });
  assert.equal(res.account.id, 'a0');
  assert.equal(res.over, true);
});

test('[magpie switch_next_test.go:TestNextTakesAccountsThatAreOff] pickNextAccountInOrder skips lapsed and other-home-bound accounts and errors when no usage known', () => {
  const now = Date.parse('2026-11-27T10:00:00.000Z');
  const accounts = [
    { id: 'a0', active: true, boundCodexHome: '/home/a' },
    { id: 'a1', active: false, lapsed: 'expired' },
    { id: 'a2', active: false, boundCodexHome: '/home/other' },
    { id: 'a3', active: false, boundCodexHome: null },
  ];
  assert.throws(
    () => pickNextAccountInOrder(accounts, {
      currentAccountId: 'a0',
      targetCodexHome: '/home/a',
      now,
      usageByAccount: {},
    }),
    err => err instanceof CodexVaultError && err.code === 'no-switch-target',
  );
  const manual = pickNextAccountInOrder(accounts, {
    currentAccountId: 'a0',
    targetCodexHome: '/home/a',
  });
  assert.equal(manual.account.id, 'a3');
});

test('[magpie logins_test.go:TestCodexLogins] nextAccountOnForget selects next switchable account when forgetting active account', () => {
  const accounts = [
    { id: 'a1', active: true, boundCodexHome: '/home/x' },
    { id: 'a2', active: false, lapsed: 'expired' },
    { id: 'a3', active: false, boundCodexHome: null },
  ];
  const next = nextAccountOnForget(accounts, 'a1', '/home/x');
  assert.equal(next?.id, 'a3');
  assert.equal(nextAccountOnForget(accounts, 'a3', '/home/x'), null);
});
