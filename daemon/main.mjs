import { appendFileSync, chmodSync, constants, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { projectDirectory, projectOption, projectReceipt, runtimeDirectory, socketPath } from '../cli/project.mjs';
import { claimProject } from '../relay/lock.mjs';
import { roleRotationTarget } from './self-rotation.mjs';
import { createSupervisor } from './supervisor.mjs';
import { maxLine, request } from './rpc.mjs';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { agentStateDirectory } from './agent-status.mjs';
import { projectLayout } from './herdr-layout.mjs';
import { readText, syncDirectory } from './io.mjs';
import { activeRelease, installManagedCli, nextController, publishHostRelease, releaseDigest, releaseId, releaseRoot, upgradeState } from './release.mjs';
import { runningNode } from '../lib/node-runtime.mjs';
import { beginUpgrade, checkUpgradeAttachments, daemonProtocol, liveHandoff, planUpgrade, selfCheck, upgradePreflight,
  validateHandoff, validateReattachment } from './upgrade.mjs';
import { createReleaseCanary, readReleaseCanary, stageReleaseCanary } from './release-canary.mjs';
import { authorizeSocketCommand, crossProjectUpgradeWorker, hasStoredSessionCapability, managesProject, mayUseLegacyCaller, requireClientProjectScope,
  signUpgradePlanAuthority, socketCapabilities } from './socket-auth.mjs';
import { preparePeerAuth } from './peer-auth.mjs';
import { markProjectShutdown, registerGlobalProject } from './global-registry.mjs';

function excludeProjectMetadata(project) {
  const git = (...args) => execFileSync('git', ['-C', project, 'rev-parse', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  let prefix, exclude;
  try {
    prefix = git('--show-prefix');
    exclude = git('--path-format=absolute', '--git-path', 'info/exclude');
  } catch { return; } // Non-Git projects have no exclude file.
  const entry = `/${prefix.replace(/[\\*?\[\] ]/g, '\\$&')}.project/`;
  const previous = readText(exclude);
  if (previous.split(/\r?\n/).includes(entry)) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, (previous && !previous.endsWith('\n') ? '\n' : '') + entry + '\n',
    { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, flush: true });
}

function optionalTimeout(name) {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) throw new RangeError(`${name} must be a nonnegative integer in milliseconds`);
  return Number(raw);
}

export async function main(args, { pollInterval = 350, legacyNode, ...options } = {}) {
  const { values } = parseArgs({ args, options: { project: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    'self-check': { type: 'boolean' }, 'check-attachments': { type: 'boolean' }, handoff: { type: 'string' },
    'handoff-recovery': { type: 'boolean' } } });
  if (values.help) {
    console.log(`loomd [--project DIR]\n${projectOption}`);
    return;
  }
  if (values['self-check']) { console.log(JSON.stringify(await selfCheck(legacyNode))); return; }
  const project = projectDirectory(values.project);
  if (values['check-attachments']) {
    const { probeAttachments } = await import('./attachment-check.mjs');
    let roster = '';
    for await (const chunk of process.stdin) {
      roster += chunk;
      if (Buffer.byteLength(roster) > maxLine) throw new Error('Attachment roster is too large');
    }
    const attached = await probeAttachments(project, JSON.parse(roster));
    const legacy = attached.filter(session => session.status === 'attached' && !hasStoredSessionCapability(project, session.addr));
    if (legacy.length && !preparePeerAuth().available) for (const session of legacy) {
      Object.assign(session, { status: 'unavailable', reason: 'Kernel peer identity is unavailable for this legacy session' });
    }
    console.log(JSON.stringify(attached));
    return;
  }
  requireClientProjectScope(project);
  const projectIdentity = projectReceipt(project);
  delete process.env.LOOM_CAPABILITY;
  delete process.env.LOOM_EXTERNAL_SUPER;
  const runningRelease = { id: releaseId(), root: releaseRoot, digest: releaseDigest(releaseRoot), nodeRuntime: runningNode() };
  const metadata = join(project, '.project');
  mkdirSync(metadata, { recursive: true, mode: 0o700 });
  if (realpathSync(metadata) !== metadata) throw new Error('loomd metadata directory must be project-local');
  syncDirectory(project);
  const release = claimProject(project);
  process.once('exit', release);
  excludeProjectMetadata(project);
  mkdirSync(runtimeDirectory(project), { recursive: true, mode: 0o700 });
  mkdirSync(join(metadata, 'relay', 'events'), { recursive: true, mode: 0o700 });
  syncDirectory(metadata);
  syncDirectory(join(metadata, 'relay'));
  const handoff = await validateHandoff(project, values.handoff, values['handoff-recovery']);
  const capabilities = socketCapabilities(project);
  installManagedCli(project, { keepLauncher: Boolean(handoff && !values['handoff-recovery']) });
  try { registerGlobalProject(project, { release: runningRelease.id, lastOnlineAt: Date.now(), lastShutdown: 'abnormal' }); }
  catch (error) { console.error(`global registry update: ${error.message}`); }
  const controller = nextController(project);

  const path = socketPath(project);
  const previous = lstatSync(path, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isSocket()) throw new Error('loomd socket path is occupied');
    unlinkSync(path);
  }
  const agentState = createAgentState({ directory: agentStateDirectory(project), hc: false });
  const layout = options.sessionOptions?.layout ?? projectLayout(project, { observeSpace: agentState.connectHc });
  const stopAgentState = agentState.subscribe(event => {
    if (event.type === 'source-error') console.error(`agent-state ${event.source}: ${event.code}`);
  });
  void layout.observe?.().catch(error => console.error(`agent-state layout: ${error.message}`));
  const supervisor = createSupervisor(project, {
    window: optionalTimeout('LOOM_WAVE_WINDOW_MS'), sealWindow: optionalTimeout('LOOM_WAVE_SEAL_MS'),
    partialWindow: optionalTimeout('LOOM_WAVE_PARTIAL_MS'), uncertainWindow: optionalTimeout('LOOM_UNCERTAIN_MS'),
    blockedWindow: optionalTimeout('LOOM_BLOCKED_COALESCE_MS'),
    ...options,
    deferActivation: true,
    deliveryOptions: { longQueueMs: optionalTimeout('LOOM_LONG_QUEUE_MS'),
      confirmMs: optionalTimeout('LOOM_DELIVERY_CONFIRM_MS'), ...options.deliveryOptions },
    reminderOptions: options.reminderOptions ?? {
      resultMs: optionalTimeout('LOOM_RESULT_WAIT_MS') || 15 * 60_000,
      monitor: Object.fromEntries(Object.entries({
        shortMs: 'LOOM_MONITOR_SHORT_MS', replyWaitMs: 'LOOM_MONITOR_REPLY_WAIT_MS',
        workingMs: 'LOOM_MONITOR_WORKING_MS', escalateMs: 'LOOM_MONITOR_ESCALATE_MS',
        queuedErrorMs: 'LOOM_MONITOR_QUEUED_ERROR_MS', errorMs: 'LOOM_MONITOR_ERROR_MS',
      }).flatMap(([key, setting]) => {
        const value = optionalTimeout(setting);
        return value > 0 ? [[key, value]] : [];
      })),
    },
    runScheduled: callback => serial(() => canDispatch() && callback()).catch(error => {
      lastPollError = error;
      console.error(error.message);
    }),
    sessionOptions: { layout, agentState, ...options.sessionOptions, controller, capabilities },
  });
  const legacy = new Set(supervisor.legacySessions().map(row => row.addr));
  const peers = legacy.size ? preparePeerAuth() : undefined;
  if (peers && !peers.available) {
    throw new Error(`Kernel peer identity is unavailable for running legacy Loom sessions. ${peers.reason}`);
  }
  const recovering = Boolean(handoff && values['handoff-recovery']);
  let ready = !handoff || recovering;
  let attached, attachmentError;
  let lastPollError;
  let chain = Promise.resolve();
  let closing;
  let timer;
  let switching = false;
  let activated = false;
  const canary = createReleaseCanary(project, {
    canNotifyRollback: async id => !await liveHandoff(project, id),
    call: (command, args) => serial(() => {
      if (!canDispatch()) throw new Error('loomd is switching releases');
      return supervisor.handle(command, args, undefined, { external: true });
    }),
    async rollback(upgradeId, rollbackId) {
      const plan = await planUpgrade(project, { rollback: true }, runningRelease, () => serial(supervisor.upgradeSessions));
      await serial(async () => {
        if (!canDispatch()) throw new Error('loomd is switching releases');
        plan.sessions = await supervisor.upgradeSessions();
        await beginUpgrade(project, plan, rollbackId, upgradeId);
        switching = true;
      });
      void stop();
    },
  });
  function canDispatch() {
    if (!ready || closing || switching) return false;
    if (activated) return true;
    const state = upgradeState(project);
    const currentUpgrade = state?.phase === 'committed' && !state.restart && activeRelease(project)?.upgradeId === state.id;
    if (handoff) {
      if (state?.id !== handoff.id || state.pid !== process.pid) return false;
      const committed = recovering ? state.phase === 'failed' :
        state.phase === 'committed' && (handoff.restart || currentUpgrade);
      if (!committed) return false;
      installManagedCli(project);
    }
    supervisor.activateDelivery();
    if (currentUpgrade) {
      supervisor.prepareUpgradeQueue(state);
      // A retained predecessor may have committed without updating the host launcher.
      if (handoff && !recovering) {
        void publishHostRelease(project, state).catch(error => console.error(`Host Loom launcher: ${error.message}`));
      }
    }
    const active = activeRelease(project);
    canary.activate(state, active?.upgradeId, active?.canaryUpgradeId);
    return activated = true;
  }
  function serial(task) {
    const result = chain.then(task);
    chain = result.catch(() => {});
    return result;
  }

  const server = createServer(socket => {
    socket.setEncoding('utf8');
    socket.setTimeout(10_000, () => socket.destroy());
    socket.on('error', () => {});
    let data = '';
    socket.on('data', function receive(chunk) {
      data += chunk;
      if (Buffer.byteLength(data) > maxLine) return socket.destroy();
      if (!data.includes('\n')) return;
      socket.off('data', receive);
      socket.setTimeout(0);
      serve().catch(error => socket.end(JSON.stringify({
        ok: false, error: { code: error.code && typeof error.code === 'string' && /^[a-z-]+$/.test(error.code) ?
          error.code : 'unavailable', message: error.message, ...(error.freshCommand && { freshCommand: error.freshCommand }) },
      }) + '\n'));

      async function serve() {
        const { command, args = {}, capability, protocol, projectId: requestedProjectId, managed } = JSON.parse(data);
        if (protocol !== undefined && protocol !== daemonProtocol) throw new Error('Unsupported loomd protocol');
        if (typeof command !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) {
          throw Object.assign(new Error('Expected a loomd command and an argument object'), { code: 'invalid-arguments' });
        }
        const scoped = managesProject(command, args);
        const authorize = async crossProjectWorker => {
          let actor = capabilities.identify(capability, supervisor.liveCaller);
          if (!actor && !crossProjectWorker && capability === undefined && legacy.size && mayUseLegacyCaller(command)) {
            actor = await supervisor.legacyPeerCaller(peers.ancestors(socket), legacy);
          }
          // Both local authentication paths resolve a live session owned by this daemon.
          const authenticatedProject = actor && !actor.external ? projectIdentity : undefined;
          actor ??= crossProjectWorker;
          try {
            if (!actor && command === 'send' && capabilities.identify(capability, supervisor.inactiveRotationCaller)) {
              throw Object.assign(new Error('The session does not hold an active Loom capability'), { code: 'permission-denied' });
            }
            authorizeSocketCommand(command, args, actor, { project, requestedProjectId, authenticatedProject, workerUpgradePlan:
              Boolean(crossProjectWorker) || command === 'upgrade-plan' && supervisor.workerMayPlanUpgrade(actor) });
            if (scoped && !actor && (managed === true || capability !== undefined)) {
              throw Object.assign(new Error('The caller is not authenticated for this project'), { code: 'forbidden' });
            }
            if (args.project !== undefined && scoped) args.project = project;
          } catch (error) {
            if (error.code === 'permission-denied') await supervisor.auditDeniedCodex(command, args, actor).catch(() => {});
            if (error.code === 'forbidden') await supervisor.auditDeniedCodex(command, args, actor);
            throw error;
          }
          return actor;
        };
        let result;
        if (command === 'daemon-status' || command === 'daemon-stop') {
          if (command === 'daemon-stop') await serial(() => authorize());
          result = { running: !closing && command === 'daemon-status', pid: process.pid,
            relay: closing ? 'stopping' : lastPollError ? 'degraded' : 'integrated',
            protocol: daemonProtocol, release: runningRelease, attachmentCheck: true, releaseCanary: true,
            ...(handoff && { handoff: handoff.id, ready, sessions: attached, attachmentError }) };
        } else if (command === 'hello') {
          result = { protocol: daemonProtocol, incarnation: controller.id, generation: controller.generation };
        } else if (command === 'upgrade-status') {
          const active = activeRelease(project);
          const upgrade = upgradeState(project);
          const sessions = canDispatch() ? await serial(supervisor.upgradeSessions) : attached ?? [];
          result = { active: { ...active?.current, ...runningRelease }, upgrade, sessions,
            canary: readReleaseCanary(project, upgrade?.canaryUpgradeId ?? active?.canaryUpgradeId ?? active?.upgradeId) };
        } else if (command === 'upgrade-holder') {
          result = await serial(async () => {
            await authorize();
            if (!canDispatch()) throw Object.assign(new Error('loomd is switching releases'), { code: 'not-ready' });
            return supervisor.upgradeHolder(args);
          });
        } else if (command === 'upgrade-plan-authority') {
          result = await serial(() => {
            const signature = canDispatch() && signUpgradePlanAuthority(project, args, supervisor.liveCaller, supervisor.workerMayPlanUpgrade);
            if (!signature) throw Object.assign(new Error('This Loom caller is not authorized for upgrade-plan'), { code: 'forbidden' });
            return { signature };
          });
        } else if (command === 'upgrade-plan' || command === 'upgrade-apply') {
          // Keep this RPC outside the writer queue so two projects can check each other concurrently.
          const crossProjectWorker = command === 'upgrade-plan' && capability === undefined && args.proof !== undefined
            ? await crossProjectUpgradeWorker(project, args.proof,
              (source, payload) => request(source, 'upgrade-plan-authority', payload, { capability: null, timeout: 5_000 }))
            : undefined;
          const actor = await serial(() => authorize(crossProjectWorker));
          if (!canDispatch()) throw Object.assign(new Error('loomd is switching releases'), { code: 'not-ready' });
          const sessions = () => serial(supervisor.upgradeSessions);
          if (command === 'upgrade-plan' && actor.role === 'worker') {
            result = { preflight: await upgradePreflight(project, args, runningRelease, sessions) };
          } else {
            const plan = await planUpgrade(project, args, runningRelease, sessions);
            if (command === 'upgrade-plan') {
              const checked = await checkUpgradeAttachments(project, plan);
              result = { ...checked, eligible: !checked.blockers.length };
            } else result = await serial(async () => {
              await authorize();
              if (!canDispatch()) throw Object.assign(new Error('loomd is switching releases'), { code: 'not-ready' });
              // Capture sessions started while the target was being verified.
              plan.sessions = await supervisor.upgradeSessions();
              const receipt = await beginUpgrade(project, plan, args.upgradeId, args.expectedUpgradeId);
              switching = true;
              return receipt;
            });
          }
        } else if (command === 'accounts-refresh' || command === 'rotate' && roleRotationTarget(args)) {
          const { pending } = await serial(async () => {
            if (!canDispatch()) throw Object.assign(new Error('loomd is switching releases'), { code: 'not-ready' });
            const actor = await authorize();
            return { pending: supervisor.handle(command, args, actor?.addr, { external: actor?.external }) };
          });
          result = await pending;
        } else {
          result = await serial(async () => {
            const readDeliveryCheck = command === 'delivery-admin' && args.action === 'check';
            if (readDeliveryCheck ? !activated || closing || switching : !canDispatch()) {
              throw Object.assign(new Error('loomd is switching releases'), { code: 'not-ready' });
            }
            const actor = await authorize();
            return supervisor.handle(command, args, actor?.addr, { external: actor?.external });
          });
        }
        socket.end(JSON.stringify({ ok: true, ...result }) + '\n');
        if (command === 'daemon-stop' || command === 'upgrade-apply') void stop();
      }
    });
  });

  function stop() {
    return closing ??= (async () => {
      canary.close();
      clearInterval(timer);
      server.close();
      await chain;
      await supervisor.shutdown();
      stopAgentState();
      try { markProjectShutdown(project, 'normal', process.env, Date.now()); }
      catch (error) { console.error(`global registry shutdown: ${error.message}`); }
      release();
      process.exit(0);
    })();
  }

  for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.once(signal, stop);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  chmodSync(path, 0o600);

  async function verifyAttachments() {
    try {
      attached = await supervisor.reattach(handoff.sessions);
      validateReattachment(handoff, { sessions: attached });
      stageReleaseCanary(project, handoff);
      ready = true;
    } catch (error) {
      attachmentError = error.message;
      console.error(attachmentError);
    }
  }

  let polling = false;
  let handoffCheckAt = 0;
  function poll() {
    if (polling || closing) return;
    let dispatch;
    try { dispatch = canDispatch(); }
    catch (error) {
      if (lastPollError?.message !== error.message) console.error(error.message);
      lastPollError = error;
      return;
    }
    if (!dispatch) {
      if (handoff && !switching && Date.now() >= handoffCheckAt) {
        handoffCheckAt = Date.now() + 1000;
        polling = true;
        void liveHandoff(project, handoff.id).then(live => {
          // The launcher can persist the outcome and exit while this probe is in flight.
          if (!live && !canDispatch()) void stop();
        }).catch(error => console.error(error.message)).finally(() => { polling = false; });
      }
      return;
    }
    void canary.tick();
    polling = true;
    void serial(() => canDispatch() && supervisor.tick()).then(() => { lastPollError = undefined; }, error => {
      lastPollError = error;
      console.error(error.message);
    }).finally(() => { polling = false; });
  }
  timer = setInterval(poll, pollInterval);
  poll();
  if (handoff && !recovering) await verifyAttachments();
}
