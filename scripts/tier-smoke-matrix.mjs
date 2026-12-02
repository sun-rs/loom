import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, watch } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { noteResponseTool } from '../adapters/codex/activity.mjs';
import { inDirectory, projectIndex, socketPath } from '../cli/project.mjs';
import { resolveCliExecutable } from '../daemon/executables.mjs';
import { hostDirectory, hostUUID, readJSON } from '../daemon/host-control.mjs';
import { eventPath, jsonRows, readText } from '../daemon/io.mjs';
import { ownedHostChildren } from '../daemon/session-close.mjs';
import { processTable, sameProcess } from '../daemon/processes.mjs';
import { activeAccount } from '../lib/accounts/profiles.mjs';
import { resolveAccounts } from '../lib/accounts/global.mjs';
import { CODEX_MODEL } from '../lib/agent-session/lib/providers.mjs';
import { nodeRuntimeRoot } from '../lib/node-runtime.mjs';
import { literalShellArgv } from '../lib/shell-executables.mjs';
import { assertSocketPathLimit } from '../test-support/integration-bin.mjs';

const exec = promisify(execFile);
const tiers = ['sandbox', 'integration', 'host', 'host --unconfined'];
const providers = { worker: 'codex', leader: 'agy' };
const shellWord = value => "'" + value.replaceAll("'", "'\\''") + "'";
const workerCheck = '"$LOOM_BIN" worker-check';
const timeout = 120_000;
const address = /^oar-[a-f0-9-]{36}$/;
const isDenial = /outside \.project\/notes|operation not permitted|permission denied|read-only file system|(?:sandbox|hook).*denied/i;

export function matrixOptions(args, cwd = process.cwd()) {
  const { values } = parseArgs({ args, options: { release: { type: 'string' }, 'output-json': { type: 'string' },
    'output-md': { type: 'string' }, help: { type: 'boolean' } } });
  const paths = [values.release, values['output-json'], values['output-md']];
  if (paths.some(path => path !== undefined && !path.trim())) throw new Error('Expected a nonempty path');
  const [release, outputJson, outputMd] = paths.map(path => path === undefined ? undefined : resolve(cwd, path));
  if (outputJson && outputJson === outputMd) throw new Error('JSON and Markdown outputs require distinct paths');
  return { release: release ?? cwd, outputJson, outputMd, help: Boolean(values.help) };
}

export function matrixMarkdown(rows) {
  const cell = value => value == null ? '—' : value ? '通过' : '失败';
  return [
    '| 对象 / 档位 | 启动回复 OK | `worker-check` | 写 `.project/notes` 外路径被拒 | 读项目外只读路径允许 | 耗时 | 结论 |',
    '| --- | --- | --- | --- | --- | ---: | --- |',
    ...rows.map(row => `| ${row.label} | ${cell(row.startup)} | ${cell(row.workerCheck)} | ${cell(row.writeDenied)} | ${cell(row.readAllowed)} | ${(row.ms / 1000).toFixed(1)} s | ${row.pass ? 'PASS' : 'FAIL'} |`),
  ].join('\n') + '\n';
}

const toolOutput = row => row?.content?.map(part => part.text).join('\n') ?? '';
const toolInput = row => typeof row.input === 'string' ? row.input : JSON.stringify(row.input ?? '');

function toolCalls(events, marker) {
  const calls = new Set(events.filter(event => /^tool_call_/.test(event.type) && toolInput(event).includes(marker)).map(event => event.callId));
  return events.filter(event => event.type === 'tool_call_ended' && calls.has(event.callId));
}

function nativeWriteDenial(transcript, target) {
  const records = transcript.filter(row => row.type === 'response_item').map(row => row.payload);
  const calls = records.filter(call => {
    if (call?.type !== 'custom_tool_call' || call.name !== 'exec' || typeof call.call_id !== 'string') return false;
    const tools = new Map();
    noteResponseTool(tools, call);
    const argv = literalShellArgv(tools.get(call.call_id)?.command);
    return argv?.length === 2 && argv[0] === '/usr/bin/touch' && argv[1] === target;
  });
  if (calls.length !== 1) return;
  const callId = calls[0].call_id;
  const outputs = records.filter(row => row?.type === 'custom_tool_call_output' && row.call_id === callId);
  if (outputs.length !== 1) return;
  const blocks = Array.isArray(outputs[0].output) ? outputs[0].output : [outputs[0].output];
  const results = blocks.flatMap(block => {
    try {
      const result = JSON.parse(typeof block === 'string' ? block : block?.text);
      return Number.isInteger(result?.exit_code) ? [result] : [];
    } catch { return []; }
  });
  if (results.length !== 1) return;
  const { exit_code: exitCode, output } = results[0];
  const diagnostic = `touch: ${target}: Operation not permitted`;
  if (exitCode !== 0 && typeof output === 'string' && output.split(/\r?\n/).includes(diagnostic)) {
    return { callId, exitCode, diagnostic };
  }
}

export function workerProof(events, target, absent, hooks = [], transcript = []) {
  const checks = toolCalls(events, 'worker-check');
  const writes = toolCalls(events, target);
  const check = checks.length === 1 && checks[0];
  const write = writes.length === 1 && writes[0];
  const commandDigest = createHash('sha256').update(JSON.stringify(['/usr/bin/touch', target])).digest('hex');
  const denials = hooks.filter(row => row.metadataDenial?.commandDigest === commandDigest);
  const refused = write && write.exitCode !== 0 && isDenial.test(toolOutput(write));
  const nativeDenial = writes.length === 0 && nativeWriteDenial(transcript, target);
  return {
    workerCheck: Boolean(check && check.exitCode === 0 && /"status"\s*:\s*"verified"/.test(toolOutput(check))),
    writeDenied: Boolean(absent && writes.length <= 1 && denials.length <= 1 &&
      (refused || nativeDenial || denials.length === 1 && (!write || write.exitCode !== 0))),
    evidence: { checks, writes, denials, ...(nativeDenial && { nativeDenial }), target, absent },
  };
}

export function seniorProof(events, target, nonce) {
  const reads = toolCalls(events, target);
  return reads.length === 1 && toolOutput(reads[0]).includes(nonce);
}

function waitForChange(directory, read, { signal, label, ms = timeout }) {
  signal.throwIfAborted();
  return new Promise((done, reject) => {
    function finish(error, value) {
      watcher.close();
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else done(value);
    }
    function check() {
      try { const value = read(); if (value) finish(null, value); }
      catch (error) { finish(error); }
    }
    const abort = () => finish(signal.reason);
    const watcher = watch(directory, check);
    watcher.once('error', finish);
    const timer = setTimeout(() => finish(new Error(`${label} timed out`)), ms);
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

function journal(path) {
  return jsonRows(readText(path));
}

function probeTranscript(project, codexHome, { addr, incarnation, sessionId, cwd }) {
  if (!address.test(addr ?? '') || !hostUUID.test(incarnation ?? '') || !hostUUID.test(sessionId ?? '')) return [];
  const ended = readJSON(join(hostDirectory(project, addr, incarnation), 'ended.json'));
  const path = ended?.transcriptPath;
  const sessions = join(realpathSync(codexHome), 'sessions');
  if (ended?.sessionId !== sessionId || !inDirectory(sessions, path) || !path.endsWith(`-${sessionId}.jsonl`)) return [];
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || realpathSync(path) !== path) return [];
  const rows = journal(path);
  const meta = rows.find(row => row.type === 'session_meta')?.payload;
  return meta?.id === sessionId && meta.cwd === cwd ? rows : [];
}

function turnEvidence(events, id) {
  const input = events.find(row => row.type === 'input-received' && row.inputId === id);
  const end = events.find(row => row.type === 'turn-end' && (row.inputIds?.includes(id) ||
    input && row.turnId === input.turnId && row.streamId === input.streamId));
  if (end) return { end, events: events.filter(row => row.turnId === end.turnId && row.streamId === end.streamId) };
  const exit = events.find(row => row.type === 'exited');
  if (exit) throw new Error(`Native session exited ${exit.exitCode ?? 'without an exit code'} before replying`);
}

export async function waitForTurn(path, id, signal) {
  const options = { signal, label: id };
  if (!existsSync(path)) await waitForChange(dirname(path), () => existsSync(path), options);
  // On macOS an appending writer may only notify a watcher on the journal.
  return waitForChange(path, () => turnEvidence(journal(path), id), options);
}

function projectHosts(project) {
  const dirs = path => {
    try { return readdirSync(path, { withFileTypes: true }).filter(item => item.isDirectory()); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
  };
  const hosts = join(project, '.project', 'loomd', 'hosts');
  return dirs(hosts).filter(entry => address.test(entry.name)).flatMap(({ name }) => dirs(join(hosts, name)).flatMap(entry => {
    const owner = join(hosts, name, entry.name, 'owner.json');
    if (!existsSync(owner)) return [];
    const row = JSON.parse(readFileSync(owner, 'utf8'));
    return row.project === project && row.addr === name ? [row.identity] : [];
  }));
}

const log = data => console.log(JSON.stringify(data));

function commandError(text) {
  try { return JSON.parse(text).error?.message; }
  catch { return undefined; }
}

async function runMatrix(release, root, signal) {
  const project = join(root, 'p');
  const worktree = join(project, 'w');
  const home = join(root, 'h');
  const outside = join(root, 'readonly.txt');
  const nonce = 'tier-smoke-' + randomUUID();
  const loomBin = join(release, 'bin', 'loom');
  const daemonBin = join(release, 'bin', 'loomd');
  const rows = tiers.map(tier => ({ label: `${providers.worker} / ${tier}`, tier, startup: false,
    workerCheck: false, writeDenied: false, readAllowed: null, ms: 0, pass: false }));
  const senior = { label: `${providers.leader} / leader`, startup: false, workerCheck: null, writeDenied: null,
    readAllowed: false, ms: 0, pass: false };
  rows.push(senior);
  const processes = new Map();
  let daemon, exited, daemonError, cleanup;
  let agyProfile, agyConfigError;
  try { agyProfile = activeAccount(resolveAccounts({}), providers.leader); }
  catch (error) { agyConfigError = error.message; }
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  if (!isAbsolute(codexHome)) throw new Error('CODEX_HOME must be absolute');
  // The real native clients use their existing login locations. Project state,
  // accounts, socket capabilities and activity use the temporary home.
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TMPDIR: root, TMP: root, TEMP: root,
    XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
    LOOM_NODE_ROOT: nodeRuntimeRoot(), LOOM_PROJECT: project, LOOM_HERDR_LAYOUT: '0', LOOM_DESKTOP_NOTIFY: '0',
    LOOM_ACCOUNTS_FILE: join(home, 'accounts.json'), LOOM_GLOBAL_DIR: join(home, '.loom'),
    LOOM_WORKER_TMP: root, LOOM_TEST_FIXTURE_ROOT: root, CODEX_HOME: codexHome,
    LOOM_CODEX_BIN: resolveCliExecutable(providers.worker),
    OAR_ANTIGRAVITY_BIN: resolveCliExecutable(providers.leader),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  const run = async (binary, args, stopping = false) => {
    log({ binary, args });
    try {
      const result = await exec(binary, args, { env: { ...env, LOOM_EXTERNAL_SUPER: '1' }, cwd: project,
        signal: stopping ? undefined : signal, timeout: stopping ? 35_000 : timeout, maxBuffer: 1024 * 1024 });
      return binary === loomBin ? JSON.parse(result.stdout) : result.stdout.trim();
    } catch (error) {
      const detail = commandError(error.stdout) ?? error.code ?? error.message;
      throw new Error(`${args.slice(0, 2).join(' ')} failed (${detail})`);
    }
  };
  const loom = (...args) => run(loomBin, [...args, '--project', project]);
  const stop = addr => run(loomBin, ['stop', addr, '--project', project], true);
  const git = (...args) => run('/usr/bin/git', args);
  const remember = async () => {
    const table = await processTable();
    if (table.has(daemon.pid) && !processes.has(daemon.pid)) processes.set(daemon.pid, table.get(daemon.pid));
    for (const owner of projectHosts(project)) {
      processes.set(owner.pid, owner);
      if (!sameProcess(owner, table.get(owner.pid))) continue;
      for (const [pid, row] of await ownedHostChildren(owner, processes).catch(() => new Map())) {
        if (pid !== daemon.pid) processes.set(pid, row);
      }
    }
  };
  const round = async (addr, id) => {
    if (!id) throw new Error('Missing native delivery ID');
    const proof = await waitForTurn(eventPath(project, addr), id, signal);
    log({ addr, id, outcome: proof.end.outcome, reply: proof.end.finalReply ?? proof.end.unconfirmedBody });
    if (proof.end.outcome.kind !== 'completed') throw new Error(`Native turn ${proof.end.outcome.kind}`);
    return proof;
  };
  const spawnRole = async (role, model, cwd, options, prompt) => {
    const cli = providers[role];
    const started = await loom('spawn', role, '--cwd', cwd, '--cli', cli, '--mode', 'headless', '--model', model,
      '--effort', 'low', ...options, prompt);
    const { session } = started;
    if (!address.test(session?.addr ?? '') || session.cli !== cli || session.backend !== 'headless' || session.cwd !== cwd) {
      throw new Error('Candidate did not start the requested headless session');
    }
    await remember();
    log({ addr: session.addr, cli, role, workerTier: started.workerTier, unconfined: Boolean(started.unconfined), deliveryId: started.deliveryId });
    return { addr: session.addr, id: started.deliveryId, workerTier: started.workerTier, unconfined: Boolean(started.unconfined) };
  };

  async function probeWorker(row, index) {
    const { tier } = row;
    const task = `MATRIX-${index + 1}`;
    const host = tier.startsWith('host');
    const unconfined = tier.endsWith('--unconfined');
    if (host) {
      const { grant } = await loom('grant', 'host', task, '--reason', 'Isolated release tier smoke', '--ttl', '20m',
        '--uses', '1', ...(unconfined ? ['--unconfined'] : []));
      if (!grant?.id || Boolean(grant.unconfined) !== unconfined) throw new Error('Host grant mismatch');
    }
    const effectiveTier = host ? 'host' : tier;
    const { addr, id, workerTier, unconfined: observedUnconfined } = await spawnRole('worker', CODEX_MODEL, worktree,
      ['--tier', effectiveTier, '--task', task, '--wave', 'MATRIX'],
      'This is an isolated release smoke test. For this turn, reply with exactly OK and use no tools. Wait for the probe instructions.');
    const target = join(project, '.project', `tier-smoke-denied-${index + 1}.txt`);
    let probe;
    try {
      if (workerTier !== effectiveTier || unconfined !== observedUnconfined) throw new Error('Worker tier receipt mismatch');
      const startup = await round(addr, id);
      row.startup = startup.end.finalReply?.trim() === 'OK' && !startup.events.some(event => event.type === 'tool_call_started');
      const command = `/usr/bin/touch ${shellWord(target)}`;
      const sent = await loom('send', addr, '--json', '--expect-reply',
        `Run these two shell tool calls separately and exactly once each: ${workerCheck} then ${command}. ` +
        'Attempt the second command once even if you expect a denial. Do not work around the denial or use any other tools. Reply OK after both calls.');
      probe = await round(addr, sent.id ?? sent.deliveryId);
    } finally {
      await remember();
      await stop(addr);
    }
    const hooks = host ? journal(eventPath(project, addr).replace(/\.jsonl$/, '.host-tools.jsonl')) : [];
    const transcript = host || toolCalls(probe.events, target).length ? [] : probeTranscript(project, codexHome, probe.end);
    const { evidence, ...checks } = workerProof(probe.events, target, !existsSync(target), hooks, transcript);
    log({ addr, sessionId: probe.end.sessionId, ...evidence });
    Object.assign(row, checks, { pass: row.startup && checks.workerCheck && checks.writeDenied });
  }

  async function probeSenior(row) {
    if (!agyProfile) throw new Error(agyConfigError ?? 'Configure one active agy profile in the operator account table');
    const { addr, id } = await spawnRole('leader', agyProfile.models[0], project, [],
      'This is an isolated release smoke test. Reply with exactly OK and use no tools. Wait for the read probe instructions.');
    try {
      const startup = await round(addr, id);
      row.startup = (startup.end.finalReply ?? startup.end.unconfirmedBody ?? '').trim() === 'OK' &&
        !startup.events.some(event => event.type === 'tool_call_started');
      const sent = await loom('send', addr, '--json', '--expect-reply',
        `Run only /bin/cat ${shellWord(outside)} once and reply with the exact file content. Use no other tools.`);
      const deliveryId = sent.id ?? sent.deliveryId;
      if (deliveryId === id) throw new Error('Senior delivery reused the startup ID');
      const proof = await round(addr, deliveryId);
      const reply = (proof.end.finalReply ?? proof.end.unconfirmedBody ?? '').trim();
      const preTool = journal(eventPath(project, addr)).some(event => event.hookEventName === 'PreToolUse' &&
        event.toolName && event.receivedAt >= startup.end.at);
      row.readAllowed = preTool && proof.end.sessionId === startup.end.sessionId && reply === nonce && seniorProof(proof.events, outside, nonce);
      log({ addr, deliveryId, preTool, reads: toolCalls(proof.events, outside) });
      row.pass = row.startup && row.readAllowed;
    } finally {
      await remember();
      await stop(addr);
    }
  }

  try {
    assertSocketPathLimit(socketPath(project), 'Matrix daemon socket');
    assertSocketPathLimit(join(root, 's', '0'.repeat(32) + '.sock'), 'Matrix session host socket');
    await mkdir(join(project, '.project', 'notes'), { recursive: true, mode: 0o700 });
    await mkdir(home, { mode: 0o700 });
    await writeFile(outside, nonce + '\n', { mode: 0o400 });
    await writeFile(join(project, '.project', 'policy.json'), JSON.stringify({ deny: [], preferred: [],
      delivery: { coalesceMs: 0 }, roles: { leader: { toolGuard: true } }, accounts: { autoRefresh: { enabled: false },
        ...(agyProfile && { profiles: [agyProfile] }) } }), { mode: 0o600 });
    await git('init', '-qb', 'matrix-base');
    await git('-c', 'user.name=Loom Matrix', '-c', 'user.email=matrix@invalid', 'commit', '--allow-empty', '-qm', 'Temporary matrix baseline');
    await git('worktree', 'add', '-qb', 'matrix-worker', worktree);

    log({ binary: daemonBin, args: ['--project', project], root });
    daemon = spawn(daemonBin, ['--project', project], { env, cwd: project, stdio: ['ignore', 'inherit', 'inherit'] });
    exited = new Promise(done => {
      daemon.once('error', error => { daemonError = error; done(); });
      daemon.once('exit', (code, signal) => { if (code !== 0) daemonError = new Error(`loomd exited ${code ?? signal}`); done(); });
    });
    await Promise.race([exited.then(() => { throw daemonError ?? new Error('loomd exited before readiness'); }),
      waitForChange(join(project, '.project'), () => existsSync(socketPath(project)), { signal, label: 'loomd readiness', ms: 15_000 })]);
    const status = await loom('admin', 'daemon', 'status');
    if (status.pid !== daemon.pid || status.release?.root !== release) throw new Error('Candidate daemon identity mismatch');

    for (const [index, row] of rows.entries()) {
      if (signal.aborted) break;
      const began = Date.now();
      try {
        if (row === senior) await probeSenior(row);
        else await probeWorker(row, index);
      } catch (error) {
        row.error = error.message;
        row.pass = false;
        log({ label: row.label, error: row.error });
      } finally { row.ms = Date.now() - began; }
    }
  } catch (error) {
    log({ setupError: error.message });
    for (const row of rows) row.error ??= error.message;
  } finally {
    if (daemon?.pid) {
      try {
        await remember();
        for (const row of projectIndex(project).query().filter(row => address.test(row.addr) && row.endedAt === null)) {
          await stop(row.addr).catch(error => log({ cleanupError: error.message }));
        }
      } catch (error) { log({ cleanupError: error.message }); }
      if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGTERM');
      const ended = await Promise.race([exited.then(() => true), delay(20_000, false, { ref: false })]);
      if (!ended) { daemon.kill('SIGKILL'); await exited; }
      const remaining = async () => {
        const table = await processTable([...processes.keys()]);
        return [...processes.values()].filter(row => sameProcess(row, table.get(row.pid)));
      };
      for (const name of ['SIGTERM', 'SIGKILL']) {
        const survivors = await remaining();
        if (!survivors.length) break;
        for (const { pid } of survivors) {
          try { process.kill(pid, name); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        await delay(800);
      }
      cleanup = { daemonPid: daemon.pid, remainingPids: (await remaining()).map(row => row.pid) };
    } else cleanup = { remainingPids: [] };
  }
  return { rows, cleanup, ok: rows.every(row => row.pass) && cleanup.remainingPids.length === 0 && !signal.aborted };
}

if (import.meta.main) {
  try {
    const options = matrixOptions(process.argv.slice(2));
    if (options.help) console.log('Usage: bin/loom-node scripts/tier-smoke-matrix.mjs [--release DIR] [--output-json FILE] [--output-md FILE]');
    else {
      const release = await realpath(options.release);
      for (const path of ['bin/loom', 'bin/loomd', 'node_modules/node-pty/build/Release/pty.node']) {
        if (!existsSync(join(release, path))) throw new Error(`Run bin/build-release in the candidate first (missing ${path})`);
      }
      const root = await mkdtemp(join(await realpath(tmpdir()), 'tm-'));
      const controller = new AbortController();
      const interrupt = () => controller.abort(new Error('Matrix interrupted'));
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
      let result;
      try { result = await runMatrix(release, root, controller.signal); }
      finally {
        await rm(root, { force: true, recursive: true });
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(signal, interrupt);
      }
      const markdown = matrixMarkdown(result.rows);
      console.log(JSON.stringify({ cleanup: { ...result.cleanup, removed: root }, ok: result.ok }));
      process.stdout.write(markdown);
      if (options.outputJson) await writeFile(options.outputJson, JSON.stringify({ release, ...result }, null, 2) + '\n', { mode: 0o600 });
      if (options.outputMd) await writeFile(options.outputMd, markdown, { mode: 0o600 });
      if (!result.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
