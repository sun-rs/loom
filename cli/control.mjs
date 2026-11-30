import { withTuiVersionWarnings } from './tui-version.mjs';
import { spawn } from 'node:child_process';
import { closeSync, constants, mkdirSync, openSync, realpathSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CommandError } from './sessions.mjs';
import { projectDirectory, projectReceipt } from './project.mjs';
import { providers } from './policy.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { activeRelease } from '../daemon/release.mjs';
import { readText } from '../daemon/io.mjs';
import { releaseNode } from '../lib/node-runtime.mjs';
import { roles } from '../index/index.mjs';
import { messageIdPattern } from '../inbox/message.mjs';
import { hostGrantSpec, requestedWorkerTier } from '../lib/worker-tiers.mjs';

const executable = fileURLToPath(new URL('../bin/loomd', import.meta.url));
const invalid = message => new CommandError('invalid-arguments', message);
const named = entries => Object.fromEntries(entries.map(key => [key, { type: 'string' }]));
export const spawnUsage = 'loom spawn <role> --cwd DIR [--project DIR] [--task T --wave W] [--keep-warm] [--reason TEXT] [--expect-red] [--tier sandbox|integration|host | --integration] [--deliver stream | --deliver barrier --barrier SET] [--cli CLI] [--mode tui|headless] [--model MODEL] [--effort EFFORT] [--parent ADDR] [--handover-from OLD_ADDR] [--resume-session UUID] [--trust-workspace] ["<prompt>"]';
export const spawnHelp = 'Roles: super, leader, auditor, worker. Workers require --task and --wave. Worker results stream by default with delivery.coalesceMs (45 seconds). Use --deliver barrier --barrier SET for a set that must arrive together. --parent defaults to LOOM_ADDR in managed sessions. The required .project/policy.json supplies per-role runtime defaults, roles.leader.maxActiveWorkers (default 3, maximum 4). --handover-from includes the brief on startup. A Leader or Auditor successor must acknowledge the brief in its first native turn before the predecessor retires. --resume-session UUID resumes a stopped resident session (super, leader, auditor) through its native session ID (Claude always routes through CCP); <prompt> is optional with --resume-session.';
export const grantUsage = 'loom grant host <task|wave> --reason REASON [--ttl 30m] [--uses N] [--write PATH]... [--wave] [--request] [--unconfined] [--project DIR]';
export const daemonUsage = 'loom admin daemon start|stop|restart|status [--project DIR] [--foreground]';

async function status(project) {
  try { return await request(project, 'daemon-status'); }
  catch (error) { if (!daemonAbsent(error)) throw error; return { ok: true, running: false }; }
}

function sawExit(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
}

export async function startDaemon(project, fallback) {
  const current = await status(project);
  if (current.running) return current;
  const metadata = join(project, '.project');
  mkdirSync(metadata, { mode: 0o700, recursive: true });
  if (realpathSync(metadata) !== metadata) throw new Error('loomd metadata directory must be project-local');
  const logFile = join(metadata, 'loomd.log');
  const log = openSync(logFile, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  let child;
  try {
    const active = activeRelease(project)?.current ?? fallback;
    const node = active ? releaseNode(active.root, active.nodeRuntime) : process.execPath;
    child = spawn(node, [active ? join(active.root, 'bin', 'loomd') : executable, '--project', project], {
      cwd: project, detached: true, stdio: ['ignore', log, log],
      ...(active && { env: { ...process.env, LOOM_RELEASE_ID: active.id } }),
    });
  } finally { closeSync(log); }
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.unref();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await delay(100);
    const result = await status(project);
    if (result.running) return { ...result, log: logFile };
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) {
      // A concurrent start may still be binding the socket under the project lock.
      await delay(350);
      const other = await status(project);
      if (other.running) return { ...other, log: logFile };
      break;
    }
  }
  throw new Error(`loomd failed to start. See ${logFile}`);
}

export async function workerGrant(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      ...named(['project', 'reason', 'ttl', 'uses', 'kind', 'kinds', 'revoke']), write: { type: 'string', multiple: true },
      wave: { type: 'boolean' }, request: { type: 'boolean' }, unconfined: { type: 'boolean' }, standing: { type: 'boolean' },
    } });
  } catch (error) { throw invalid(error.message); }
  const { values, positionals } = parsed;
  const standalone = values.standing || values.revoke !== undefined;
  if (positionals.length !== (standalone ? 1 : 2)) throw invalid(grantUsage);
  const [tier, target] = standalone || positionals[0] === 'host' ? positionals : [...positionals].reverse();
  const { project: directory, ...spec } = values;
  const project = projectDirectory(directory);
  const grant = { ...spec, target, tier, ...(directory !== undefined && { project }) };
  hostGrantSpec(grant);
  return request(project, 'grant', grant);
}

export async function control(command, args, { cardId } = {}) {
  let values;
  let positionals;
  const spawnOptions = ['cli', 'mode', 'model', 'effort', 'cwd', 'project', 'task', 'wave', 'handover-from', 'resume-session', 'deliver', 'barrier', 'tier'];
  try {
    ({ values, positionals } = parseArgs({ args, allowPositionals: true, options: command === 'spawn' ?
      { ...named([...spawnOptions, 'parent', 'reason']), 'trust-workspace': { type: 'boolean' }, 'expect-red': { type: 'boolean' },
        integration: { type: 'boolean' }, 'keep-warm': { type: 'boolean' } } :
      { ...named(['project']), foreground: { type: 'boolean' } } }));
  } catch (error) { throw invalid(error.message); }

  if (command === 'spawn') {
    const [role, suppliedPrompt] = positionals;
    const project = projectDirectory(values.project);
    let prompt = suppliedPrompt;
    if (cardId !== undefined) {
      if (values.task !== undefined || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(cardId)) throw invalid('Expected a single card ID');
      values.task = cardId;
      values.cwd ??= project;
      if (positionals.length === 1 && values.wave) {
        const path = join(project, '.project', 'cards', cardId + '.md');
        try {
          if (realpathSync(path) !== path) throw invalid('Expected a project-local task card');
          prompt = readText(path);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          throw new CommandError('not-ready', 'No task card found for ' + values.task);
        }
      }
    }
    const resumeSession = values['resume-session'];
    const tier = role === 'worker' ? requestedWorkerTier(values) : undefined;
    const validPositionals = resumeSession !== undefined
      ? (positionals.length === 1 || positionals.length === 2 && Boolean(prompt?.trim()))
      : (positionals.length <= 2 && Boolean(prompt?.trim()));
    if (!validPositionals || !roles.includes(role) || !isAbsolute(values.cwd ?? '') ||
        (resumeSession !== undefined && (role === 'worker' || values['handover-from'] !== undefined || !messageIdPattern.test(resumeSession))) ||
        ['cli', 'mode', 'model', 'effort', 'task', 'wave', 'parent', 'handover-from'].some(key => values[key] !== undefined && !values[key].trim()) ||
        (role === 'worker' ? !values.task || !values.wave : values['expect-red'] !== undefined || values.integration !== undefined ||
          values.tier !== undefined || values['keep-warm'] !== undefined || values.reason !== undefined) ||
        tier && tier !== 'sandbox' && values.mode === 'tui' ||
        (values.deliver !== undefined || values.barrier !== undefined) && (role !== 'worker' ||
          !['stream', 'barrier'].includes(values.deliver) || (values.deliver === 'barrier') !== Boolean(values.barrier?.trim())) ||
        values.cli && !providers.includes(values.cli) || values.mode && !['tui', 'headless'].includes(values.mode)) {
      throw invalid(spawnUsage);
    }
    try {
      const result = await request(project, 'spawn', { ...values, project, cwd: realpathSync(values.cwd), role, ...(prompt !== undefined && { prompt }) });
      return withTuiVersionWarnings({ ...result, ...projectReceipt(project) }, result.session);
    } catch (error) {
      if (daemonAbsent(error)) throw new CommandError('not-ready', 'loomd is not running for this project');
      throw error;
    }
  }

  const [action] = positionals;
  if (positionals.length !== 1 || !['start', 'stop', 'restart', 'status'].includes(action) ||
      values.foreground && action !== 'start') throw invalid(daemonUsage);
  const project = projectDirectory(values.project);
  if (action === 'status') return { ...await status(project), ...projectReceipt(project) };
  if (action === 'restart') {
    const { restartDaemon } = await import('./upgrade.mjs');
    return restartDaemon(project);
  }
  if (action === 'start' && values.foreground) {
    const active = activeRelease(project)?.current;
    if (active) {
      process.env.LOOM_RELEASE_ID = active.id;
      const node = releaseNode(active.root, active.nodeRuntime);
      if (node !== process.execPath) process.execve(node, [node, join(active.root, 'bin', 'loomd'), '--project', project], process.env);
    }
    const entry = active ? pathToFileURL(join(active.root, 'daemon', 'main.mjs')) : new URL('../daemon/main.mjs', import.meta.url);
    await (await import(entry)).main(['--project', project]);
    return;
  }
  if (action === 'start') return { ...await startDaemon(project), ...projectReceipt(project) };
  let result;
  try { result = await request(project, 'daemon-stop'); }
  catch (error) { if (!daemonAbsent(error)) throw error; return { ok: true, running: false, ...projectReceipt(project) }; }
  const deadline = Date.now() + 30_000;
  while (!sawExit(result.pid) && Date.now() < deadline) await delay(100);
  if (!sawExit(result.pid)) throw new CommandError('uncertain', 'loomd shutdown is still pending');
  return { ...result, ...projectReceipt(project) };
}
