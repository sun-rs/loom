import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path';
import { CommandError as ErrorCode, resolveTarget } from '../cli/sessions.mjs';
import { projectOwnsSession, runtimeDirectory } from '../cli/project.mjs';
import { roles, rotatingRoles } from '../index/index.mjs';
import { writableAgent } from '../lib/agent-state/state.mjs';
import { hc, hcAt, tui, addressPattern } from '../inbox/tui.mjs';
import { deliveryId, messageIdPattern, payloadDigest } from '../inbox/message.mjs';
import claude from '../adapters/claude/index.mjs';
import { hcStatus } from '../adapters/hc-status.mjs';
import { nativeClaude } from './executables.mjs';
import { recordLifecycle } from '../handover/index.mjs';
import { generateBrief } from '../handover/brief.mjs';
import { extractOutstanding, firstActions } from '../handover/outstanding.mjs';
import { replyForDelivery } from '../inbox/reply-file.mjs';
import { eventPath, jsonRows, readText, syncDirectory, writeState } from './io.mjs';
import { bindOarTranscript, checkedTranscript, oarControl, oarDelivery, oarEndedTurn, oarSnapshot, trackOar } from './oar.mjs';
import { managedHookPath, openCodeExport, openTui, ownedPane, refreshOpenCode } from './tui.mjs';
import { tuiHolders } from './tui-holder.mjs';
import { verifyTuiHolderAttachment } from './tui-holder-attachment.mjs';
import { recoverNativeDelivery } from './recovery.mjs';
import { claudeAuthMode, spawnProfile, enforceDeny, readPolicy, readProjectAccountsConfig } from '../cli/policy.mjs';
import { headAt, linkTuiInputHead, saveTuiInputHead } from './turn-heads.mjs';
import { controlTui, wrapperFailedStart } from '../runtimes/tui/transport.mjs';
import { controlHello, requestControl } from '../tui/pty-control.mjs';
import { provesAgyRecovery } from '../tui/index.mjs';
import { attachHost } from './host-client.mjs';
import { attachCodexHolder, pipeTransport, useCodexHolder } from './codex-holder.mjs';
import { managedCliPath, releaseId, releaseRoot, upgradeState } from './release.mjs';
import { sessionMemoryBinding } from './session-memory-injection.mjs';
import { closeOarSession, closeTerminal, sessionDeadline } from '../lib/agent-session/lib/lifecycle.mjs';
import { resumeDeliveryEvidence } from '../lib/agent-session/lib/resume-deliveries.mjs';
import { checkClaudeBinding, checkClaudeResume, locateClaudeSlotTranscript, proveClaudeSlot } from './claude-slot.mjs';
import { validateCcpClaudeEntry } from './claude-ccp.mjs';
import { markSuperCleanExit, resolveAccountDir } from './global-registry.mjs';
import { claudeEntryProfile, freshHandoffCommand, nativeResumeCapability, needsClaudeRecoveryReview } from './resume-capabilities.mjs';
import { accountEnvironment, configuredSessionAccount, workerEnvironment } from './worker-environment.mjs';
import { claudeCompactionEvents, withClaudeTranscriptStops } from '../relay/sources.mjs';
import { rotationReasonText } from './rotation-policy.mjs';
import { visibleRoles } from './herdr-layout.mjs';
import { idleForRelease, isReleased, isThresholdRetirement, workerIdleSince } from './worker-retention.mjs';
import { processTable, projectSessionMemory, sameProcess } from './processes.mjs';
import { ownedHostChildren } from './session-close.mjs';
import { workerCheckpoint, workerCheckpointMismatch, workerCheckpointText, writeWorkerHandoff } from './worker-handoff.mjs';
import { requestedWorkerTier, storedWorkerTier } from '../lib/worker-tiers.mjs';
import { recordHostEvidence } from '../evidence/host.mjs';
import { hostGrantRow } from './host-grants.mjs';
import { agyAuthEvidence, expectedAgyAccount, legacyAgyLaunchDirectory } from './agy-auth.mjs';
import { boundAgentRow } from './agent-status.mjs';
import { accountCollector } from '../lib/account-runtime/collection.mjs';
import { hasClaudeAccountSelection } from '../lib/accounts/profiles.mjs';
import { roleCore, roleSkillVersion, skillModules } from '../lib/role-skill.mjs';

const runtimeIds = { codex: 'codex', agy: 'antigravity', claude: 'claude', opencode: 'opencode' };
const modes = new Set(['tui', 'headless']);
const guardedAbort = new Set(['codex', 'agy', 'opencode']);
const opencodeExportFailureLimit = 3;
const pipeRecoveryLimit = 4;
const pipeRecoveryWindow = 120_000;
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const temporaryRole = role => role === 'worker' || role === 'reviewer'; // Old ledgers may still contain retired sessions.
export const validInput = text => hasText(text) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text);
export const validDispatchReason = value => value === undefined ||
  validInput(value) && !/[\r\n]/.test(value) && Buffer.byteLength(value) <= 512;
function within(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function gitHead(cwd) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8', timeout: 5000 }).trim();
  } catch (error) {
    // Standalone workspaces have no Git baseline.
    if (error.status === 128) return null;
    throw error;
  }
}

function completedPane(terminal) {
  return terminal?.state === 'finished';
}

function inProjectDirectory(project, cwd) {
  const directory = realpathSync(cwd);
  if (!within(project, directory) || !statSync(directory).isDirectory()) {
    throw new ErrorCode('invalid-arguments', 'Session cwd must be a directory inside the project');
  }
  return directory;
}

function defaultTrustWorkspace(project, cwd) {
  if (cwd === project) return true;
  try {
    const worktrees = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
      cwd: project, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000,
    });
    return worktrees.split('\0\0').some(entry => entry.split('\0')[0] === `worktree ${cwd}`);
  } catch { return false; }
}

export function sessionLaunchId(row, job) {
  const generation = [job.host?.incarnation, job.paneBinding?.createdAt, job.paneBinding?.pid,
    job.revivals?.length, job.resumes?.length, job.hotswaps?.length];
  return row.addr + ':' + createHash('sha256').update(JSON.stringify(generation)).digest('hex').slice(0, 16);
}

export function ownedSessions(project, index, report, {
  open, exportOpenCode, openPane = openTui, getPane = ownedPane, callHc = hc, controller, layout, capabilities, hostGrants, memoryInjection,
  observeAccounts, observeAccountDiagnostics, observeAccountIncidents, accountBinding, accountStatusline, agentState, roleRoster,
} = {}) {
  const path = join(runtimeDirectory(project), 'sessions');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  syncDirectory(runtimeDirectory(project));
  const jobs = new Map();
  const running = new Map();
  const restored = new Set();
  const bindings = new Map();
  const activity = new Map();
  const retryAt = new Map();
  const unknownLiveness = new Set();
  const unavailableObservations = new WeakSet();
  const openCodeProofs = new Map();
  const rows = addr => index.query(addr ? { addr } : {});
  const rowFor = addr => addr ? rows(addr)[0] : undefined;
  const validateMemory = message => memoryInjection?.()?.requireVisible(
    sessionMemoryBinding(rowFor(message.target.addr), jobs.get(message.target.addr)), message);
  const liveCaller = addr => {
    const row = rowFor(addr);
    const job = jobs.get(addr);
    if (job && restored.has(addr) && row?.endedAt === null && roles.includes(row.role) && !job.stopping && !isReleased(job) &&
        !awaitingBrief(job) && !retiring(addr) && routeParent(addr)?.addr === addr) return row;
  };
  const file = addr => join(path, `${addr}.json`);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(?:loom|oar)-[0-9a-f-]{36}\.json$/.test(entry.name)) continue;
    const job = JSON.parse(readText(join(path, entry.name)));
    if (file(job.row.addr) !== join(path, entry.name) || !within(project, job.row.cwd)) throw new Error('Invalid stored session');
    if (storedWorkerTier(job) === 'host' && job.error) job.stopping = true;
    jobs.set(job.row.addr, job);
  }
  function observeAgyAuth(row, job, terminal) {
    if (row.cli !== 'agy' || row.endedAt != null) return;
    recordObservation(row.addr, () => {
      const accountDir = !job.account && !job.accountDir && legacyAgyLaunchDirectory(terminal, job.agyAuthLog);
      const expected = expectedAgyAccount(project, accountDir ? { ...job, accountDir } : job);
      const evidence = !expected ? 'unverified' : row.backend === 'headless' ?
        running.get(row.addr)?.agyAuth?.(expected) ?? 'unverified' : agyAuthEvidence(job.agyAuthLog, expected);
      if (job.agyAuth?.evidence !== evidence) {
        job.agyAuth = { evidence, at: Date.now() };
        save(job);
      }
    });
  }

  const relayPositions = new WeakMap();
  function recordObservation(addr, update) {
    try { update(); }
    catch (error) { report(`agent-state ${addr}: ${error.code ?? error.name}`); }
  }
  function observeHost(row, runtime) {
    if (!runtime?.session?.id) return;
    const observation = runtime.agentObservation?.();
    const records = runtime.rows ?? [];
    const offset = relayPositions.get(runtime) ?? 0;
    for (const record of records.slice(offset)) {
      if (record.addr !== row.addr || record.sessionId !== runtime.session.id || record.streamId !== runtime.streamId) continue;
      if (observation && !['turn-start', 'turn-end'].includes(record.type)) continue;
      recordObservation(row.addr, () => agentState.observeRelay(record, row.cli));
    }
    relayPositions.set(runtime, records.length);
    if (observation?.sessionId === runtime.session.id && observation?.streamId === runtime.streamId) {
      recordObservation(row.addr, () => agentState.observeHost(row.addr, row.cli, observation));
    }
  }
  function retireObservation(row, at) {
    recordObservation(row.addr, () => {
      if (row.backend === 'headless') agentState.retire(`oar:${row.addr}`, at);
      else if (row.pane) {
        const observed = agentState.lookup(row.pane);
        const binding = jobs.get(row.addr)?.paneBinding;
        if (observed && binding && observed.loomAddr === row.addr && observed.created === binding.createdAt &&
            observed.pid === binding.pid) agentState.retire(row.pane, at);
      }
    });
  }

  const save = job => writeState(file(job.row.addr), JSON.stringify(job) + '\n');
  const { accountOptions, accountCallbacks, reserveStatusline, refreshAccounts, clear: clearAccounts } =
    accountCollector(project, { jobs, save, report, events: addr => events(addr), accountBinding,
      observeAccounts, observeAccountDiagnostics, observeAccountIncidents });

  function legacySessions() {
    return rows().filter(row => row.endedAt === null && roles.includes(row.role) && jobs.has(row.addr) && !jobs.get(row.addr).stopping &&
      !capabilities?.hasSession(row.addr));
  }

  async function legacyPeerCaller(ancestors, eligible) {
    if (!ancestors.length) return;
    const chain = new Map(ancestors.map(process => [process.pid, process]));
    const matches = [];
    for (const addr of eligible) {
      const job = jobs.get(addr);
      if (!job) continue;
      const runtime = running.get(addr);
      const host = runtime?.identity ?? job.host?.identity;
      const pane = job.paneBinding;
      const proof = chain.get(host?.pid ?? pane?.pid);
      const child = job.host?.childPid ?? job.tui?.childPid;
      if (!proof || child && chain.get(child)?.parent !== proof.pid || capabilities?.hasSession(addr)) continue;
      const actor = liveCaller(addr);
      if (!actor) continue;
      if (job.legacyPeer) {
        if (job.legacyPeer.pid !== proof.pid || job.legacyPeer.birth !== proof.birth) continue;
      } else if (host) {
        if (!runtime?.hosted || runtime.endedAt != null || Math.floor(proof.startedAt / 1000) !==
            Math.floor(Date.parse(host.started) / 1000)) continue;
      } else {
        // hc's original creation clock is the only persisted start evidence in
        // old pane records. Confirm that pane before pinning the kernel birth.
        if (!Number.isFinite(pane.createdAt) || Math.abs(pane.createdAt - proof.startedAt) > 5000) continue;
        const terminal = await getPane(job, actor).catch(() => undefined);
        if (terminal?.state !== 'live' || terminal.pid !== pane.pid || terminal.created_ms !== pane.createdAt) continue;
      }
      matches.push({ actor, job, proof });
    }
    if (matches.length !== 1) return;
    const { actor, job, proof } = matches[0];
    if (!job.legacyPeer) {
      job.legacyPeer = { pid: proof.pid, birth: proof.birth };
      try { save(job); }
      catch (error) { delete job.legacyPeer; throw error; }
    }
    return actor;
  }

  function saveLaunchPaths(job) {
    if (job.launchPaths) return;
    const { backend, cli } = job.row;
    job.launchPaths = { cli: managedCliPath(project), release: releaseRoot,
      ...(backend === 'tui' && { hook: cli === 'opencode' ? join(releaseRoot, 'adapters', 'opencode', 'prompt-events') : managedHookPath(project, cli) }) };
    save(job);
  }
  function pathWarnings(row) {
    const job = jobs.get(row.addr);
    if (!job) return [];
    const launch = job.launchPaths;
    if (launch) return [
      ...(launch.cli && launch.cli !== managedCliPath(project) ? [{ kind: 'cli', path: launch.cli,
        reason: 'LOOM_BIN is pinned. Existing sessions cannot pick up new commands such as gate/escalate through upgrades. Use a successor.' }] : []),
      ...(launch.hook && launch.release && within(launch.release, launch.hook) && launch.release !== releaseRoot ?
        [{ kind: 'hook', path: launch.hook, reason: 'Hook is pinned to an older Loom release' }] : []),
    ];
    const upgrade = upgradeState(project);
    const upgradedAt = upgrade?.restart ? upgrade.lastUpgradeAt : upgrade?.phase === 'committed' ? upgrade.finishedAt : undefined;
    if (!upgradedAt || row.startedAt >= upgradedAt) return [];
    const shimBorn = row.cli === 'claude' && statSync(join(runtimeDirectory(project), 'hook.mjs'), { throwIfNoEntry: false })?.birthtimeMs;
    return [{ kind: 'cli', reason: 'Session uses a legacy CLI path. Existing LOOM_BIN cannot pick up gate/escalate through upgrades. Use a successor.' },
      ...(row.cli !== 'claude' && row.backend === 'tui' && !(shimBorn && shimBorn <= row.startedAt) ? [
        { kind: 'hook', reason: 'Session predates the serving release and uses a legacy hook path' },
      ] : [])];
  }
  const holders = tuiHolders(project, controller, save, report, async (addr, provider) => {
    const terminal = await managedHc('get', addr).catch(() => undefined);
    if (terminal?.state === 'live') return hcStatus(terminal, provider);
  });
  const events = addr => running.get(addr)?.rows ?? jsonRows(readText(eventPath(project, addr)));
  const deliveryAddress = row => row.backend === 'headless' ? `oar:${row.addr}` : row.addr;
  const deliveryRow = address => rowFor(address.replace(/^oar:/, ''));
  const deliverySnapshot = () => rows().flatMap(row => {
    const address = row.backend === 'headless' ? deliveryAddress(row) : row.pane;
    const value = address && agentState.lookup(address);
    return value ? [{ ...value, source: row.backend === 'headless' ? 'oar' : 'hc' }] : [];
  });
  function deliveryStatus(observed) {
    const row = rowFor(observed.loomAddr ?? observed.address.replace(/^oar:/, ''));
    const job = row && jobs.get(row.addr);
    if (!job || row.endedAt != null || job.stopping || isReleased(job) || job.hotswap) return;
    if (row.backend === 'headless') {
      const runtime = running.get(row.addr);
      if (!runtime || unavailableObservations.has(runtime) ||
          observed.sessionId !== runtime.session.id || observed.streamId !== runtime.streamId) return;
      return { ...observed, address: deliveryAddress(row), project: row.project };
    }
    const bound = boundAgentRow(row, address => address === observed.address ? observed : undefined, job);
    if (!bound) return;
    return { ...observed, address: row.addr, project: row.project, sessionId: observed.sessionId ?? row.sessionId,
      streamId: `hc:${job.paneBinding.createdAt}:${job.paneBinding.pid}` };
  }

  async function deliveryPane(observed) {
    const row = deliveryRow(observed.address);
    const job = row && jobs.get(row.addr);
    if (!job || row.endedAt != null || !row.pane || !agentState.hcOnline()) return;
    const current = agentState.lookup(row.pane);
    const bound = current && deliveryStatus(current);
    if (!bound || bound.streamId !== observed.streamId || bound.sessionId !== observed.sessionId ||
        bound.state !== observed.state || bound.turn !== observed.turn) return;
    const terminal = await terminalCall(job, 'get', row.pane).catch(() => undefined);
    if (terminal?.state !== 'live' || terminal.created_ms !== job.paneBinding.createdAt ||
        terminal.pid !== job.paneBinding.pid || terminal.address !== row.pane) return;
    return { row, job, terminal };
  }

  async function deliveryHcTarget(observed) {
    const pane = await deliveryPane(observed);
    if (!pane) return;
    const { row, job, terminal } = pane;
    if (['idle', 'done'].includes(observed.state) &&
        (terminal.reported === false || terminal.status?.state !== observed.state)) return { deferred: true };
    return { address: row.pane, binary: job.herdr?.hcCommand ?? process.env.LOOM_HC_BIN,
      ...(callHc !== hc && { submit: text => terminalCall(job, 'send', row.pane, text) }) };
  }

  async function recoverHcTarget(observed) {
    const pane = await deliveryPane(observed);
    if (!pane) return;
    const { row, job, terminal } = pane;
    if (row.cli !== 'agy' || job.tui?.transport !== 'holder-v3' || !row.sessionId ||
        !checkedTranscript(row.transcriptPath, row) ||
        Number.isSafeInteger(terminal.turn) && terminal.turn !== observed.turn ||
        terminal.status != null && hcStatus(terminal, row.cli)?.state !== 'working') return;
    const { session } = await holders.attach(job, row, terminal);
    const state = await session.readState({ passive: true });
    const recovery = { sessionId: row.sessionId, after: Math.max(terminal.created_ms,
      observed.workingSince ?? observed.since ?? 0, observed.turnFrame?.at ?? 0) };
    if (!state.ready || state.pending || !provesAgyRecovery(state.native, recovery) ||
        (state.host.humanInputAt ?? 0) > state.native.fullyIdleStop) return;
    return {
      stopAt: state.native.fullyIdleStop,
      async submit({ inputId, prompt }) {
        const receipt = await session.submit({ id: inputId, text: prompt, recovery, generation: state.host.generation, timeoutMs: 0 });
        if (receipt.kind === 'refused' && receipt.code !== 'id-conflict') return 'not-sent';
        return receipt.hostReceipt?.accepted === true ? 'returned' : 'unknown';
      },
    };
  }

  async function deliveryTranscript(address, attempt) {
    const row = deliveryRow(address);
    const expected = attempt.baseline?.sessionId ?? attempt.sessionId;
    const sessionId = row?.sessionId;
    if (!sessionId || expected && sessionId !== expected) return;
    if (row.backend === 'headless') {
      const runtime = running.get(row.addr);
      if (!expected || runtime?.session.id !== sessionId || runtime.streamId !== attempt.baseline?.streamId) return;
      const path = await getOarTranscript(runtime, row);
      if (path) {
        const observed = agentState.lookup(deliveryAddress(row));
        return { path, sessionId, complete: Boolean(!unavailableObservations.has(runtime) && observed?.streamId === attempt.baseline?.streamId &&
          writableAgent(observed) && Date.now() >= attempt.until) };
      }
      return;
    }
    const raw = row.pane && agentState.lookup(row.pane);
    const observed = raw && deliveryStatus(raw);
    // Some TUIs first publish their native ID on the opening turn. That
    // transcript can prove this attempt only on the same owned HC pane.
    if (!expected && (!observed || observed.streamId !== attempt.baseline?.streamId)) return;
    const path = row.cli === 'opencode' && row.transcriptPath === eventPath(project, row.addr) ?
      row.transcriptPath + '.native.json' : checkedTranscript(row.transcriptPath, row);
    if (!path) return;
    const settled = observed && agentState.hcOnline() && observed.streamId === attempt.baseline?.streamId &&
      Date.now() >= attempt.until;
    let complete = Boolean(settled && writableAgent(observed));
    if (settled && !complete && attempt.manualRetry && expected === sessionId && row.cli === 'agy') {
      const recovery = await recoverHcTarget(observed);
      complete = recovery?.stopAt >= attempt.until;
    }
    return { path, sessionId, complete };
  }

  function deliverySession(address) {
    const row = deliveryRow(address);
    const runtime = row && running.get(row.addr);
    const session = runtime?.session;
    if (!session?.id) return;
    const submit = action => async (text, { inputId }) => {
      const active = runtime.active?.();
      try {
        if (!runtime.hosted) {
          if (action === 'prompt') return session.prompt(text, { inputId });
          return session.steer(text, { inputId });
        }
        return await runtime.control(action, { id: inputId, text, active });
      } catch (error) {
        if (['status_mismatch', 'steer-unavailable'].includes(error.kind)) return { kind: 'rejected', code: 'busy' };
        throw error;
      }
    };
    const inspectDelivery = (record, attempt) => {
      const inputId = attempt.inputId;
      const binding = { id: inputId, target: targetBinding(row), attemptAt: attempt.sentAt,
        received: { sessionId: attempt.baseline.sessionId, streamId: attempt.baseline.streamId } };
      const observation = { events: events(row.addr), row };
      const exact = oarDelivery(binding, observation, { boundOnly: true });
      const legacy = !exact && !attempt.steering && attempt.transport !== 'not-sent' &&
        oarDelivery({ ...binding, id: record.id }, observation, { boundOnly: true });
      const ambiguous = legacy && record.attempts.some(prior => prior.inputId !== inputId && prior.transport !== 'not-sent' &&
        prior.baseline.sessionId === attempt.baseline.sessionId && prior.baseline.streamId === attempt.baseline.streamId &&
        legacy.at >= prior.sentAt && legacy.at <= prior.until);
      const native = exact ?? (!ambiguous && legacy);
      if (native?.at <= attempt.until) return { kind: 'found', at: native.at, nativeTurn: native.turnId };
      return { kind: attempt.transport === 'not-sent' ? 'absent' : 'unknown' };
    };
    return { id: session.id, records: () => session.records?.() ?? [], inspectDelivery,
      prompt: submit('prompt'), ...(session.steer && { steer: submit('steer') }) };
  }

  async function prepareDelivery(message) {
    if (message.memoryAccess) await validateMemory(message);
    if (message.target.backend !== 'tui') return;
    try { saveTuiInputHead(project, rowFor(message.target.addr), message); }
    catch (error) { report(error.message); }
  }

  function linkDeliveryReceipt(message) {
    if (message.target.backend !== 'tui' || !message.received) return;
    const row = rowFor(message.target.addr);
    try { if (row) linkTuiInputHead(project, row, message, { ...message.received, completion: message.completion }); }
    catch (error) { report(error.message); }
  }

  async function deliveryReply(address, criteria) {
    const row = deliveryRow(address);
    if (!row) return;
    if (row.backend === 'tui') {
      if (criteria.sessionId !== row.sessionId || !row.pane) return;
      return agentState.readReply(row.pane, criteria);
    }
    const observation = { events: events(row.addr), row };
    const first = { id: criteria.inputId, target: targetBinding(row), attemptAt: criteria.sentAt,
      received: { sessionId: criteria.sessionId, streamId: criteria.streamId } };
    const bound = transport.nativeDelivery(first, observation);
    if (bound?.completion?.body) return { text: bound.completion.body, ...bound.completion };
    if (criteria.deliveryId === first.id) return;
    const original = transport.nativeDelivery({ ...first, id: criteria.deliveryId }, observation);
    if (original?.completion?.body && (!bound || original.turnId === bound.turnId && original.streamId === bound.streamId)) {
      return { text: original.completion.body, ...original.completion };
    }
  }
  const transportReceipt = metadata => metadata && { transport: metadata.transport, reason: metadata.reason };
  const bound = (row, extra = {}) => ({ addr: row.addr, cwd: row.cwd, provider: row.cli,
    createdAt: row.startedAt, backend: row.backend, ...extra });
  const terminalCall = (job, ...args) => job.herdr && callHc === hc ? hcAt(job.herdr.hcCommand, ...args) : callHc(...args);

  async function managedHc(command, addr, ...args) {
    const job = jobs.get(addr);
    const row = job && rowFor(addr);
    if (!row || !row.pane) throw Object.assign(new Error(`No owned pane for ${addr}`), { kind: 'not_found' });
    const terminal = await terminalCall(job, 'get', row.pane);
    if (terminal.address !== row.pane || terminal.created_ms !== job.paneBinding?.createdAt ||
        terminal.pid !== job.paneBinding?.pid || realpathSync(terminal.cwd) !== row.cwd) throw new Error('hc pane identity changed');
    if (command === 'get') return { ...terminal, address: addr, labels: { 'loom-cli': row.cli } };
    return terminalCall(job, command, row.pane, ...args);
  }

  const local = tui(managedHc, async (binding, method, params, addr) => {
    if (binding.transport !== 'holder-v3') return controlTui(binding, method, params);
    const row = rowFor(addr);
    const job = jobs.get(addr);
    const pane = await getPane(job, row);
    if (!pane || completedPane(pane)) throw new Error('Owned holder pane is unavailable');
    const { session } = await holders.attach(job, row, pane);
    if (method === 'state') return session.readState();
    if (method === 'confirmations') return session.confirmations(params.id);
    if (['submit', 'interrupt', 'dialog'].includes(method)) return session[method](params);
    throw new Error('Unknown holder controller method');
  }, {
    lookup(target) {
      const row = rowFor(target.addr);
      const job = jobs.get(target.addr);
      if (!row || !job || !agentState.hcOnline() || isReleased(job) || job.stopping ||
          row.endedAt != null || row.cli !== target.provider) return;
      return boundAgentRow(row, agentState.lookup, job);
    },
    readReply: agentState.readReply,
  });
  const transport = {
    async inspect(target) {
      const row = rowFor(target.addr);
      if (target.backend === 'headless') {
        const runtime = running.get(target.addr);
        if (row?.endedAt == null) {
          try {
            await runtime?.pull?.();
            if (runtime) unavailableObservations.delete(runtime);
          } catch (error) {
            if (runtime) unavailableObservations.add(runtime);
            return { state: 'unknown', agent: null, events: [], row };
          }
          if (row) observeHost(row, runtime);
        }
        const job = jobs.get(target.addr);
        const retention = job?.retention;
        const hotswap = job?.hotswap;
        if (row && job) observeAgyAuth(row, job);
        const observed = row && runtime && boundAgentRow(row, agentState.lookup, job);
        const agent = !observed || hotswap || runtime?.stuck || job?.stopping || isReleased(job) ||
          observed.streamId !== runtime.streamId ? null : observed;
        const snapshot = oarSnapshot(runtime, events(target.addr), row?.endedAt != null || runtime?.endedAt != null, agent);
        return { ...snapshot,
          ...(row?.endedAt === null && hotswap &&
          { state: hotswap.resuming ? 'resuming' : 'hotswapping' }), ...(row?.endedAt === null && retention?.releasedAt != null &&
          { state: retention.resuming ? 'resuming' : 'released' }), ...(row?.endedAt === null && runtime?.stuck &&
          { state: 'stuck', reason: runtime.stuck.reason }), ...(row?.endedAt === null && jobs.get(row.addr)?.pipeRecovery?.exhausted &&
          { state: 'stuck', reason: 'codex-resume-exhausted' }),
          ...(row?.endedAt === null && unknownLiveness.has(row.addr) && { state: 'stuck', reason: 'liveness-unknown' }),
          hostIncarnation: runtime?.incarnation, row };
      }
      if (row?.endedAt != null) return { state: 'finished', provider: row.cli, tui: jobs.get(row.addr)?.tui,
        terminal: { cwd: row.cwd, address: target.addr },
        events: events(target.addr).filter(event => !event.agent_id &&
          (!row.sessionId || (event.session_id ?? event.conversationId) === row.sessionId)) };
      const job = jobs.get(target.addr);
      const transcriptPath = row?.cli === 'opencode' && row.transcriptPath === eventPath(project, row.addr) ?
        row.transcriptPath + '.native.json' : checkedTranscript(row?.transcriptPath, row);
      let snapshot;
      try {
        snapshot = await local.inspect({ ...target, tui: job?.tui, sessionId: row?.sessionId, transcriptPath });
      } catch {
        return { state: 'unknown', agent: null, events: [], row };
      }
      return snapshot;
    },
    sameTurn(frame, current) {
      return frame?.streamId ? current?.streamId === frame.streamId && current?.sinceSeq === frame.sinceSeq :
        Boolean(frame && local.sameTurn(frame, current));
    },
    interruptOutcome(message, observation) {
      return message.active?.streamId ? oarEndedTurn(message.active, observation) :
        local.interruptOutcome(message, observation);
    },
    nativeDelivery(message, observation, options) {
      if (message.target.backend !== 'headless') {
        const row = rowFor(message.target.addr);
        // A stopped pane can still have an owned transcript with the original input.
        const snapshot = options?.receiptOnly && !observation.transcriptPath && row?.sessionId && row.cli === message.target.provider ?
          { ...observation, provider: row.cli, sessionId: row.sessionId, transcriptPath: checkedTranscript(row.transcriptPath, row) } : observation;
        const native = local.nativeDelivery(message, snapshot, options);
        try { if (row) linkTuiInputHead(project, row, message, native); }
        catch (error) { report(error.message); }
        return native;
      }
      const recorded = oarDelivery(message, observation, { boundOnly: true });
      const completion = recorded?.completion;
      const row = rowFor(message.target.addr);
      if (completion?.outcome?.kind === 'completed' && !completion.body) {
        let body;
        let replySource = 'native transcript';
        if (['codex', 'agy'].includes(row?.cli)) {
          const native = recoverNativeDelivery(row, message)?.completion;
          if (native?.sessionId === completion.sessionId &&
              (row.cli === 'agy' || !completion.nativeTurnId || completion.nativeTurnId === native.nativeTurnId)) body = native.body;
        } else if (row?.cli === 'opencode') {
          const proof = openCodeProofs.get(row.addr);
          if (proof?.turnId === completion.turnId) {
            body = proof.events?.find(event => event.session_id === completion.sessionId &&
              event.deliveryId === message.id && event.hook_event_name === 'Stop')?.last_assistant_message;
            replySource = 'OpenCode session export';
          }
        }
        if (body && (!completion.unconfirmedBody || completion.unconfirmedBody.trim() === body.trim())) {
          const { noReply, unconfirmed, unconfirmedBody, ...verified } = completion;
          return { ...recorded, completion: { ...verified, body, replySource } };
        }
      }
      return recorded;
    },
    plan: (provider, mode) => local.plan(provider, mode),
    async interrupt(message, _keys, observation) {
      if (!canInterrupt(message.target)) throw Object.assign(new Error('Target does not support guarded interruption'), { kind: 'input-refused' });
      if (message.target.backend === 'tui') return local.interrupt(message, observation);
      const runtime = running.get(message.target.addr);
      return runtime.hosted ? runtime.control('abort', message) : oarControl(runtime, 'abort', message);
    },
    async recoverAttempt(message, observation) {
      const runtime = running.get(message.target.addr);
      if (!runtime?.hosted || observation.state === 'finished') return;
      const stopping = message.phase === 'stopping';
      if (runtime.incarnation !== (stopping ? message.hostStopAttempt : message.hostAttempt)) return;
      const action = stopping ? 'abort' : message.mode === 'steer' ? 'steer' : 'prompt';
      return runtime.receipt(action, message.id);
    },
  };

  function rememberUserPrompt(addr, snapshot, at) {
    const job = jobs.get(addr);
    const prompt = snapshot?.userPrompt;
    if (!job || !snapshot) return prompt;
    const previous = job.userPrompt;
    if (!prompt) {
      if (previous && snapshot.state !== 'unknown') {
        delete job.userPrompt;
        save(job);
      }
      return;
    }
    const since = previous?.kind === prompt.kind &&
      !(prompt.source === 'native' && previous.source === 'native' && prompt.since > previous.since) ?
      previous.since : Math.min(prompt.since ?? at, at);
    const current = { ...prompt, since };
    if (JSON.stringify(previous) !== JSON.stringify(current)) {
      job.userPrompt = current;
      save(job);
    }
    return current;
  }

  function rememberLiveness(addr, result) {
    const job = jobs.get(addr);
    if (!job || !result) return;
    const { health, screenFailure, lastProgressAt } = result;
    const persisted = health && { ...health };
    if (persisted) delete persisted.zeroProgressMs;
    const previous = job.liveness;
    if (JSON.stringify([previous?.health, previous?.screenFailure]) === JSON.stringify([persisted, screenFailure])) return;
    job.liveness = { health: persisted, screenFailure, lastProgressAt, observedAt: result.observedAt };
    save(job);
  }

  function targetBinding(row) {
    const job = jobs.get(row.addr);
    if (!job) throw new ErrorCode('not-found', `Session is not managed by this daemon: ${row.addr}`);
    return bindings.get(row.addr) ?? bound(row, { ...job.paneBinding, tui: transportReceipt(job.tui) });
  }

  function requestedMode(binding, mode, active) {
    if (mode !== 'steer') return mode;
    if (!active) return 'queue';
    if (binding.backend === 'headless') return running.get(binding.addr)?.session.steer && binding.provider !== 'agy' ? 'steer' : 'queue';
    return 'queue';
  }

  function canInterrupt(binding) {
    return binding.backend === 'headless' ? guardedAbort.has(binding.provider) :
      ['loom-pty', 'holder-v3'].includes(jobs.get(binding.addr)?.tui?.transport) && binding.provider !== 'opencode';
  }

  async function finish(job, row, at = Date.now(), exit) {
    if (exit && !job.stopping && !job.exit) {
      const code = exit.code ?? exit.exit_code ?? exit.exitCode;
      job.exit = { status: 'exited', since: Math.max(row.startedAt, at), code: Number.isSafeInteger(code) ? code : null,
        reason: exit.reason ?? `Native CLI exited${Number.isSafeInteger(code) ? ` with code ${code}` : ' (exit code unavailable)'}` };
      save(job);
    }
    openCodeProofs.delete(row.addr);
    clearAccounts(row.addr);
    holders.detach(job.tui);
    if (row.endedAt === null) {
      try { capabilities?.revokeSession(row.addr); }
      catch (error) { report(`Could not remove finished session capability for ${row.addr}: ${error.code ?? 'filesystem error'}`); }
    }
    const final = row.endedAt === null ? index.update(row.addr, { endedAt: Math.max(row.startedAt, at) }) : row;
    retireObservation(row, final.endedAt);
    releaseHostReservation(job);
    if (job.hostGrant && !job.hostEvidencePath) {
      const evidence = await recordHostEvidence(project, hostGrantRow(final, job.hostGrant), job.hostGrant, events(row.addr));
      job.hostEvidencePath = evidence.path;
      save(job);
    }
    try { layout?.clear(final); }
    catch (error) { report(`Herdr layout ${row.addr}: ${error.message}`); }
    if (!temporaryRole(row.role) && final.transcriptPath && !job.endRecorded) {
      const result = await recordLifecycle(project, final, { kind: 'exited', at: final.endedAt, eventId: `${row.addr}:exit` },
        { locate: false }).catch(error => report(error.message));
      if (result?.status === 'recorded') { job.endRecorded = true; save(job); }
    }
    return final;
  }

  function requireLive(row) {
    if (row.endedAt !== null) throw new ErrorCode('not-ready', `Session has ended: ${row.addr}`);
  }

  const retiring = addr => roleRoster?.().retired.has(addr);
  const stagedRotation = job => job?.roleRotationAttempt && roleRoster?.().retired.get(job.handoverFrom) !== job.row.addr;
  function successorOf(addr) {
    const successor = roleRoster?.().retired.get(addr);
    if (successor) return jobs.get(successor);
    return [...jobs.values()].find(job => job.handoverBound && job.handoverFrom === addr);
  }

  const awaitingBrief = job => (stagedRotation(job) || job?.handoverAck && !job.handoverBound) &&
    !job.stopping && !job.handoverFailure;

  function routeParent(addr) {
    const row = rowFor(addr);
    if (!row || !row.role || temporaryRole(row.role)) return row;
    let current = row;
    let live = row.endedAt === null ? row : undefined;
    for (let next = successorOf(current.addr); next; next = successorOf(current.addr)) {
      current = rowFor(next.row.addr);
      if (current.endedAt === null) live = current;
    }
    if (current.endedAt === null) return current;
    if (retiring(addr)) return current;
    return rows().findLast(candidate => candidate.role === current.role && candidate.project === current.project &&
      candidate.startedAt > current.startedAt && candidate.endedAt === null && restored.has(candidate.addr) &&
      !awaitingBrief(jobs.get(candidate.addr)) && !jobs.get(candidate.addr)?.stopping &&
      !jobs.get(candidate.addr)?.handoverFailure) ?? live ?? current;
  }

  function checkRotation(name, role, successor) {
    if (temporaryRole(role)) return;
    const rolePending = roleRoster?.().pending;
    if ([...(rolePending?.values() ?? [])].some(({ plan }) => plan.previous.project === name)) {
      throw new ErrorCode('rotation-in-progress', 'A managed role rotation is in progress');
    }
    const pending = index.rotations().find(item => item.project === name && item.successor !== successor &&
      item.verifiedAt === null && item.failedAt === null);
    if (pending) throw new ErrorCode('rotation-in-progress', `${pending.role} rotation to ${pending.successor} awaits a verified report`);
  }

  function beginRotation(job, old) {
    if (!job.handoverAck) return;
    const { addr: successor, project: name, role } = job.row;
    const pending = index.beginRotation({ successor, predecessor: old.addr, project: name, role, startedAt: Date.now() });
    if (pending) throw new ErrorCode('rotation-in-progress', `${pending.role} rotation to ${pending.successor} awaits a verified report`);
  }

  function bindSuccessor(old, row, beforeBind) {
    const job = jobs.get(row.addr);
    if (!old || !job || job.handoverFailure || !restored.has(row.addr) || temporaryRole(old.role) || old.role !== row.role ||
        old.project !== row.project || !(old.startedAt < row.startedAt) || row.endedAt !== null ||
        job.handoverFrom && job.handoverFrom !== old.addr ||
        beforeBind && awaitingBrief(job) ||
        successorOf(old.addr) && successorOf(old.addr) !== job) {
      throw new ErrorCode('invalid-arguments', 'Handover requires a newer bound session of the same resident role and project');
    }
    checkRotation(row.project, row.role, row.addr);
    const notice = beforeBind?.();
    if (job.handoverBound) return;
    const previous = job.handoverFrom;
    job.handoverFrom = old.addr;
    job.handoverBound = true;
    job.handoverReportId = notice?.id ?? job.firstId;
    job.handoverBoundAt = Date.now();
    try { save(job); }
    catch (error) {
      job.handoverFrom = previous;
      delete job.handoverBound;
      delete job.handoverReportId;
      delete job.handoverBoundAt;
      throw error;
    }
    beginRotation(job, old);
    if (job.handoverAck) index.bindRotation(row.addr, job.handoverBoundAt);
  }

  function finalizeV2(job) {
    if (!job.rotationV2Finalized) {
      job.rotationV2Finalized = true;
      try { save(job); }
      catch (error) { delete job.rotationV2Finalized; throw error; }
    }
  }

  async function publishSuccessor(job) {
    if (job.herdr && !job.herdrPublished) {
      const row = rowFor(job.row.addr);
      const terminal = await getPane(job, row);
      if (!terminal || completedPane(terminal)) throw new ErrorCode('not-ready', 'Herdr successor is no longer live');
      await layout?.publish(row, terminal);
      job.herdrPublished = true;
      save(job);
    }
  }

  async function retirePredecessor(job, retireRotation) {
    if (!job.handoverBound || job.rotationV2 && !job.rotationV2Finalized) return;
    const old = rowFor(job.handoverFrom);
    await publishSuccessor(job);
    if (old?.endedAt !== null || !jobs.has(old.addr)) return;
    const successor = routeParent(old.addr);
    if (successor.addr === old.addr || successor.endedAt !== null) return;
    if (job.selfRotationId && retireRotation) return retireRotation(old, job);
    return stop(old);
  }

  function resolve(target, caller, { latestTask = false, projectScoped = false } = {}) {
    const sessions = projectScoped ? rows().filter(row => projectOwnsSession(project, row)) : rows();
    const actor = caller && sessions.find(row => row.pane === caller || row.addr === caller);
    const eligible = row => projectScoped || !actor || actor.project === row.project;
    const exact = sessions.find(row => row.pane === target || row.addr === target);
    if (exact) return exact;
    if (latestTask && !roles.includes(target)) {
      const attempts = sessions.filter(row => row.role === 'worker' && row.task === target && eligible(row));
      if (attempts.length && (projectScoped || new Set(attempts.map(row => row.project)).size === 1)) return attempts.at(-1);
    }
    if (!rotatingRoles.includes(target) && target !== 'super') return resolveTarget(sessions, target, projectScoped ? undefined : actor?.addr);
    const live = sessions.filter(row => row.role === target && row.endedAt === null && eligible(row) &&
      !awaitingBrief(jobs.get(row.addr)) && !jobs.get(row.addr)?.stopping && !jobs.get(row.addr)?.handoverFailure &&
      routeParent(row.addr)?.addr === row.addr);
    if (!live.length) throw new ErrorCode('not-found', `No live session matches ${target}`);
    if (live.length > 1) throw new ErrorCode('ambiguous-target', `Multiple live sessions match ${target}: ${live.map(row => row.addr).join(', ')}`);
    return live[0];
  }

  function checkClaudeLaunch(backend, entry) {
    if (entry != null) validateCcpClaudeEntry(entry);
    if (backend === 'headless' ? !open : openPane === openTui) nativeClaude();
    else validateCcpClaudeEntry(process.env.LOOM_CLAUDE_BIN ?? process.env.OAR_CLAUDE_BIN);
  }

  async function prepareJob(input, caller, checkBarrier, occupies, handoverState, selfHandoff) {
    const resumeSession = input['resume-session'];
    const validPrompt = resumeSession !== undefined || selfHandoff?.roleRotationAttempt
      ? (input.prompt === undefined || validInput(input.prompt))
      : validInput(input.prompt);
    if (!roles.includes(input.role) || !hasText(input.cwd) || !validPrompt ||
        (resumeSession !== undefined && (typeof resumeSession !== 'string' || !messageIdPattern.test(resumeSession) ||
          temporaryRole(input.role) || input['handover-from'] !== undefined)) ||
        (input.parent !== undefined && !hasText(input.parent)) ||
        (input['trust-workspace'] !== undefined && typeof input['trust-workspace'] !== 'boolean') ||
        (input['expect-red'] !== undefined && (input.role !== 'worker' || typeof input['expect-red'] !== 'boolean')) ||
        (input.integration !== undefined && (input.role !== 'worker' || typeof input.integration !== 'boolean')) ||
        (input['keep-warm'] !== undefined && (input.role !== 'worker' || typeof input['keep-warm'] !== 'boolean')) ||
        (input.reason !== undefined && (input.role !== 'worker' || !validDispatchReason(input.reason))) ||
        (input.tier !== undefined && input.role !== 'worker') ||
        (input.cli !== undefined && !Object.hasOwn(runtimeIds, input.cli)) ||
        (input.mode !== undefined && !modes.has(input.mode)) ||
        (input.defaultMode !== undefined && !modes.has(input.defaultMode)) ||
        (input.deliver !== undefined || input.barrier !== undefined) &&
          (input.role !== 'worker' || !['stream', 'barrier'].includes(input.deliver) ||
            (input.deliver === 'barrier' ? !addressPattern.test(input.barrier ?? '') : input.barrier !== undefined)) ||
        ['model', 'effort'].some(key => input[key] !== undefined && !hasText(input[key])) ||
        (input.role === 'worker' || input.task !== undefined) && !addressPattern.test(input.task ?? '') ||
        (input.role === 'worker' || input.wave !== undefined) && !addressPattern.test(input.wave ?? '')) {
      throw new ErrorCode('invalid-arguments', 'spawn requires role, cwd and prompt. Workers require task and wave. Barrier delivery requires a set ID.');
    }
    const workerTier = input.role === 'worker' ? requestedWorkerTier(input) : undefined;
    const integration = workerTier === 'integration';
    const cwd = inProjectDirectory(project, input.cwd);
    const predecessor = input['handover-from'] && rowFor(input['handover-from']);
    if (input['handover-from'] !== undefined && (!predecessor || !jobs.has(predecessor.addr) ||
        temporaryRole(input.role) || predecessor.role !== input.role ||
        input.parent && input.parent !== predecessor.addr || successorOf(predecessor.addr))) {
      throw new ErrorCode('invalid-arguments', '--handover-from requires an unreplaced managed address of the same resident role');
    }
    const actor = caller && rows().find(row => row.pane === caller || row.addr === caller);
    const parent = predecessor ?? (input.parent ? resolve(input.parent, caller) : actor);
    if (input.role === 'worker' && actor?.role === 'leader' && parent?.addr !== actor.addr) {
      throw new ErrorCode('forbidden', 'Leader must be the parent of its Workers');
    }
    const existing = new Set(rows().map(row => row.project));
    const name = parent?.project ?? (existing.size === 1 ? existing.values().next().value : project);
    if (predecessor && !selfHandoff?.roleRotationAttempt) checkRotation(name, input.role);
    const deliver = input.role === 'worker' ? input.deliver ?? 'stream' : undefined;
    let gate;
    if (deliver === 'barrier') {
      if (parent?.endedAt === null) gate = (await transport.inspect(targetBinding(parent))).active;
      await checkBarrier(parent?.addr ?? null, name, input.barrier, gate);
    }
    const { requested, selected, deny, warnings, fastRequested, trustWorkspace } = spawnProfile(project,
      input.role === 'worker' ? { ...input, workerCaller: caller ?? null } : input, addr => routeParent(addr)?.addr, occupies);
    const { cli, mode, model, effort } = selected;
    if (cli === 'claude') {
      if (resumeSession && (hasClaudeAccountSelection(readProjectAccountsConfig(project)) ||
          rows().some(row => row.cli === 'claude' && row.sessionId === resumeSession))) {
        throw new ErrorCode('resume-mismatch', 'Use loom resume for Claude sessions with a registered account');
      }
      checkClaudeLaunch(mode);
    }
    const claudeRotation = cli === 'claude' && selfHandoff?.roleRotationAttempt
      ? jobs.get(predecessor.addr) : undefined;
    const account = claudeRotation ? claudeRotation.account : configuredSessionAccount(project, cli);
    let claudeConfigDir;
    let claudeIdentity;
    if (claudeRotation) {
      // Older jobs recorded the launch directory only as accountDir.
      claudeConfigDir = claudeRotation.claudeConfigDir === undefined
        ? claudeRotation.accountDir ?? null : claudeRotation.claudeConfigDir;
      if (account) {
        await checkClaudeBinding(readProjectAccountsConfig(project), claudeRotation, cwd);
        claudeIdentity = claudeRotation.claudeIdentity;
      }
    } else if (cli === 'claude') {
      claudeConfigDir = account?.configDir ?? (process.env.CLAUDE_CONFIG_DIR || null);
      if (account) claudeIdentity = await proveClaudeSlot(account, cwd);
    }
    if ((integration || workerTier === 'host') && mode !== 'headless') {
      throw new ErrorCode('invalid-arguments', `The ${workerTier} tier requires a headless Worker`);
    }
    if (workerTier === 'host' && input['keep-warm']) throw new ErrorCode('invalid-arguments', 'Host grants are limited to a card and cannot keep a Worker warm');
    const addr = `${mode === 'headless' ? 'oar' : 'loom'}-${randomUUID()}`;
    const runtimeId = mode === 'tui' ? `${cli}-tui` : runtimeIds[cli];
    let resumedTranscript;
    if (resumeSession && cli === 'claude') {
      const located = await claude.transcript.locate({ sessionId: resumeSession, cwd }).catch(() => null);
      if (located) {
        try { resumedTranscript = checkedTranscript(realpathSync(located), { cwd, cli, sessionId: resumeSession }); }
        catch { /* Transcript may not yet be accessible. */ }
      }
    }
    const row = { addr, role: input.role, project: name, task: input.task, wave: input.wave,
      backend: mode, runtimeId, cli, model, effort, cwd, baseCommit: gitHead(cwd), parent: parent?.addr ?? null,
      ...(resumeSession && { sessionId: resumeSession }),
      ...(resumedTranscript && { transcriptPath: resumedTranscript }),
      startedAt: [...jobs.values()].reduce((at, job) => Math.max(at, job.row.startedAt + 1), Date.now()) };
    const herdr = mode === 'tui' && visibleRoles.includes(row.role) ? await layout?.placement(row) : undefined;
    if (herdr && !predecessor && rows().some(old => old.role === row.role && old.endedAt === null)) {
      throw new ErrorCode('invalid-arguments', `A live ${row.role} already occupies its slot. Supply --handover-from.`);
    }
    let prompt = input.prompt;
    let handoverAck;
    let handoverDigest;
    let compactHandover;
    let handoverItems;
    if (predecessor && !selfHandoff?.roleRotationAttempt) {
      const { brief } = selfHandoff?.automatic ? { brief: selfHandoff.note } : await generateBrief({ role: input.role, project: name, projectDir: project, from: predecessor.addr,
        index, locate: false });
      if (!temporaryRole(input.role)) {
        handoverAck = `HANDOVER-ACK ${randomUUID()}`;
        const state = !selfHandoff?.automatic && (input.role === 'leader' || selfHandoff) ? `\n\n${handoverState(predecessor)}` : '';
        const note = extractOutstanding(selfHandoff?.urgent ? undefined : selfHandoff?.note);
        const startup = extractOutstanding(prompt);
        handoverItems = [...new Set([...firstActions(selfHandoff?.note), ...firstActions(prompt)])];
        if (!handoverItems.length) throw new ErrorCode('rotation-note-required', 'Write the first action in the handover brief.');
        const judgment = selfHandoff?.notePath && !selfHandoff.urgent ?
          `\n\n## 交班判断\n${selfHandoff.notePath}\n原因：${rotationReasonText(selfHandoff.reason)}\n\n${note.background}` : '';
        const outstanding = handoverItems.length ? handoverItems.map(item => '- ' + item).join('\n') : '无';
        const complete = `## Do now\n${outstanding}\n\n${brief.trimEnd()}${state}${judgment}${selfHandoff?.facts ? '\n\n' + selfHandoff.facts : ''}\n\n## 启动指令\n${startup.background}\n\n## 交接确认\n${handoverAck}\n`;
        handoverDigest = payloadDigest(complete);
        compactHandover = mode === 'tui';
        prompt = compactHandover ? complete : [
          `交接简报位于 ${project}。模式 ${selfHandoff?.v2 ? 'v2' : '旧模式'}。`,
          replyForDelivery(project, complete, 0), skillModules(['successor']).text,
        ].join('\n\n');
      } else {
        prompt = `先读前任简报及任务指定的交接记录，再开始接管。\n\n${brief.trimEnd()}\n\n## 启动指令\n${prompt}`;
      }
    }
    const heading = '## Loom role guidance\n低频参考文件相对于 $LOOM_SKILL_ROOT。';
    let checkpoint;
    if (row.role === 'worker') {
      const card = `${row.task}\n${input.prompt}`;
      checkpoint = await workerCheckpoint(project, row, card);
      let memory;
      try { memory = await memoryInjection?.()?.legacyWorkerPrompt(row, card); }
      catch (error) { report(`Worker memory unavailable: ${error.message}`); }
      const conventions = `## Loom task conventions\n任务 ${row.task}，工作目录 ${row.cwd}。低频参考文件相对于 $LOOM_SKILL_ROOT。`;
      prompt = [prompt, conventions, roleCore(row.role),
        '## Loom dispatch baseline\n' + workerCheckpointText(checkpoint),
        integration && skillModules(['worker-integration']).text, memory].filter(Boolean).join('\n\n');
    } else if (!resumeSession && !selfHandoff?.roleRotationAttempt && !selfHandoff?.automatic) {
      prompt = `${heading}\n${roleCore(row.role)}\n\n## Startup request\n${prompt}`;
      if (rotatingRoles.includes(row.role)) {
        try { prompt = (await memoryInjection?.()?.legacySeniorPrompt(row) ?? '') + prompt; }
        catch (error) { report(`Project memory unavailable: ${error.message}`); }
      }
    }
    if (compactHandover) {
      // Readers must open this briefing to verify its facts and acknowledgement.
      // Keep the dispatch itself compact even with a long role core or memory.
      handoverDigest = payloadDigest(prompt);
      const pointer = replyForDelivery(project, prompt, 0);
      prompt = [`${pointer} ($LOOM_PROJECT, ${selfHandoff?.v2 ? 'v2' : 'legacy'})`,
        skillModules(['successor']).text].join('\n\n');
    }
    const fast = selfHandoff?.inheritFast ? jobs.get(predecessor.addr)?.fast : selected.fast;
    const requestedFast = selfHandoff?.inheritFast ? jobs.get(predecessor.addr)?.fastRequested : fastRequested;
    const job = { row, ...(prompt !== undefined && { firstId: randomUUID(), prompt }),
      ...(resumeSession === undefined && { roleSkillVersion }), gate, requested, deny, release: releaseId(),
      accountDir: claudeRotation?.accountDir ?? account?.configDir ?? resolveAccountDir(cli),
      ...(cli === 'claude' && { claudeConfigDir, launchEntry: validateCcpClaudeEntry() }),
      ...(claudeIdentity && { claudeIdentity }),
      ...(account && { account, accountRef: account.accountRef }),
      ...(account && cli === 'codex' && { codexHome: account.configDir }),
      ...(resumeSession && { resumeNativeId: resumeSession }),
      ...(needsClaudeRecoveryReview(row) && { claudeRecoveryProfile: claudeEntryProfile(cwd, process.env, claudeConfigDir) }),
      ...(actor && jobs.has(actor.addr) && { sender: targetBinding(actor) }),
      ...(row.role === 'worker' && { isolatedWorkerHome: workerTier !== 'host', workerTier }),
      ...(input['keep-warm'] && { retention: { keepWarm: true } }),
      ...(integration && { integration: true }),
      ...(cli === 'claude' && mode === 'tui' && { autoTrustWorkspace: input['trust-workspace'] ??
        (trustWorkspace && defaultTrustWorkspace(project, cwd)) }),
      ...(warnings.length && { warnings }),
      ...(requestedFast !== undefined && { fastRequested: requestedFast }),
      ...(fast !== undefined && { fast }),
      ...(predecessor && { handoverFrom: predecessor.addr,
        rotationReason: selfHandoff?.reason ?? (input.profileChoice !== undefined ? 'switch' : 'handover') }),
      ...(herdr && { herdr }),
      ...(handoverAck && { handoverAck, handoverDigest, rotationFacts: selfHandoff?.expectedFacts }),
      ...(handoverItems?.length && { handoverItems }),
      ...(selfHandoff?.roleRotationAttempt && { roleRotationAttempt: selfHandoff.roleRotationAttempt }),
      ...(selfHandoff?.id && { selfRotationId: selfHandoff.id }),
      ...(selfHandoff?.v2 && { rotationV2: true, rotationPhase: selfHandoff.phase,
        ...(selfHandoff.noteReview && { rotationNoteReview: selfHandoff.noteReview }) }),
      ...(compactHandover && { compactHandover }),
      ...(row.role === 'worker' && { cardStart: headAt(cwd), card: input.prompt, checkpoint }),
      ...(input['expect-red'] !== undefined && { expectRed: input['expect-red'] }),
      ...(deliver && { deliver, ...(input.barrier && { barrier: input.barrier }) }),
      ...(cli === 'opencode' && mode === 'tui' && { plannedNativeId: `ses_${randomUUID().replaceAll('-', '')}` }) };
    await memoryInjection?.()?.prepare(job, input.prompt ?? '', sessionMemoryBinding(actor, jobs.get(actor?.addr)));
    if (workerTier === 'host') {
      job.pendingHostGrant = hostGrants.prepare(row, policyAllowsHost(row));
      job.prompt += `\n\nTrusted host grant${job.pendingHostGrant.unconfined ? ' (unconfined, no outer Seatbelt)' : ''} for this card. Use absolute native CLI paths. Keep credentials, CCP, Solars, the Loom main worktree and installed releases outside the task. Run only the authorized work and end the card with a conclusion.`;
    }
    if (row.role === 'worker') job.scheduleRequest = {
      role: row.role, cwd, task: row.task, wave: row.wave, cli, model, effort, mode, deliver,
      prompt: input.prompt, ...(row.parent && { parent: row.parent }),
      ...(job.fast !== undefined && { fast: job.fast }),
      ...(job.barrier && { barrier: job.barrier }),
      tier: workerTier,
      ...(job.integration && { integration: true }),
      ...(input['keep-warm'] && { 'keep-warm': true }),
      ...(input.reason && { reason: input.reason }),
      ...(job.autoTrustWorkspace !== undefined && { 'trust-workspace': job.autoTrustWorkspace }),
      ...(job.expectRed !== undefined && { 'expect-red': job.expectRed }),
    };
    return job;
  }

  function persistJob(job) {
    save(job);
    jobs.set(job.row.addr, job);
  }

  function policyAllowsHost(row) {
    const waves = readPolicy(project, { optional: true }).roles?.worker?.tiers;
    return waves && Object.hasOwn(waves, row.wave) && waves[row.wave] === 'host';
  }

  function authorizeHostLaunch(job) {
    if (!job.pendingHostGrant) return;
    if (job.stopping || job.error) throw new ErrorCode('not-ready', 'Host launch was cancelled');
    hostGrants.reserve(hostGrantRow(job.row, job.pendingHostGrant), policyAllowsHost(job.row), job.pendingHostGrant.id);
  }

  function confirmHostLaunch(job) {
    if (!job.pendingHostGrant) return;
    if (job.stopping || job.error) throw new ErrorCode('not-ready', 'Host launch was cancelled');
    job.hostGrant = hostGrants.claim(hostGrantRow(job.row, job.pendingHostGrant), policyAllowsHost(job.row), job.pendingHostGrant.id);
    delete job.pendingHostGrant;
    save(job);
  }

  function releaseHostReservation(job) {
    if (!job.pendingHostGrant) return;
    hostGrants.release(hostGrantRow(job.row, job.pendingHostGrant), job.pendingHostGrant.id);
    delete job.pendingHostGrant;
    save(job);
  }

  function runtimeSelection(row) {
    const runtime = running.get(row.addr)?.session;
    const job = jobs.get(row.addr);
    const selected = { cli: row.cli, model: row.model, effort: row.effort, mode: row.backend,
      ...(job?.fast !== undefined && { fast: job.fast }) };
    const effective = { ...selected, model: runtime?.model?.()?.value ?? null, effort: runtime?.effort?.()?.value ?? null };
    if (job?.fast !== undefined) effective.fast = null;
    const unverified = Object.keys(selected).filter(key => effective[key] == null);
    const differences = Object.keys(selected).filter(key => effective[key] != null && effective[key] !== selected[key]);
    const transport = job?.tui ?? job?.host;
    return { selected, effective, differences, unverified,
      ...(job?.authMode && { authMode: job.authMode }),
      ...(job?.fastRequested !== undefined && { fastRequested: job.fastRequested }),
      ...(job?.warnings?.length && { warnings: job.warnings }),
      ...(transport?.transport && { transport: transport.transport, ...(transport.reason && { transportReason: transport.reason }) }) };
  }

  function recordPipeRecovery(job) {
    if (job.host?.transport !== pipeTransport || job.pipeRecovery?.exhausted) return;
    const previous = job.pipeRecovery;
    const at = Date.now();
    const count = (previous?.count ?? 0) + 1;
    const startedAt = previous?.startedAt ?? at;
    job.pipeRecovery = { count, startedAt, at, exhausted: count >= pipeRecoveryLimit || at - startedAt >= pipeRecoveryWindow };
    save(job);
  }

  async function attachHeadless(row, job, options) {
    const pipe = useCodexHolder(row, job);
    const recovery = job.pipeRecovery;
    if (pipe && recovery && !options?.stop && (recovery.exhausted || Date.now() - recovery.startedAt >= pipeRecoveryWindow)) {
      if (!recovery.exhausted) {
        job.pipeRecovery = { ...recovery, exhausted: true, at: Date.now() };
        save(job);
      }
      throw new ErrorCode('not-ready', 'Codex attachment retry budget exhausted');
    }
    try {
      const launch = options?.stop ? undefined : await memoryInjection?.()?.launch(job, sessionMemoryBinding(row, job));
      const runtime = await (pipe ? attachCodexHolder : attachHost)(project, row, job, save, controller, {
        ...options, capabilities, memory: launch, authorizeLaunch: () => authorizeHostLaunch(job),
      });
      unknownLiveness.delete(row.addr);
      return runtime;
    } catch (error) {
      if (error.code === 'liveness-unknown') unknownLiveness.add(row.addr);
      else if (pipe && !options?.stop) recordPipeRecovery(job);
      throw error;
    }
  }

  async function openFixture(row, job) {
    const memory = await memoryInjection?.()?.launch(job, sessionMemoryBinding(row, job));
    authorizeHostLaunch(job);
    const hostGrant = job.pendingHostGrant ?? job.hostGrant;
    const session = await open({ ...row, memory, ...(job.accountDir && { accountDir: job.accountDir }),
      ...(job.fast !== undefined && { fast: job.fast }),
      ...(hostGrant && { hostGrant }) }, project, row.sessionId,
      job.account && row.cli !== 'agy'
        ? { env: accountEnvironment(row.cli, job.account), capability: capabilities?.ensureSession(row.addr).token } :
        capabilities?.ensureSession(row.addr).token);
    try {
      if (row.sessionId && session.id !== row.sessionId) throw new Error('OAR resumed a different native session');
      return trackOar(project, row, session, error => report(error.message), undefined, undefined,
        { ...accountCallbacks, binding: accountOptions({ ...row, sessionId: session.id }) });
    } catch (error) {
      await closeOarSession(session).catch(failure => report(failure.message));
      throw error;
    }
  }

  async function activate(job, mail) {
    if (job.handoverFrom && !job.handoverBound && !job.handoverFailure) beginRotation(job, rowFor(job.handoverFrom));
    if (job.handoverBound && job.handoverAck &&
        !index.rotations().find(item => item.successor === job.row.addr)?.boundAt) {
      beginRotation(job, rowFor(job.handoverFrom));
      index.bindRotation(job.row.addr, job.handoverBoundAt ?? job.row.startedAt);
    }
    let row = rowFor(job.row.addr);
    if (row && row.endedAt !== null) return row;
    if (storedWorkerTier(job) === 'host' && !job.stopping && !job.pendingHostGrant &&
        !hostGrants.active(hostGrantRow(job.row, job.hostGrant), job.hostGrant?.id)) {
      if (row) return stop(row);
      throw new ErrorCode('host-grant-expired', 'Host launch requires an active reservation');
    }
    row ??= index.register(job.row);
    if (job.stopping) return stop(row);
    if (isReleased(job) && !job.retention.resuming) return row;
    if (row.backend === 'headless') {
      if (!running.has(row.addr)) {
        const last = events(row.addr).findLast(event => ['stream-opened', 'exited', 'released'].includes(event.type));
        if (!job.host && !job.retention?.resuming && !job.hotswap?.resuming && !job.resumingExplicit && ['exited', 'released'].includes(last?.type) && !last.suspending) {
          return job.retention?.releasing ? released(job, row, last.at) : finish(job, row, last.at);
        }
        if (!job.host && !last) saveLaunchPaths(job);
        const runtime = open ? await openFixture(row, job) : await attachHeadless(row, job);
        observeHost(row, runtime);
        if (runtime.endedAt != null) {
          if (job.retention?.resuming || job.hotswap?.resuming) {
            delete job.host;
            if (job.retention?.resuming) delete job.retention.resuming;
            if (job.hotswap?.resuming) delete job.hotswap.resuming;
            save(job);
            throw new ErrorCode('not-ready', runtime.error ?? 'The native resume process exited during startup');
          }
          if (runtime.sessionId && row.sessionId !== runtime.sessionId) row = index.update(row.addr, { sessionId: runtime.sessionId });
          const transcriptPath = checkedTranscript(runtime.transcriptPath, row);
          await refreshAccounts(job, row, { transcript: transcriptPath, runtime });
          if (transcriptPath && row.transcriptPath !== transcriptPath) row = index.update(row.addr, { transcriptPath });
          return job.retention?.releasing ? released(job, row, runtime.endedAt) :
            finish(job, row, runtime.endedAt, runtime.exitReason ? { reason: runtime.exitReason } : undefined);
        }
        running.set(row.addr, runtime);
        if (runtime.session.id !== row.sessionId) row = index.update(row.addr, { sessionId: runtime.session.id });
      }
      const runtime = running.get(row.addr);
      const transcript = await getOarTranscript(runtime, row).catch(error => report(error.message));
      if (transcript && row.transcriptPath !== transcript) row = index.update(row.addr, { transcriptPath: transcript });
      await refreshAccounts(job, row, { transcript, runtime });
      if (job.retention?.resuming) {
        const { at, warmUntil } = job.retention.resuming;
        (job.revivals ??= []).push({ at, warmUntil, streamId: runtime.streamId });
        job.retention = { ...(job.retention.keep && { keep: true }), ...(job.retention.keepWarm && { keepWarm: true }) };
        save(job);
      }
    } else {
      let terminal = job.resumingExplicit && !job.paneBinding ? undefined : await getPane(job, row);
      let nativeId;
      if (!job.paneBinding && completedPane(terminal) && wrapperFailedStart(job.tui)) {
        job.tui = { transport: 'plain-hc', reason: 'loom-pty-start-failed' };
        save(job);
        terminal = undefined;
      }
      if (!terminal && !job.paneBinding) {
        saveLaunchPaths(job);
        if (row.cli === 'claude') {
          job.authMode = job.account ? 'subscription' : claudeAuthMode(project, row.role);
          save(job);
        }
        const launch = await memoryInjection?.()?.launch(job, sessionMemoryBinding(row, job));
        reserveStatusline(job, row);
        if (row.cli === 'agy') {
          job.agyAuthLog = join(path, `${row.addr}.${randomUUID()}.agy.log`);
          delete job.agyAuth;
          save(job);
        }
        const opened = await openPane(job, row, project, temporary => {
          job.temporary = temporary;
          save(job);
        }, binding => {
          job.tui = binding;
          save(job);
        }, controller, capabilities?.ensureSession(row.addr).path,
          job.accountStatusline ? accountStatusline?.(row) : undefined, launch);
        terminal = opened.terminal;
        nativeId = opened.nativeId;
      }
      if (!terminal || completedPane(terminal)) return job.retention?.releasing ?
        finishTuiRelease(job, row, terminal) : finish(job, row, terminal?.finished_ms, terminal);
      activity.set(row.addr, terminal.status_ms);
      if (!job.paneBinding) {
        job.paneBinding = { createdAt: terminal.created_ms, pid: terminal.pid };
        save(job);
      }
      if (row.pane !== terminal.address || nativeId && row.sessionId !== nativeId) {
        row = index.update(row.addr, { pane: terminal.address, ...(nativeId && { sessionId: nativeId }) });
      }
      if (job.tui?.transport === 'holder-v3') {
        await verifyTuiHolderAttachment(job.tui, row, terminal, { controller, save: () => save(job) });
      }
      bindings.set(row.addr, bound(row, { ...job.paneBinding, tui: transportReceipt(job.tui) }));
      if (!job.herdr) {
        await layout?.labelForObservation?.(row, terminal).catch(error => report(`agent-state pane ${row.addr}: ${error.message}`));
      }
      if (job.herdr && !job.herdrPlaced && layout) {
        const pending = Boolean(job.handoverFrom && !job.handoverBound);
        await layout.place(row, terminal, pending);
        job.herdrPlaced = true;
        if (!pending) job.herdrPublished = true;
        save(job);
      }
      observeAgyAuth(row, job, terminal);
    }
    if (row.backend === 'headless') observeAgyAuth(row, job);
    enforceDeny(runtimeSelection(row).effective, job.deny ?? []);
    confirmHostLaunch(job);
    if (!job.resumingExplicit && job.prompt && job.firstId && !mail.messages.some(message => message.id === job.firstId)) {
      mail.enqueue({ id: job.firstId, target: targetBinding(row), createdAt: row.startedAt,
        text: job.prompt, requestedMode: 'queue', mode: 'queue', phase: 'queued', startup: true,
        ...(job.handoverAck && { handoverVerification: true }),
        ...(job.sender && { from: job.sender }),
        ...(row.role === 'worker' && { waveParent: row.parent }) });
    }
    restored.add(row.addr);
    if (job.handoverFrom && !job.roleRotationAttempt && !job.handoverBound && !job.handoverAck) bindSuccessor(rowFor(job.handoverFrom), row);
    return row;
  }

  async function failSpawn(job, error) {
    if (error.code === 'liveness-unknown' && !job.pendingHostGrant) return;
    job.error = error.message;
    job.stopping = true;
    save(job);
    const row = rowFor(job.row.addr);
    if (row?.endedAt === null) await stop(row).catch(cleanup => report(cleanup.message));
    else releaseHostReservation(job);
    if (job.handoverFrom && job.handoverAck) index.failRotation(job.row.addr, Date.now(), error.message);
  }

  async function closeFailedHandover(job, row) {
    const { reason, at } = job.handoverFailure;
    index.failRotation(job.row.addr, at, reason);
    if (row?.endedAt === null) return stop(row);
  }

  async function failHandover(job, reason, at) {
    job.handoverFailure ??= { reason, at };
    save(job);
    await closeFailedHandover(job, rowFor(job.row.addr)).catch(error => report(`${job.row.addr} handover cleanup: ${error.message}`));
  }

  function holdsForHandover(message) {
    const { addr } = message.target;
    const job = jobs.get(addr);
    if (!job || temporaryRole(job.row.role)) return false;
    if (retiring(addr)) return true;
    if (awaitingBrief(job)) return message.id !== job.firstId;
    if (roleRoster?.().pending.has(job.row.role)) {
      const { plan } = roleRoster().pending.get(job.row.role);
      if (plan.phase !== 'retiring' && plan.previous.session.launchId.startsWith(addr + ':')) return true;
    }
    return message.mode === 'queue' && !message.startup && [...jobs.values()].some(candidate =>
      candidate.handoverAck && candidate.handoverFrom === addr &&
      (candidate.handoverBound || awaitingBrief(candidate) && rowFor(candidate.row.addr)?.endedAt === null));
  }

  async function refreshTui(job, row) {
    const terminal = await getPane(job, row);
    if (terminal) activity.set(row.addr, terminal.status_ms);
    if (terminal?.state === 'live' && !job.stopping && !job.resumingExplicit &&
        job.autoTrustWorkspace && job.tui?.socket) {
      const observed = boundAgentRow(row, agentState.lookup, job);
      if (observed?.state === 'blocked' && observed.kind === 'unknown') {
        const authorize = async () => {
          if (job.tui.transport === 'holder-v3') {
            const { session } = await holders.attach(job, row, terminal);
            return session.dialog({ trust: true });
          }
          return controlTui(job.tui, 'dialog', { trust: true });
        };
        try { await authorize(); }
        catch (error) { report(`${row.addr} workspace trust: ${error.message}`); }
      }
    }
    if (row.cli === 'opencode' && terminal) {
      try {
        const transcriptPath = await refreshOpenCode(job, row, project);
        if (job.exportFailure) {
          delete job.exportFailure;
          save(job);
        }
        if (row.transcriptPath !== transcriptPath) row = index.update(row.addr, { sessionId: job.plannedNativeId, transcriptPath });
      } catch (error) {
        const count = Math.min((job.exportFailure?.count ?? 0) + 1, opencodeExportFailureLimit);
        if (count !== job.exportFailure?.count) {
          job.exportFailure = { count, at: Date.now(), kind: error.kind ?? 'export-failed' };
          save(job);
          if (count === opencodeExportFailureLimit) report(`${row.addr}: OpenCode export failed ${count} times (${job.exportFailure.kind})`);
        }
      }
    }
    const hooks = events(row.addr);
    const binding = hooks.findLast(event => !event.agent_id && (event.session_id || event.conversationId));
    const sessionId = binding?.session_id ?? binding?.conversationId;
    if (sessionId && (!row.sessionId || row.sessionId === sessionId)) {
      const fallback = binding?.transcript_path ?? binding?.transcriptPath;
      const identity = { ...row, sessionId };
      const located = row.cli === 'claude' && job.account ?
        await locateClaudeSlotTranscript(identity, job.account.configDir) : checkedTranscript(fallback, identity);
      const native = row.cli === 'agy' && located ? checkedTranscript(join(located, '..', 'transcript_full.jsonl'), identity) ?? located : located;
      if (row.sessionId !== sessionId || native && row.transcriptPath !== native) {
        row = index.update(row.addr, { sessionId, ...(native && { transcriptPath: native }) });
      }
    }
    if (row.cli === 'claude' && row.sessionId && !row.transcriptPath) {
      const located = await (job.account ? locateClaudeSlotTranscript(row, job.account.configDir) :
        claude.transcript.locate({ sessionId: row.sessionId, cwd: row.cwd, configDir: job.claudeConfigDir || undefined })).catch(() => null);
      if (located) {
        let canonical = null;
        try { canonical = checkedTranscript(realpathSync(located), row); }
        catch { /* Transcript file may be transient or outside allowed path. */ }
        if (canonical && row.transcriptPath !== canonical) row = index.update(row.addr, { transcriptPath: canonical });
      }
    }
    await refreshAccounts(job, row, { transcript: row.transcriptPath, hooks });
    if (terminal && !completedPane(terminal)) observeAgyAuth(row, job, terminal);
    if (!terminal || completedPane(terminal)) {
      if (job.retention?.releasing) return finishTuiRelease(job, row, terminal);
      let exit = terminal;
      if (job.tui?.exitPath) {
        const recorded = JSON.parse(readText(job.tui.exitPath, 'null'));
        if (recorded && Number.isSafeInteger(recorded.code)) exit = recorded;
      }
      row = await finish(job, row, terminal?.finished_ms, exit ?? {});
    }
    return row;
  }

  async function getOarTranscript(runtime, row) {
    return checkedTranscript(runtime.transcriptPath, row) ?? await bindOarTranscript(runtime.session, row, jobs.get(row.addr)?.account) ??
      (row.cli === 'opencode' ? checkedTranscript(eventPath(project, row.addr)) : null);
  }

  async function refreshOpenCodeProof(runtime, row) {
    if (row.cli !== 'opencode' || !row.sessionId || !runtime.hosted && !exportOpenCode) return;
    const turn = runtime.rows.findLast(event => event.type === 'turn-end' && event.streamId === runtime.streamId && event.unconfirmedBody);
    if (!turn || turn.turnId === openCodeProofs.get(row.addr)?.turnId) return;
    const proof = { turnId: turn.turnId };
    openCodeProofs.set(row.addr, proof);
    try {
      const { events } = exportOpenCode ? await exportOpenCode(row) :
        await openCodeExport(project, row, row.sessionId, { ...process.env, ...workerEnvironment(row), ...accountEnvironment(row.cli, jobs.get(row.addr)?.account) },
          process.env.OAR_OPENCODE_BIN ?? process.env.LOOM_OPENCODE_BIN);
      proof.events = events;
    } catch (error) { report(`${row.addr}: ${error.message}`); }
  }

  async function retainCompaction(job, row) {
    if (!row.transcriptPath || temporaryRole(row.role)) return;
    const handled = new Set(job.compactions);
    const source = row.cli === 'claude' && row.backend === 'tui' ?
      claudeCompactionEvents(row, events(row.addr)) : events(row.addr);
    for (const event of source.filter(event =>
      ['compaction_started', 'compaction_ended'].includes(event.type) ||
      ['PreCompact', 'PostCompact'].includes(event.hook_event_name))) {
      const key = event.eventId ?? `${event.hook_event_name}:${event.receivedAt}`;
      if (handled.has(key)) continue;
      const result = await recordLifecycle(project, row, { ...event, eventId: key }, { locate: false });
      if (result?.status === 'recorded') {
        handled.add(key);
        job.compactions = [...handled];
        save(job);
      }
    }
  }

  async function refresh(mail) {
    for (const job of jobs.values()) {
      const addr = job.row.addr;
      if (job.schedulePlaceholder || job.scheduleLaunchPending || job.scheduleStopPending) continue;
      try {
        let row = rowFor(addr);
        if (row?.endedAt === null && job.handoverFailure && !job.handoverBound) {
          if (!(retryAt.get(addr) > Date.now())) await closeFailedHandover(job, row);
          continue;
        }
        if (row?.role === 'reviewer' && row.endedAt === null) {
          await stop(row);
          continue;
        }
        if (!row || row.endedAt === null) {
          if (row && isReleased(job) && (job.closed || row.role !== 'worker')) row = await stop(row);
          if (isReleased(job) && !job.retention.resuming && !job.stopping) continue;
          if (job.hotswap && !job.stopping) continue;
          if (job.pipeRecovery?.exhausted && !job.stopping) continue;
          if (!restored.has(addr) || job.stopping) {
            if (retryAt.get(addr) > Date.now()) continue;
            row = await activate(job, mail);
            retryAt.delete(addr);
          }
          if (row.endedAt === null && row.backend === 'tui') row = await refreshTui(job, row);
          if (row.endedAt === null && !isReleased(job) && row.backend === 'headless') {
            const runtime = running.get(addr);
            try { await runtime.pull?.(); observeHost(row, runtime); }
            catch (error) {
              running.delete(addr);
              restored.delete(addr);
              if (error.code === 'liveness-unknown') unknownLiveness.add(addr);
              else recordPipeRecovery(job);
              throw error;
            }
            if (job.pipeRecovery) {
              delete job.pipeRecovery;
              save(job);
            }
            const transcript = await getOarTranscript(runtime, row);
            if (row.transcriptPath !== transcript && transcript) row = index.update(addr, { transcriptPath: transcript });
            await refreshAccounts(job, row, { transcript, runtime });
            await refreshOpenCodeProof(runtime, row);
            const exit = runtime.rows.findLast(event => ['exited', 'released'].includes(event.type) && event.streamId === runtime.streamId);
            if (exit || runtime.endedAt != null) {
              try { if (!runtime.hosted) await closeOarSession(runtime.session); }
              catch (error) { report(`${addr} dispose: ${error.message}`); }
              finally { runtime.unsubscribe?.(); running.delete(addr); }
              row = job.retention?.releasing ? released(job, row, exit?.at ?? runtime.endedAt) :
                await finish(job, row, exit?.at ?? runtime.endedAt, exit ?? {});
            }
          }
        }
        if (row.endedAt !== null && (job.pendingHostGrant || !job.endRecorded || job.hostGrant && !job.hostEvidencePath)) await finish(job, row);
        if (row.backend === 'headless') observeAgyAuth(row, job);
        await retainCompaction(job, row);
      } catch (error) {
        if (job.pendingHostGrant && !job.stopping && error.code !== 'liveness-unknown') await failSpawn(job, error);
        if (!(retryAt.get(addr) > Date.now())) {
          report(`${addr} recovery: ${error.message}`);
          retryAt.set(addr, Date.now() + 10_000);
        }
      }
    }
  }

  function setRetention(job, changes) {
    const previous = job.retention;
    const next = { ...previous, ...changes };
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    job.retention = next;
    try { save(job); }
    catch (error) { job.retention = previous; throw error; }
  }

  async function verifyWorkerStart(job, at, source) {
    if (!job.checkpoint || job.firstReportCheck?.status === 'mismatch' ||
        job.firstReportCheck && (source === 'daemon' || job.firstReportCheck.source === 'worker')) return job.firstReportCheck;
    let actual;
    let mismatches;
    try {
      actual = await workerCheckpoint(project, job.row, `${job.row.task}\n${job.card}`);
      mismatches = workerCheckpointMismatch(job.checkpoint, actual);
    } catch { mismatches = ['checkout-or-rulings-unavailable']; }
    const previous = job.firstReportCheck;
    job.firstReportCheck = { status: mismatches.length ? 'mismatch' : 'verified', at, source, mismatches,
      ...(actual && { actual }) };
    try { save(job); }
    catch (error) { job.firstReportCheck = previous; throw error; }
    return job.firstReportCheck;
  }

  async function workerHandoff(job, reason, at, { acceptance, card, evidence }) {
    const cardId = card?.id ?? job.firstId;
    const previous = job.workerHandoff;
    if (previous?.path && previous.cardId === cardId && previous.reason === reason && !acceptance && !evidence) return previous;
    const text = card?.nextCard ? card.text : job.card ?? job.prompt;
    const path = await writeWorkerHandoff(project, job.row, text, reason,
      { acceptance, evidence, cardId, startedAt: card?.received?.at ?? job.row.startedAt });
    job.workerHandoff = { reason, at, path, cardId, ready: Boolean(acceptance) };
    save(job);
    return job.workerHandoff;
  }

  function released(job, row, at) {
    retireObservation(row, at);
    const { by, gate, idleSinceBeforeRelease, context } = job.retention.releasing;
    running.delete(row.addr);
    restored.delete(row.addr);
    openCodeProofs.delete(row.addr);
    delete job.userPrompt;
    delete job.liveness;
    const previous = job.releases;
    const previousClose = job.closed;
    if (['gate-approved', 'first-report-mismatch', 'worker-handoff'].includes(by) || isThresholdRetirement(by)) {
      job.closed = { at, reason: by, contextPercent: context?.contextPercent };
    }
    else if (row.role === 'worker') job.releases = [...previous ?? [], { at, by, gate }];
    try {
      setRetention(job, { ...(by !== 'ttl' && { keep: false }), ...(job.closed && { keepWarm: false }), releasedAt: at,
        releasedBy: by, idleSinceBeforeRelease, lastContext: context,
        releasing: undefined, eligible: false, idleSince: undefined, idleStream: undefined,
        releaseTimeoutAt: undefined });
    } catch (error) {
      job.releases = previous;
      job.closed = previousClose;
      throw error;
    }
    return row;
  }

  async function finishTuiRelease(job, row, terminal, at = terminal?.finished_ms ?? Date.now()) {
    if (terminal) await terminalCall(job, 'rm', terminal.address).catch(error => {
      if (error.kind !== 'not_found') throw error;
    });
    holders.detach(job.tui);
    bindings.delete(row.addr);
    return released(job, row, at);
  }

  async function verifyLifecycleSession(row) {
    const job = jobs.get(row.addr);
    if (!job || row.endedAt !== null || !restored.has(row.addr) || job.stopping) return false;
    if (row.backend === 'headless') {
      const runtime = running.get(row.addr);
      if (!runtime) return false;
      await runtime.pull?.();
      return runtime.endedAt == null && runtime.session.id === row.sessionId;
    }
    const pane = await getPane(job, row);
    return Boolean(pane && !completedPane(pane) && pane.address === row.pane &&
      pane.created_ms === job.paneBinding?.createdAt && pane.pid === job.paneBinding?.pid);
  }

  async function release(row, view, at, by, context) {
    const job = jobs.get(row.addr);
    const runtime = running.get(row.addr);
    const sameRuntime = row.backend === 'tui' ? view.sessionId === row.sessionId &&
      await verifyLifecycleSession(row) : runtime && runtime.streamId === view.streamId;
    if (!sameRuntime || !idleForRelease(view)) {
      throw new ErrorCode('not-ready', 'Session has no verified idle runtime');
    }
    if (!job.retention?.releasing) setRetention(job, { releasing: {
      by, gate: job.barrier ?? row.wave, context, idleSinceBeforeRelease: workerIdleSince(view, at, job.retention),
    } });
    if (row.backend === 'tui') {
      const terminal = await closeTerminal(terminalCall.bind(null, job), () => getPane(job, row));
      await finishTuiRelease(job, row, terminal, at);
      return;
    }
    try {
      if (runtime.hosted) {
        const owner = runtime.identity;
        const tracked = owner?.pgid === owner?.pid && owner?.pid > 1 ? await ownedHostChildren(owner) : new Map();
        if (owner?.executable) tracked.set(owner.pid, owner);
        await runtime.close({ idleStream: view.streamId });
        const deadline = Date.now() + 2_000;
        while (tracked.size) {
          const live = await processTable([...tracked.keys()]);
          for (const [pid, record] of tracked) if (!sameProcess(record, live.get(pid))) tracked.delete(pid);
          if (!tracked.size) break;
          if (Date.now() >= deadline) throw new ErrorCode('close-unconfirmed', 'Worker session processes still present');
          await delay(50);
        }
      } else await closeOarSession(runtime.session);
    } catch (error) {
      if (error.kind === 'status_mismatch') setRetention(job, { releasing: undefined, idleSince: undefined });
      throw error;
    }
    runtime.unsubscribe?.();
    released(job, row, at);
  }

  async function resume(row, mail, at, warmMs) {
    requireLive(row);
    const job = jobs.get(row.addr);
    if (job?.hostGrant) throw new ErrorCode('host-grant-required', 'Start a new host session with a grant use');
    if (!job || row.role !== 'worker' || job.stopping || job.closed ||
        job.workerHandoff?.ready || job.firstReportCheck?.status === 'mismatch' || !row.sessionId) {
      throw new ErrorCode('not-ready', 'Expected a resumable worker attempt');
    }
    if (!isReleased(job)) return row;
    if (row.backend === 'tui') {
      const { session } = await resumeSession(row.addr, {}, mail);
      setRetention(job, { lastContext: undefined, releasedBy: undefined });
      return session;
    }
    if (row.cli === 'claude') await checkClaudeResume(project, row, job);
    if (!job.retention.resuming) {
      delete job.host;
      delete job.pipeRecovery;
      setRetention(job, { resuming: { at, warmUntil: (job.retention.idleSinceBeforeRelease ?? job.retention.releasedAt) + warmMs } });
    }
    const resumed = await activate(job, mail);
    retryAt.delete(row.addr);
    return resumed;
  }

  function sessionCodexHome(row) {
    if (row?.cli !== 'codex') return undefined;
    const job = jobs.get(row.addr);
    return job?.account?.configDir ?? job?.codexHome ?? job?.accountDir ?? row.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
  }

  async function suspendForHotswap(row, at = Date.now()) {
    requireLive(row);
    const job = jobs.get(row.addr);
    if (!job || row.backend !== 'headless' || job.stopping || job.closed) {
      throw new ErrorCode('not-ready', 'Expected a live headless session for Codex hotswap');
    }
    job.hotswap = { at, suspending: true, sessionId: row.sessionId };
    save(job);
    let runtime = running.get(row.addr);
    try {
      if (!runtime && job.host && !isReleased(job)) {
        runtime = await attachHeadless(row, job, { stop: true });
      }
      if (runtime?.hosted) {
        await runtime.close();
        await refreshAccounts(job, row, { transcript: runtime.transcriptPath, runtime });
      } else if (runtime?.session) {
        runtime.suspend?.();
        await closeOarSession(runtime.session);
      }
      runtime?.unsubscribe?.();
    } catch (error) {
      delete job.hotswap;
      save(job);
      throw error;
    }
    running.delete(row.addr);
    restored.delete(row.addr);
    delete job.host;
    delete job.pipeRecovery;
    job.hotswap = { at, suspended: true, sessionId: row.sessionId };
    save(job);
    return row;
  }

  async function resumeFromHotswap(row, mail, { codexHome, account } = {}) {
    requireLive(row);
    const job = jobs.get(row.addr);
    if (!job || row.backend !== 'headless' || job.stopping || job.closed) {
      throw new ErrorCode('not-ready', 'Expected a live headless session to resume from Codex hotswap');
    }
    if (codexHome) job.codexHome = codexHome;
    if (account !== undefined) job.account = account;
    delete job.host;
    delete job.pipeRecovery;
    job.hotswap = { ...(job.hotswap ?? {}), suspended: false, resuming: true, sessionId: row.sessionId };
    save(job);
    try {
      const resumed = await activate(job, mail);
      delete job.hotswap;
      save(job);
      retryAt.delete(row.addr);
      return resumed;
    } catch (error) {
      if (job.hotswap) {
        job.hotswap = { ...job.hotswap, resuming: false, suspended: true };
        save(job);
      }
      throw error;
    }
  }

  async function resumeSession(target, options = {}, mail) {
    let row = rowFor(target) ?? resolve(target);
    const job = row && jobs.get(row.addr);
    if (!row || !job) throw new ErrorCode('not-found', `Session is not managed by this daemon: ${target}`);
    const hostResume = options.tier === 'host';
    const tier = storedWorkerTier(job);
    if (hostResume && (row.role !== 'worker' || row.backend !== 'headless' || tier === 'integration' ||
        job.closed || job.workerHandoff?.ready || job.firstReportCheck?.status === 'mismatch')) {
      throw new ErrorCode('not-ready', 'Expected an open headless Worker card for host resume');
    }
    if (!hostResume && row.endedAt === null && restored.has(row.addr) && !isReleased(job)) {
      throw new ErrorCode('not-ready', `Session is already live: ${row.addr}`);
    }
    if (row.role === 'reviewer' || job.handoverFailure) {
      throw new ErrorCode('not-ready', `Session cannot be resumed: ${row.addr}`);
    }
    if (!row.sessionId) {
      const freshCommand = freshHandoffCommand(project, row, job);
      throw Object.assign(
        new ErrorCode('resume-unsupported', `无法原生续接：会话 ${row.addr} 缺少原生会话标识。改用交接单新开：${freshCommand}`),
        { freshCommand },
      );
    }
    if (options.cli !== undefined && options.cli !== row.cli) {
      throw new ErrorCode('resume-mismatch', `CLI mismatch for ${row.addr}: recorded ${row.cli}, got ${options.cli}`);
    }
    if (options.model !== undefined && row.model && options.model !== row.model) {
      throw new ErrorCode('resume-mismatch', `Model mismatch for ${row.addr}: recorded ${row.model}, got ${options.model}`);
    }
    if (row.cli === 'claude') checkClaudeLaunch(row.backend, options.entry ?? job.launchEntry);
    const registeredClaude = row.cli === 'claude' &&
      await checkClaudeResume(project, row, job, options.accountDir ?? options.accountDirs?.claude);
    if (!registeredClaude) {
      const recordedAccount = job.accountDir ?? resolveAccountDir(row.cli);
      const configured = configuredSessionAccount(project, row.cli);
      const requestedAccount = options.accountDir ?? (configured ? undefined : options.accountDirs?.[row.cli]);
      const requested = requestedAccount && resolvePath(requestedAccount);
      const currentAccount = configured?.configDir ?? requested ?? resolveAccountDir(row.cli);
      if (configured && requested && resolvePath(configured.configDir) !== requested) {
        throw new ErrorCode('resume-mismatch', `Account directory mismatch for ${row.addr}: configured ${configured.configDir}, got ${requested}`);
      }
      if (recordedAccount && currentAccount && resolvePath(recordedAccount) !== resolvePath(currentAccount)) {
        throw new ErrorCode('resume-mismatch', `Account directory mismatch for ${row.addr}: recorded ${recordedAccount}, got ${currentAccount}`);
      }
    }
    enforceDeny({ cli: row.cli, model: row.model, effort: row.effort }, readPolicy(project, { optional: true }).deny ?? []);

    const cap = nativeResumeCapability({
      cli: row.cli, backend: row.backend, sessionId: row.sessionId,
      cliVersion: options.cliVersion ?? job.cliVersion, project, row, job,
    });
    if (!cap.supported) {
      throw Object.assign(
        new ErrorCode(cap.status === 'not-ready' ? 'not-ready' : 'resume-unsupported', `${cap.reason}。改用交接单新开：${cap.freshCommand}`),
        { freshCommand: cap.freshCommand },
      );
    }

    const hostGrant = hostResume ? hostGrants.prepare({ ...row, task: options.hostTask ?? row.task }, false, { cardOnly: true }) :
      tier === 'host' ? hostGrants.resume(hostGrantRow(row, job.hostGrant), job.hostGrant?.id) : undefined;

    // CCP is hookless. Preserve native input evidence from before the new pane's start.
    const priorClaudeEvents = row.cli === 'claude' && row.backend === 'tui'
      ? withClaudeTranscriptStops(row, events(row.addr), row.sessionId)
      : undefined;
    if (hostGrant && row.endedAt === null) row = await stop(row);
    const previousEndedAt = row.endedAt;
    const previousPane = row.pane;
    const previousJob = structuredClone(job);
    const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 120_000;
    for (const key of ['stopping', 'exit', 'closed', 'host', 'pipeRecovery', 'paneBinding', 'tui',
      'herdrPlaced', 'herdrPublished', 'endRecorded']) delete job[key];
    if (hostGrant) {
      delete job.hostGrant;
      delete job.hostEvidencePath;
      job.pendingHostGrant = hostGrant;
      job.workerTier = 'host';
      job.isolatedWorkerHome = false;
      if (job.scheduleRequest) job.scheduleRequest.tier = 'host';
    }
    if (job.retention) {
      delete job.retention.releasedAt;
      delete job.retention.releasing;
      delete job.retention.resuming;
    }
    job.resumingExplicit = true;
    if (needsClaudeRecoveryReview(row)) {
      job.claudeRecovery = { after: Date.now(), facts: options.recoveryFacts(row) };
    }
    if (row.backend === 'tui') {
      job.resumeNativeId = row.sessionId;
      job.resumeGeneration = (job.resumes?.length ?? 0) + 1;
      if (visibleRoles.includes(row.role) && layout) job.herdr = await layout.placement(row);
    }
    const reopened = index.update(row.addr, { endedAt: null, ...(row.backend === 'tui' && { pane: null }) });
    save(job);

    let activated;
    try {
      activated = await sessionDeadline(activate(job, mail), timeoutMs,
        `Session ${row.addr} resume did not become ready within ${timeoutMs}ms`, 'resume-timeout');
      if (!activated || activated.endedAt !== null) {
        throw new ErrorCode('not-ready', `Resumed session ${row.addr} exited during startup`);
      }
      if (activated.sessionId && activated.sessionId !== row.sessionId) {
        throw new ErrorCode('resume-mismatch', `Native session ID changed during resume: expected ${row.sessionId}, got ${activated.sessionId}`);
      }
    } catch (error) {
      const live = running.get(row.addr);
      if (live) {
        try { if (live.hosted) await live.close(); else await closeOarSession(live.session); }
        catch (cleanup) { report(`${row.addr} resume rollback: ${cleanup.message}`); }
        finally { live.unsubscribe?.(); running.delete(row.addr); }
      }
      if (row.backend === 'tui') {
        await closeTerminal(terminalCall.bind(null, job), () => getPane(job, reopened)).catch(() => {});
      }
      releaseHostReservation(job);
      restored.delete(row.addr);
      bindings.delete(row.addr);
      for (const key of Object.keys(job)) delete job[key];
      Object.assign(job, previousJob);
      save(job);
      index.update(row.addr, { endedAt: previousEndedAt ?? Date.now(), ...(row.backend === 'tui' && { pane: previousPane }) });
      if (error.code === 'resume-timeout') throw new ErrorCode('resume-timeout', error.message);
      throw error;
    }

    const journal = (priorClaudeEvents ?? events(row.addr)).filter(event => !['input-dropped', 'input-failed'].includes(event.type));
    const evidence = resumeDeliveryEvidence(journal, deliveryId);
    evidence.hadNativeTurns ||= mail.messages.some(message => message.target?.addr === row.addr && Boolean(message.received));
    const binding = { ...targetBinding(activated), sessionId: activated.sessionId };
    const replay = mail.replayForResume(row.addr, binding, { firstId: job.firstId, ...evidence });
    delete job.resumeNativeId;
    delete job.resumingExplicit;
    (job.resumes ??= []).push({ at: Date.now(), by: 'super', sessionId: activated.sessionId, previousEndedAt });
    save(job);
    retryAt.delete(row.addr);
    return {
      session: activated,
      resumed: true,
      role: activated.role,
      task: activated.task,
      wave: activated.wave,
      worktree: activated.cwd,
      ...(activated.role === 'worker' && { workerTier: storedWorkerTier(job) }),
      ...(hostGrant && { hostGrant: job.hostGrant }),
      hostGrantPreserved: Boolean(job.hostGrant),
      replayedDeliveries: replay.replayed,
      deduplicatedDeliveries: replay.deduplicated,
    };
  }

  async function closeWorker(row, reason, at, contextPercent) {
    const job = jobs.get(row.addr);
    if (!job.closed) {
      job.closed = { reason, at, contextPercent };
      save(job);
    }
    return stop(row);
  }

  async function stop(row) {
    requireLive(row);
    const job = jobs.get(row.addr);
    if (!job) throw new ErrorCode('not-found', 'Session is not managed by this daemon');
    job.stopping = true;
    save(job);
    let runtime = running.get(row.addr);
    let endedAt;
    if (row.backend === 'headless') {
      if (!runtime && job.host && (!isReleased(job) || job.retention.resuming)) {
        runtime = await attachHeadless(row, job, { stop: true });
      }
      if (runtime?.hosted) {
        endedAt = (await runtime.close()).endedAt;
        await refreshAccounts(job, row, { transcript: runtime.transcriptPath, runtime });
      }
      else if (runtime?.session) await closeOarSession(runtime.session);
      else endedAt = runtime?.endedAt;
      runtime?.unsubscribe?.();
      running.delete(row.addr);
    } else if (row.backend === 'tui') {
      const closed = await closeTerminal(terminalCall.bind(null, job), () => getPane(job, row));
      endedAt = closed?.finished_ms;
    }
    if (row.backend === 'tui' && row.pane) row = await refreshTui(job, row);
    if (row.role === 'super') {
      try { markSuperCleanExit('loom-stop'); }
      catch (error) { report(`global registry super exit: ${error.message}`); }
    }
    return finish(job, row, endedAt);
  }

  async function shutdown() {
    holders.clear();
    await Promise.allSettled([...running.entries()].filter(([, runtime]) => runtime.unsubscribe).map(async ([addr, runtime]) => {
      try {
        runtime.suspend();
        await closeOarSession(runtime.session);
      } catch (error) { report(`${addr}: ${error.message}`); }
      finally { runtime.unsubscribe(); }
    }));
  }

  async function upgradeSessions() {
    return Promise.all(rows().filter(row => row.endedAt === null &&
      (!isReleased(jobs.get(row.addr)) || jobs.get(row.addr).retention.resuming)).map(async row => {
      const { addr, backend, sessionId, pane } = row;
      const base = { addr, backend, sessionId, pane };
      const job = jobs.get(addr);
      try {
        if (!job) throw new Error('Session has no daemon ownership record');
        if (backend === 'headless') {
          const host = running.get(addr);
          if (!host?.hosted) throw new Error('Session has no attached detached host');
          await host.pull();
          if (host.error()) throw new Error(host.error());
          if (host.transport === pipeTransport) {
            const snapshot = await host.snapshot();
            if (snapshot.ended || sessionId !== host.session.id || host.endedAt != null) throw new Error('Codex pipe session changed');
            return { ...base, status: 'attached', transport: host.transport, incarnation: host.incarnation, streamId: host.streamId,
              pid: host.pid, childPid: snapshot.childPid, holderGeneration: String(snapshot.generation), protocol: 3, release: host.build() };
          }
          return { ...base, status: 'attached', incarnation: host.incarnation, streamId: host.streamId,
            pid: host.pid, protocol: host.protocol, release: host.release, oar: host.oar };
        }
        const terminal = await getPane(job, row);
        if (!terminal || completedPane(terminal)) throw new Error('Owned pane is unavailable');
        const binding = job.tui;
        let protocol = null;
        if (binding?.transport === 'loom-pty') {
          ({ protocol } = await controlHello(binding.socket, binding.incarnation));
          const state = await requestControl(binding.socket, 'state', {}, binding.incarnation, protocol || undefined);
          if (row.sessionId && state.native?.sessionId && state.native.sessionId !== row.sessionId) {
            throw new Error('loom-pty native session identity changed');
          }
        } else if (binding?.transport === 'holder-v3') {
          const identity = await verifyTuiHolderAttachment(binding, row, terminal, { save: () => save(job) });
          return { ...base, ...identity, status: 'attached', transport: binding.transport, incarnation: binding.incarnation,
            release: binding.holderRelease.root, pid: terminal.pid };
        }
        return { ...base, status: 'attached', transport: binding?.transport, incarnation: binding?.incarnation, release: job.release,
          pid: terminal.pid, protocol };
      } catch (error) {
        return { ...base, status: 'unavailable', reason: error.message };
      }
    }));
  }

  function sessionProcesses(filter = () => true) {
    return Promise.all(rows().filter(row => row.endedAt === null && jobs.has(row.addr) && filter(row)).map(async row => {
      const job = jobs.get(row.addr);
      const dormant = isReleased(job) && !job.retention.resuming;
      let root;
      if (!dormant && row.backend === 'headless') {
        const runtime = running.get(row.addr);
        if (runtime?.hosted) root = { pid: runtime.pid, identity: runtime.identity ?? job.host?.identity, detached: true };
      } else if (!dormant) {
        const pane = await getPane(job, row).catch(() => undefined);
        if (pane && !completedPane(pane)) root = { pid: pane.pid };
      }
      return { project: row.project, addr: row.addr, dormant, root };
    }));
  }

  async function sessionMemory() {
    return projectSessionMemory(project, await sessionProcesses());
  }

  async function upgradeHolder({ target, rollback, check, addr }) {
    const row = rowFor(addr);
    const job = row && jobs.get(row.addr);
    if (!job || row.endedAt !== null || job.tui?.transport !== 'holder-v3' && job.host?.transport !== pipeTransport) {
      throw new ErrorCode('not-ready', 'Choose a live holder v3 session address');
    }
    if (!rollback && !isAbsolute(target ?? '')) throw new ErrorCode('invalid-arguments', 'Holder release path must be absolute');
    target = rollback ? undefined : realpathSync(target);
    if (job.host?.transport === pipeTransport) {
      const runtime = running.get(row.addr);
      if (runtime?.transport !== pipeTransport || runtime.endedAt != null || runtime.error()) {
        throw new ErrorCode('not-ready', 'Owned Codex pipe holder is unavailable');
      }
      return runtime.handoff({ target, rollback, check });
    }
    const status = () => getPane(job, row);
    const pane = await status();
    if (!pane || completedPane(pane)) throw new ErrorCode('not-ready', 'Owned holder pane is unavailable');
    return holders.handoff(job, row, pane, status, target, rollback, check);
  }

  async function sealed(addr, gate) {
    const row = addr && rowFor(addr);
    if (!row || row.endedAt !== null || !gate) return true;
    const snapshot = await transport.inspect(targetBinding(row)).catch(() => undefined);
    if (!snapshot) return false;
    if (snapshot.state === 'finished') return true;
    if (gate.streamId) return Boolean(oarEndedTurn(gate, snapshot));
    const edge = snapshot.agent?.turnFrame;
    return Boolean(edge && (edge.turn > gate.hcTurn || edge.turn === gate.hcTurn &&
      edge.at > gate.since && writableAgent(snapshot.agent)));
  }

  function lastActivity(row, event) {
    return Math.max(row.startedAt, event?.at ?? event?.receivedAt ?? 0, activity.get(row.addr) ?? 0,
      row.backend === 'headless' ? running.get(row.addr)?.session.status().value.lastEventAt ?? 0 : 0);
  }

  async function adoptLayout(addresses) {
    if (!layout) throw new ErrorCode('not-ready', 'Herdr layout is unavailable');
    const all = rows();
    const entries = await Promise.all(visibleRoles.map(async role => {
      const row = all.find(item => item.pane === addresses[role] && item.role === role && item.endedAt === null);
      const job = row && jobs.get(row.addr);
      if (!job || !job.paneBinding || routeParent(row.addr)?.addr !== row.addr || awaitingBrief(job)) {
        throw new ErrorCode('invalid-arguments', `Expected this project's live, daemon-owned ${role} hc address`);
      }
      const terminal = await getPane(job, row);
      if (!terminal || completedPane(terminal)) throw new ErrorCode('not-ready', `No live hc terminal for ${role}`);
      return { row, terminal };
    }));
    return layout.adopt(entries);
  }

  return { rows, rowFor, events, agentState, deliveryAddress, deliveryRow, deliverySnapshot, deliveryStatus, deliveryHcTarget, recoverHcTarget,
    deliveryTranscript, deliverySession, deliveryReply, prepareDelivery, linkDeliveryReceipt,
    lifecycleAttached: row => Boolean(row?.endedAt === null && restored.has(row.addr) &&
      !jobs.get(row.addr)?.stopping && !jobs.get(row.addr)?.hotswap &&
      (row.backend === 'headless' ? running.has(row.addr) && !unavailableObservations.has(running.get(row.addr)) : bindings.has(row.addr))),
    verifyLifecycleSession, generation: row => sessionLaunchId(row, jobs.get(row.addr)),
    observationOnline: row => row.backend === 'headless' ?
      running.has(row.addr) && !unavailableObservations.has(running.get(row.addr)) : agentState.hcOnline(), targetBinding, transport, requestedMode, canInterrupt, resolve, requireLive, prepareJob, persistJob,
    activate, failSpawn, failHandover, runtimeSelection, refresh, stop, closeWorker, release, resume, resumeSession, setRetention,
    sessionCodexHome, suspendForHotswap, resumeFromHotswap,
    verifyWorkerStart, workerHandoff, sessionMemory, sessionProcesses,
    shutdown, upgradeSessions, upgradeHolder, jobs, managedHc, sealed, lastActivity,
    routeParent, awaitingBrief, retiring, bindSuccessor, publishSuccessor, retirePredecessor, finalizeV2, legacyPeerCaller, legacySessions, liveCaller, successorOf, holdsForHandover, rememberUserPrompt, pathWarnings, rememberLiveness, adoptLayout,
    runtimeContext: addr => running.get(addr)?.session.contextUsage?.()?.value,
    markHandoverStarted(job) {
      save({ ...job, handoverWorkStarted: true });
      job.handoverWorkStarted = true;
    },
    finishObserved(row, exit, at) { return finish(jobs.get(row.addr), row, at, exit); } };
}
