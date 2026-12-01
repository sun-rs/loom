#!/usr/bin/env node
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGY_ACCOUNT, CLIS, CODEX_MODEL, createSessionManager } from '../index.mjs';
import { accountName, modelFor, normalizedAgyAccount } from '../lib/providers.mjs';
import { absolute, canonical, fail, json, readPrefix, safeCode } from '../lib/system.mjs';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const prompt = phase => `Reply with AGENT-SESSION-ACCEPT-${phase}-OK only. Do not use tools or modify files.`;
const help = `Usage: npm run accept:live -- --space SPACE [--tab TAB] [--cli codex,claude,agy,opencode,kimi]
  [--channel tui,headless] [--agy-data-dir ABS_DIR] [--account-evidence ABS_JSON]
  [--codex-model ${CODEX_MODEL}] [--opencode-model PROVIDER/MODEL] [--kimi-model ALIAS]
Defaults: all five CLIs and both channels. Models and account evidence format are in README.md.
`;

const options = {
  '--cli': 'cli', '--channel': 'channel', '--space': 'space', '--tab': 'tab',
  '--agy-data-dir': 'agyDataDir', '--account-evidence': 'accountEvidence', '--codex-model': 'codexModel',
  '--opencode-model': 'opencodeModel', '--kimi-model': 'kimiModel',
};
const selector = (value, allowed) => {
  const values = value === undefined ? allowed : value.split(',');
  if (!values.length || values.some(item => !allowed.includes(item))) throw fail('invalid-selection');
  return [...new Set(values)];
};

export function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = options[argv[index]];
    const value = argv[index + 1];
    if (!Object.hasOwn(options, argv[index]) || !value || value.startsWith('--') || Object.hasOwn(parsed, key)) {
      throw fail('invalid-arguments');
    }
    parsed[key] = value;
  }
  parsed.clis = selector(parsed.cli, CLIS);
  parsed.channels = selector(parsed.channel, ['tui', 'headless']);
  for (const id of [parsed.space, parsed.tab]) {
    if (id !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(id)) throw fail('invalid-hc-placement');
  }
  if (parsed.channels.includes('tui') && !parsed.space) throw fail('hc-space-required');
  parsed.models = {
    codex: modelFor('codex', parsed.codexModel),
    claude: 'haiku',
    opencode: modelFor('opencode', parsed.opencodeModel ?? 'magpie/deepseek/deepseek-flash'),
    kimi: modelFor('kimi', parsed.kimiModel ?? 'magpie/deepseek/deepseek-flash'),
  };
  if (parsed.agyDataDir) absolute(parsed.agyDataDir, 'AGY data directory');
  if (parsed.accountEvidence) absolute(parsed.accountEvidence, 'account evidence');
  return parsed;
}

export function accountObserver(file, now = Date.now) {
  return async ({ cli, agyDataDir }) => {
    if (!file) return null;
    const evidence = json(await readPrefix(file, 8192, { whole: true }))?.[cli];
    const elapsed = now() - Date.parse(evidence?.observedAt);
    if (!Number.isFinite(elapsed) || elapsed < -5000 || elapsed > 300000) return null;
    if (cli === 'agy' && (!agyDataDir || evidence.dataDir !== agyDataDir)) return null;
    return accountName(evidence.account);
  };
}

async function requireAgyAccount(observeAccount, agyDataDir) {
  if (!agyDataDir) throw fail('agy-data-dir-required');
  const dataDir = await canonical(agyDataDir, 'AGY data directory');
  const account = await observeAccount({ cli: 'agy', agyDataDir: dataDir });
  if (!account) throw fail('agy-account-unconfirmed');
  if (normalizedAgyAccount(account) !== AGY_ACCOUNT) throw fail('agy-account-mismatch');
  return account;
}

function identitySummary(result) {
  return {
    ok: result.ok,
    sessionId: result.checks.sessionId.status,
    cwd: result.checks.cwd.status,
    account: result.checks.account.status,
    accountSource: result.accountSource,
    differences: result.differences,
  };
}

export async function runAcceptance(argv, config = {}) {
  const parsed = parseArgs(argv);
  if (parsed.help) return { help };
  const observeAccount = accountObserver(parsed.accountEvidence, config.now);
  const scratch = await mkdtemp(join(config.scratchRoot ?? packageDir, '.accept-'));
  const startedAt = new Date().toISOString();
  const cases = [];
  let interrupted = false;
  let agyMismatch = false;
  const stop = () => { interrupted = true; };
  if (config.signals) {
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }
  try {
    const manager = createSessionManager({
      closeTimeout: 30000, ...config.manager, observeAccount, stateDir: scratch, agyDataDir: parsed.agyDataDir,
    });
    for (const cli of parsed.clis) {
      for (const channel of parsed.channels) {
        if (interrupted) break;
        const row = { cli, channel, status: 'failed', steps: {} };
        const cwd = join(scratch, `${cli}-${channel}`);
        cases.push(row);
        let live, step = 'preflight';
        try {
          let expectedAccount;
          if (cli === 'agy') {
            if (agyMismatch) throw fail('agy-account-mismatch');
            expectedAccount = await requireAgyAccount(observeAccount, parsed.agyDataDir);
            row.steps.agyProbe = await manager.preflightAgy();
            expectedAccount = await requireAgyAccount(observeAccount, parsed.agyDataDir);
          }
          await mkdir(cwd, { mode: 0o700 });
          step = 'open';
          const opened = live = await manager.open({
            cli, channel, cwd, model: parsed.models[cli], expectedAccount,
            space: parsed.space, tab: parsed.tab, initialPrompt: prompt('OPEN'),
          });
          row.steps.open = { sessionId: opened.sessionId, model: opened.model, cwd: opened.cwd,
            ...(opened.hcAddress ? { hcAddress: opened.hcAddress } : { oarId: opened.oarId }) };
          step = 'openIdentity';
          const openedIdentity = await manager.verifyIdentity(opened);
          row.steps.openIdentity = identitySummary(openedIdentity);
          if (!openedIdentity.ok) throw fail('identity-mismatch');
          if (cli === 'agy' && openedIdentity.checks.account.status === 'mismatch') throw fail('agy-account-mismatch');
          step = 'openReady';
          await manager.readyForClose(opened);
          step = 'gracefulClose';
          row.steps.gracefulClose = await manager.close(opened, { mode: 'graceful' });
          live = undefined;
          if (cli === 'agy') {
            step = 'preflight';
            await requireAgyAccount(observeAccount, parsed.agyDataDir);
          }
          step = 'resume';
          const resumed = live = await manager.resume(opened, { initialPrompt: prompt('RESUME') });
          row.steps.resume = { sessionId: resumed.sessionId,
            ...(resumed.hcAddress ? { hcAddress: resumed.hcAddress } : { oarId: resumed.oarId }) };
          step = 'verifyIdentity';
          const identity = await manager.verifyIdentity(resumed, { sessionId: opened.sessionId, cwd, account: expectedAccount ?? opened.account });
          row.steps.verifyIdentity = identitySummary(identity);
          if (!identity.ok) throw fail('identity-mismatch');
          if (cli === 'agy' && identity.checks.account.status === 'mismatch') throw fail('agy-account-mismatch');
          step = 'resumeReady';
          await manager.readyForClose(resumed);
          step = 'forceClose';
          row.steps.forceClose = await manager.close(resumed, { mode: 'force' });
          live = undefined;
          step = 'processCheck';
          const exited = await Promise.all([manager.checkClosed(opened), manager.checkClosed(resumed)]);
          row.steps.processCheck = { remainingPids: exited.flatMap(item => item.remainingPids) };
          if (row.steps.processCheck.remainingPids.length) throw fail('processes-remain');
          if (row.steps.gracefulClose.forced) {
            step = 'gracefulClose';
            throw fail('graceful-exit-unconfirmed');
          }
          const accounts = [openedIdentity.checks.account.status, identity.checks.account.status];
          if (accounts.includes('mismatch')) {
            step = accounts[0] === 'mismatch' ? 'openIdentity' : 'verifyIdentity';
            throw fail('account-mismatch');
          }
          row.status = accounts.includes('unknown') ? 'unverified' : 'passed';
          if (row.status === 'unverified') row.reason = 'account-unconfirmed';
        } catch (error) {
          row.failedStep = step;
          row.reason = safeCode(error);
          if (row.reason === 'agy-account-mismatch') {
            agyMismatch = true;
            row.status = 'blocked';
          } else if (step === 'preflight' && row.reason.startsWith('agy-')) row.status = 'blocked';
        } finally {
          if (live) {
            try { row.steps.recoveryClose = await manager.close(live, { mode: 'force' }); }
            catch (error) { row.cleanupError = safeCode(error); }
          }
        }
      }
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    // Retain ownership evidence when cleanup is inconclusive.
    if (!cases.some(row => row.cleanupError || row.reason === 'startup-cleanup-failed')) await rm(scratch, { recursive: true, force: true });
  }
  return {
    schemaVersion: 1, startedAt, finishedAt: new Date().toISOString(), interrupted,
    ok: !interrupted && cases.every(row => row.status === 'passed'), cases,
    ...(cases.some(row => row.cleanupError || row.reason === 'startup-cleanup-failed') && { evidenceDir: scratch }),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runAcceptance(process.argv.slice(2), { signals: true });
    process.stdout.write(result.help ?? JSON.stringify(result, null, 2) + '\n');
    process.exitCode = result.help || result.ok ? 0 : 1;
  } catch (error) {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, reason: safeCode(error), cases: [] }) + '\n');
    process.exitCode = 2;
  }
}
