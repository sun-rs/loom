#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AGY_ACCOUNT, CODEX_MODEL } from '../lib/agent-session/lib/providers.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { projectSessions } from '../cli/project.mjs';
import { hostDirectory } from '../daemon/host-control.mjs';
import { inspectProcess, processTable } from '../daemon/processes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const executable = join(root, 'bin/loom');
const exec = promisify(execFile);
const roleSpecs = { agy: ['leader', 'gemini-4-neon'], codex: ['auditor', CODEX_MODEL] };
const addr = /^(?:oar|loom)-[a-f0-9-]{36}$/;
const agyRef = `agy-${AGY_ACCOUNT}`;
const fail = code => Object.assign(new Error(code), { code });

async function until(read, code, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(350);
  } while (Date.now() < deadline);
  throw fail(code);
}

async function run(project, args) {
  const env = { ...process.env };
  for (const key of ['LOOM_ADDR', 'LOOM_ROLE', 'LOOM_BIN', 'LOOM_CAPABILITY', 'LOOM_RELEASE_ID', 'LOOM_SKILL_ROOT']) delete env[key];
  Object.assign(env, { LOOM_PROJECT: project, LOOM_EXTERNAL_SUPER: '1', LOOM_HERDR_LAYOUT: '0', LOOM_DESKTOP_NOTIFY: '0',
    LOOM_ACCOUNTS_FILE: join(dirname(project), 'accounts.json'), LOOM_GLOBAL_DIR: join(dirname(project), 'global'),
    LOOM_WORKER_TMP: dirname(project), XDG_STATE_HOME: join(dirname(project), 'state'), TMPDIR: dirname(project) });
  const argv = [...args, '--project', project];
  try {
    const { stdout } = await exec(executable, argv, { cwd: project, env, timeout: 500_000 });
    return JSON.parse(stdout);
  } catch (error) {
    let code;
    try { code = JSON.parse(error.stdout)?.error?.code ?? JSON.parse(error.stdout)?.rotation?.code; } catch { /* Child output stays private. */ }
    throw Object.assign(fail(typeof code === 'string' && /^[a-z-]{1,80}$/.test(code) ? code : 'loom-command-failed'),
      { step: args.slice(0, args[0] === 'admin' ? 3 : 2).join(' '), exit: Number.isInteger(error.code) ? error.code : undefined,
        diagnostic: args[0] === 'admin' ? [error.stdout, error.stderr].flatMap(value => (value ?? '').split('\n'))
          .filter(line => line.trim() && !/[@]|token|secret|password/i.test(line)).slice(0, 4) : undefined });
  }
}

async function verifyAgy(file, accountsEnv = {}) {
  let dataDir;
  if (file) {
    const evidence = JSON.parse(await readFile(file, 'utf8')).agy;
    const elapsed = Date.now() - Date.parse(evidence?.observedAt);
    if (evidence?.account !== AGY_ACCOUNT || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 300_000) {
      throw fail('agy-account-evidence-invalid');
    }
    dataDir = evidence.dataDir;
  } else {
    const { activeProfiles, profiles } = resolveAccounts({}, accountsEnv);
    if (activeProfiles.agy !== agyRef) throw fail('agy-account-evidence-required');
    dataDir = profiles.find(profile => profile.cli === 'agy' && profile.accountRef === agyRef)?.configDir;
  }
  if (typeof dataDir !== 'string' || await realpath(dataDir) !== dataDir || !(await lstat(dataDir)).isDirectory()) {
    throw fail('agy-account-evidence-invalid');
  }
  return dataDir;
}

async function provision(agyDir) {
  const temporary = await mkdtemp('/private/tmp/lr-');
  const project = join(temporary, 'p');
  try {
    await mkdir(join(project, '.project'), { mode: 0o700, recursive: true });
    await writeFile(join(project, '.project/policy.json'), JSON.stringify({ accounts: {
      ...(agyDir && { profiles: [{ cli: 'agy', configDir: agyDir, accountRef: 'drill-agy',
        models: [roleSpecs.agy[1]], authAccount: AGY_ACCOUNT }] }),
    } }), { mode: 0o600 });
    return project;
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}

async function processes(project, only) {
  const path = join(project, '.project/loomd/sessions');
  const names = await readdir(path).catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
  const table = await processTable();
  const roots = new Set();
  for (const name of names) {
    const address = name.replace(/\.json$/, '');
    if (!addr.test(address) || only && address !== only) continue;
    const { host } = await sessionJob(project, address);
    if (!host) continue;
    const owner = host.identity ?? JSON.parse(await readFile(join(hostDirectory(project, address, host.incarnation), 'owner.json'), 'utf8')
      .catch(error => { if (error.code !== 'ENOENT') throw error; return 'null'; }))?.identity;
    if (owner && await inspectProcess(owner) === 'alive') roots.add(owner.pid);
  }
  for (const [pid, row] of table) {
    for (let parent = row.ppid; parent > 1; parent = table.get(parent)?.ppid) {
      if (roots.has(parent)) { roots.add(pid); break; }
    }
  }
  return [...roots].map(pid => table.get(pid)).filter(Boolean);
}

async function sessionJob(project, address) {
  if (!addr.test(address)) throw fail('invalid-session-address');
  return JSON.parse(await readFile(join(project, '.project/loomd/sessions', address + '.json'), 'utf8'));
}

async function sessionIdentity(project, address) {
  const { row } = await sessionJob(project, address);
  const roster = JSON.parse(await readFile(join(project, '.project/loomd/lifecycle-roster.json'), 'utf8'));
  const active = Object.values(roster.records).find(record => record.session.launchId.startsWith(address + ':'));
  return { ...row, sessionId: active?.session.sessionId };
}

export async function drill(clis, { accountEvidence, accountsEnv, call = run, create = provision,
  account = file => verifyAgy(file, accountsEnv),
  observe = processes, readSession = sessionIdentity, exited = async identities => {
    await until(async () => (await Promise.all(identities.map(inspectProcess))).every(state => state === 'dead'),
      'rotation-process-still-running', 15_000);
  }, sessions = project => projectSessions(project), remove = project => rm(dirname(project), { recursive: true, force: true }), report = console.log } = {}) {
  const agyDir = clis.includes('agy') ? await account(accountEvidence) : undefined;
  const project = await create(agyDir);
  const loom = (...args) => call(project, args);
  const roleSnapshot = async address => (await loom('status', '--section', 'roles', '--json')).roles.find(row => row.addr === address);
  const retained = [];
  let daemon;
  try {
    daemon = await loom('admin', 'daemon', 'start').catch(async error => {
      const log = await readFile(join(project, '.project/loomd.log'), 'utf8').catch(() => '');
      const matched = log.split('\n').filter(line => line.trim() && !/[@]|token|secret|password/i.test(line));
      if (matched.length) report(JSON.stringify({ daemonStartErrors: matched.slice(0, 3) }));
      throw error;
    });
    if (!daemon.running) throw fail('daemon-start-unconfirmed');
    for (const cli of clis) {
      const [role, model] = roleSpecs[cli];
      const { session: old } = await loom('role', 'spawn', role, '--cwd', project, '--mode', 'headless',
        '--cli', cli, '--model', model, '--effort', 'low', 'Reply ROTATION-READY. Do not use tools or modify files.');
      if (!addr.test(old?.addr) || !old.sessionId || old.cli !== cli || old.model !== model) throw fail('predecessor-mismatch');
      const known = await observe(project, old.addr);
      if (!known.length) throw fail('predecessor-process-unverified');
      retained.push(...known);
      await until(async () => {
        const state = await loom('role', 'show', old.addr, '--json');
        return ['idle', 'done'].includes(state.state) && state.deliveries.some(item => ['answered', 'delivered'].includes(item.deliveryStatus));
      }, 'predecessor-not-ready');
      const predecessorAuth = cli === 'agy' ? (await roleSnapshot(old.addr))?.agyAuth : undefined;
      if (cli === 'agy' && predecessorAuth !== 'verified') throw fail('predecessor-account-unverified');
      const { rotation } = await loom('role', 'rotate', role);
      const current = await loom('role', 'show', role, '--json');
      const oldState = await loom('role', 'show', old.addr, '--json');
      if (rotation?.action !== 'rotated' || !addr.test(rotation.addr) || rotation.addr === old.addr || current.addr !== rotation.addr ||
          oldState.state !== 'exited') throw fail('rotation-unconfirmed');
      const snapshot = cli === 'agy' ? await roleSnapshot(rotation.addr) : undefined;
      const next = await readSession(project, rotation.addr);
      if (!next?.sessionId || next.sessionId === old.sessionId || next.cli !== cli || next.model !== model ||
          next.cwd !== old.cwd || next.effort !== old.effort || cli === 'agy' && snapshot?.agyAuth !== 'verified') {
        throw fail('successor-identity-mismatch');
      }
      const successorProcesses = await observe(project, next.addr);
      if (!successorProcesses.length) throw fail('successor-process-unverified');
      retained.push(...successorProcesses);
      await exited(known);
      await loom('role', 'stop', next.addr);
      await exited(successorProcesses);
      report(JSON.stringify({ cli, role, model, action: 'rotated', rotation, predecessor: old.addr, successor: next.addr,
        ...(predecessorAuth && { agyAccount: AGY_ACCOUNT, agyConfigDir: agyDir, predecessorAuth, successorAuth: snapshot.agyAuth }),
        predecessorSession: old.sessionId, successorSession: next.sessionId, predecessorExited: true, remainingPids: 0 }));
    }
  } finally {
    // Close any session whose spawn succeeded before an assertion or rotation failed.
    let cleanupError;
    try {
      const status = await loom('admin', 'daemon', 'status');
      if (status.running) {
        retained.push(...await observe(project));
        for (const row of (await sessions(project)).filter(row => addr.test(row.addr) && row.endedAt === null)) {
          await loom('role', 'stop', row.addr);
        }
      }
    } catch (error) { cleanupError = error; }
    try {
      const stopped = await loom('admin', 'daemon', 'stop');
      if (stopped.running !== false) throw fail('daemon-stop-unconfirmed');
      await exited(retained);
      if (cleanupError) throw cleanupError;
      await remove(project);
      report(JSON.stringify({ daemonStopped: true, daemonPid: stopped.pid ?? daemon?.pid, removed: dirname(project), remainingPids: 0 }));
    } catch (error) {
      report(JSON.stringify({ cleanupPending: project }));
      throw error;
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { cli: { type: 'string' }, 'account-evidence': { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('Usage: bin/loom-node scripts/drill-rotation-live.mjs [--cli agy|codex] [--account-evidence ABS_JSON]');
  } else {
    const clis = values.cli ? [values.cli] : ['agy', 'codex'];
    if (clis.some(cli => !Object.hasOwn(roleSpecs, cli))) throw fail('invalid-provider');
    try { await drill(clis, { accountEvidence: values['account-evidence'] }); }
    catch (error) { console.error(JSON.stringify({ drill: 'incomplete', code: error.code ?? 'unexpected', step: error.step, exit: error.exit, diagnostic: error.diagnostic })); process.exitCode = 1; }
  }
}
