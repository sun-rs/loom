import { createProjectActivity } from './activity-history.mjs';
import { seniorActivityRole } from '../lib/activity-view.mjs';
import { lifecycleService, roleRotationRoster, rosterRows } from './lifecycle-service.mjs';
import { accountSettings, codexAccountBinding, projectAccounts } from '../lib/account-runtime/index.mjs';
import { quotaReminders } from './quota-reminders.mjs';
import { agyAccountSwitch } from '../lib/account-runtime/switch-agy.mjs';
import { configuredAgyAccount } from './worker-environment.mjs';
import { writeWorkerHandoff } from './worker-handoff.mjs';
import { approval, choice } from '../adapters/prompt-state.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createManualCodexRpc } from './codex-manual-rpc.mjs';
import { readCodexDaemonAccount } from '../lib/account-runtime/process.mjs';
import { resolveCliExecutable } from './executables.mjs';
import { createCodexHotswapCoordinator } from './codex-hotswap.mjs';
import { manualCodexAction } from '../lib/accounts/codex-manual.mjs';
import { decodeJwtPayload } from '../lib/accounts/codex-direct-usage.mjs';
import { createCodexVault } from '../lib/accounts/codex-vault/index.mjs';
import { ensureCodexHomeConfig, resolveCodexHome } from '../lib/accounts/codex-vault/codex-home.mjs';
import { cleanStaleCodexDaemonFiles, restartCodexDaemon, stopCodexDaemon } from '../lib/accounts/codex-vault/codex-daemon.mjs';
import { parseAccountClis } from '../cli/accounts.mjs';
import { CommandError, readTranscript, resolveTarget, transcriptFor } from '../cli/sessions.mjs';
import { createScheduleQueue } from '../lib/cell/queue.mjs';
import { supportedAliases } from '../cli/surface.mjs';
import { cliAliasUsage, recordCliAlias } from '../lib/cli-usage.mjs';
import { projectIndex, projectOwnsSession, runtimeDirectory } from '../cli/project.mjs';
import { projectText, readArtifacts, safeName } from '../cli/artifacts.mjs';
import { reportedContext } from '../cli/state.mjs';
import { transcriptRows } from '../cli/turns.mjs';
import { rootEvents, sessionContext } from '../lib/session-context.mjs';
import { defaultStallMs, defaultWorkingQueueMs, inbox, overdueDeliveries, pendingWork, receipt, stalledDeliveries, suppressedReplies, suppressedReplyText } from '../inbox/engine.mjs';
import { checkUpgradeQueue, deliveryDecision, heldDelivery } from '../inbox/admin.mjs';
import { conclusoryReply, deliveryFailed, isBlockedReply, messageIdPattern, receiptFields, replyConclusion } from '../inbox/message.mjs';
import { relay } from '../relay/project.mjs';
import { claudeCompactionEvents, withClaudeTranscriptStops } from '../relay/sources.mjs';
import { createWatcher } from '../watch/index.mjs';
import { createLiveness, returnedToShell } from '../watch/liveness.mjs';
import { ownedSessions, validDispatchReason, validInput } from './sessions.mjs';
import { jsonRows, prepareJournal, readText } from './io.mjs';
import { archiveNotifications, desktopEnabled, notifyExternal, projectNotifications } from './notifications.mjs';
import { projectTodos, retiredTodoNotices } from './todos.mjs';
import { organization } from './org.mjs';
import { clip } from '../lib/agent-memory/lib/check-evidence.mjs';
import { checkFacts, plannedCardPaths } from '../evidence/facts.mjs';
import { defaultCoalesceMs, readPolicy, setWorkerProfile, workerHandoffLimits,
  workerLimit, workerReuseLimits, workerWarmMs } from '../cli/policy.mjs';
import { isStartupBlocker } from '../tui/agent-status.mjs';
import { recordAuditFinding, requireAuditRegressions } from './audit-findings.mjs';
import { gateId, saveGatePacket } from './gate-packet.mjs';
import { commitSha, evidenceFile, gatePacketText, gateReceiptBlock, gateVerdict, rulingsVersion, signerBlock,
  stateGateDiff, stateGateGit, stateGateReasons, terminalBlock } from './state-gate.mjs';
import { auditorBudgetBoundary, gateBoundary, roleBudget } from './role-budget.mjs';
import { leaderHandoverState } from '../handover/brief.mjs';
import { startedOutstanding } from '../handover/outstanding.mjs';
import { denialIdPattern } from '../lib/senior-command.mjs';
import { authorizeSeniorTool, seniorToolEvents } from './senior-tools.mjs';
import { replyForDelivery } from '../inbox/reply-file.mjs';
import { projectDelivery } from './delivery-service.mjs';
import { agentStateDirectory } from './agent-status.mjs';
import { createAgentState } from '../lib/agent-state/index.mjs';
import { projectReminders } from './reminder-service.mjs';
import { canaryAlertUpgradeId, findCanaryAlert } from './release-canary.mjs';
import { auditEscalations, auditorWakeFiltered, auditorWakeSource, redReasons } from './routing.mjs';
import { readLayout } from './herdr-layout.mjs';
import { attentionBoard, contextBoard, deliveryBoard, gateBoard, notificationBoard, workerBoard } from './status-board.mjs';
import { activeRelease, managedCliPath, releaseId, releaseRoot } from './release.mjs';
import { rotatingRoles } from '../index/index.mjs';
import { createProjectMemory } from './project-memory.mjs';
import { createMemoryInjection, sessionMemoryBinding } from './session-memory-injection.mjs';
import { codexMemoryArgs, memoryIsolationCoverage } from '../lib/agent-memory/memory/launch-config.mjs';
import { durableUserMessage } from '../lib/agent-memory/memory/prompts.mjs';
import { handoverFields, rotationPolicy } from './rotation-policy.mjs';
import { acknowledges, buildHandoverBrief } from '../lib/agent-lifecycle/lib/rotation-handover.mjs';
import { roleRotationTarget, selfRotation } from './self-rotation.mjs';
import { approvedWaves, handoffReason, idleForRelease, isReleased, releaseConditions, retainedState, retirementReason, retentionStatus,
  nativeCompaction, reuseStatus, workerCardId, workerContext, workerDetails, workerIdleSince, workerMetrics, workerResultReceiptMs,
  workerStalledSince } from './worker-retention.mjs';
import { canGrantHost, durationMs, hostGrantSpec, storedHostUnconfined, storedWorkerTier } from '../lib/worker-tiers.mjs';
import { hostGrantRow, hostGrantSelfSignedRole, hostGrantWarning, hostGrants, hostWritePaths } from './host-grants.mjs';
import { skillModules } from '../lib/role-skill.mjs';
import { createRoleRules } from './role-rules.mjs';
import { deliverySkillEvents } from './skill-events.mjs';
import { workerCheckpoint, workerCheckpointMismatch, workerCheckpointText } from './worker-handoff.mjs';
import { superHandoffReminder } from './global-registry.mjs';
import { recoverProject } from './recover.mjs';
import { noticeReply, projectIdleAlarm, sessionProcessActivity, unresolvedDecisions, watchCharter } from './idle-alarm.mjs';
import { agentStatus } from './agent-status.mjs';
import { agentPrompt } from './notifications.mjs';
import { projectHealth } from './project-health.mjs';
import { processTable } from './processes.mjs';

function batchDeliveryId(batch, dest) {
  const bytes = createHash('sha256').update(`${batch}\0${dest}`).digest('hex').slice(0, 32);
  return [bytes.slice(0, 8), bytes.slice(8, 12), bytes.slice(12, 16), bytes.slice(16, 20), bytes.slice(20)].join('-');
}

const continuationGroup = message => message.batchId ?? message.implicitBatch;
const gateRound = message => message.gateRound ?? 1;
const gateKey = (project, gate) => JSON.stringify([project, gate]);
const gateCompletion = event => ['gate-completed', 'gate-complete'].includes(event.type);
const packetDeliveryId = (project, gate, round) => batchDeliveryId('gate-packet:' + project, round === undefined ? gate : `${gate}\0${round}`);
const matchesGate = (message, project, gate) => message.gatePacket &&
  (message.gateId === gate && message.gateProject === project || message.id === packetDeliveryId(project, gate));
const terminalText = text => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

function codexHandoff(row) {
  if (row.cli !== 'codex' || !row.sessionId) return;
  return { cwd: row.cwd, argv: ['codex', '--no-daemon', ...codexMemoryArgs(), '-c',
    'check_for_update_on_startup=false', '-c', `projects.${JSON.stringify(row.cwd)}.trust_level="trusted"`, 'resume', row.sessionId] };
}

export function createSupervisor(project, {
  report = console.log, window = 900_000, sealWindow = window, partialWindow = Math.min(window, 120_000),
  uncertainWindow, blockedWindow = 60_000, sessionOptions, now = Date.now, watchOptions,
  externalNotification = notifyExternal, accountOptions = {}, memoryOptions, memoryExtractorOptions,
  schedulingOptions = {}, deliveryOptions = {}, reminderOptions = {}, activityOptions,
  deferActivation = false, runScheduled = callback => callback(),
} = {}) {
  if (![window, sealWindow, partialWindow, uncertainWindow ?? defaultStallMs, blockedWindow].every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new RangeError('Invalid loomd timeout in milliseconds');
  }
  const index = projectIndex(project);
  index.initialize();
  const ownsSession = row => projectOwnsSession(project, row);
  const todos = projectTodos(project, now);
  if (todos.fresh) archiveNotifications(project);
  const notifications = projectNotifications(project, now);
  const activityHistory = createProjectActivity(project, { now, onError: code => report(`Activity history: ${code}`), ...activityOptions });
  const completedAt = notifications.list(project, false, true)
    .filter(event => event.type === 'project-completed' && event.phase === undefined)
    .reduce((latest, event) => Math.max(latest, event.at), -Infinity);
  // Match recovery's completion/session ordering and preserve running roles.
  const completed = Number.isSafeInteger(completedAt) && !index.query({ project }).some(row =>
    row.startedAt > completedAt || row.role !== null && row.endedAt === null);
  if (completed) {
    activityHistory.close();
  } else {
    activityHistory.recoverOpen();
  }
  let injection;
  const grants = hostGrants(project, { now, notify: (...events) => notifications.add(...events), running: addr => {
    const row = sessions.rowFor(addr);
    return row ? row.endedAt === null : sessions.jobs.has(addr);
  } });
  let codexBinding = { cli: 'codex', accountRef: 'default' };
  function boundAccount(row, job = sessions.jobs.get(row.addr)) {
    const explicit = (accountOptions.bindSession ?? sessionOptions?.accountBinding)?.(row);
    const ref = job?.account?.accountRef ?? job?.accountRef ?? explicit?.accountRef;
    if (ref) return { ...explicit, cli: row.cli, accountRef: ref };
    if (row.cli === 'claude') return { ...explicit, cli: 'claude', accountRef: 'default' };
    const home = row.cli === 'codex' && sessions.sessionCodexHome(row);
    if (home && home === codexBinding.configDir) return codexBinding;
    const { profiles } = accountSettings(project);
    const profile = profiles.find(item => item.cli === row.cli && item.configDir === job?.accountDir);
    if (profile) return { ...explicit, cli: row.cli, accountRef: profile.accountRef };
    if (row.cli === 'agy') return explicit;
    return { ...explicit, cli: row.cli, accountRef: 'default' };
  }
  const accounts = projectAccounts(project, { now, report, notifications, options: accountOptions, accountBinding: boundAccount });
  const localAgentState = sessionOptions?.agentState ? undefined :
    createAgentState({ directory: agentStateDirectory(project), hc: false });
  const stopLocalAgentState = localAgentState?.subscribe(() => {});
  const roleRoster = roleRotationRoster(project);
  const sessions = ownedSessions(project, index, report, {
    ...sessionOptions, agentState: sessionOptions?.agentState ?? localAgentState, roleRoster, hostGrants: grants,
    ...accounts.collectors, memoryInjection: () => injection,
  });
  const projectMemory = createProjectMemory(project, { sessions, now, report, options: memoryOptions,
    providerOptions: memoryExtractorOptions, events: () => notifications.list(undefined, false, true), enqueueReview });
  const { memory } = projectMemory;
  injection = createMemoryInjection(project, memory, entry => !roleRules.ownsRuling(entry));
  const policyForTick = () => {
    try { return readPolicy(project, { optional: true }); }
    catch { return {}; }
  };
  let policy = policyForTick();
  const setTimer = schedulingOptions.setTimer ?? ((callback, delay) => setTimeout(callback, delay).unref());
  const scheduleQueue = createScheduleQueue(project, {
    now,
    setTimer: (callback, delay) => setTimer(() => runScheduled(callback), delay),
    clearTimer: schedulingOptions.clearTimer ?? clearTimeout,
    resume: resumeScheduled,
    onError: () => report('Could not resume a scheduled worker'),
  });
  let reminders;
  const delivery = projectDelivery(project, sessions, {
    ...deliveryOptions,
    onEvent(event) {
      const current = event.record && delivery.query({ id: event.record.id })[0];
      if (!current?.disposition || current.disposition === event.record.disposition) {
        reminders?.onDeliveryEvent(event);
      }
      return deliveryOptions.onEvent?.(event);
    },
  });
  const mail = inbox(project, sessions.transport, report, { delivery, replyLimit: () => policy.delivery?.replyBytes,
    isSeniorSender: addr => ['super', 'leader', 'auditor'].includes(sessions.rowFor(addr)?.role) });
  const reminderOwner = owner => {
    if (['super', 'leader', 'auditor'].includes(owner)) return liveRole(project, owner);
    return sessions.deliveryRow(owner);
  };
  reminders = projectReminders(project, delivery, {
    obligation: todos.get,
    settleMigrated(settled) {
      todos.sync(settled.map(({ row, fields }) => ({ ...row,
        close: { at: fields.resolvedAt, by: fields.resolvedBy, reason: fields.resolution } })));
      for (const { row, fields } of settled) {
        if (row.id === 'decision:' + row.subject) notifications.resolve(row.subject, fields);
      }
    },
    resolveOwner(owner, quotaNotice) {
      const row = reminderOwner(owner);
      return row && row.endedAt == null && (!quotaNotice || !quota.low(row)) && sessions.deliveryAddress(row);
    },
    ownerName: owner => reminderOwner(owner)?.role === 'worker' ? owner : reminderOwner(owner)?.role ?? owner,
    ownerFor(source) {
      const target = source.target && reminderOwner(source.target);
      const sender = source.sender && reminderOwner(source.sender);
      if (source.type === 'blocked') return reminderOwner(source.address)?.role === 'leader' ? 'super' : 'leader';
      if (source.type === 'abandoned') return sender?.role === 'leader' ? 'super' : 'leader';
      if (source.type === 'long-queue') return sender?.role === 'leader' && target?.role !== 'leader' ? 'leader' :
        target?.role === 'leader' ? 'super' : 'leader';
      return target?.role === 'leader' ? 'leader' : source.defaultOwner;
    },
    isResultDelivery: record => mail.messages.some(message => message.id === record.id &&
      (message.waveBatch || message.continuationBatch) && sessions.rowFor(message.target.addr)?.role === 'leader'),
    report, config: {
      ...reminderOptions,
      quotaFor(target, owner) {
        const row = reminderOwner(target);
        if (!row || row.endedAt != null) return;
        const pause = quota.pause(row);
        if (!pause || !owner) return pause;
        const recipient = [owner, 'leader', 'auditor'].find(role => {
          const candidate = reminderOwner(role);
          return candidate?.endedAt === null && !quota.low(candidate);
        });
        return { ...pause, owner: recipient ?? 'super' };
      },
      quotaQueueMs: deliveryOptions?.longQueueMs || policy.delivery?.workingQueueMs || defaultWorkingQueueMs,
      quotaQueue: quotaQueuedMessages,
      monitor: {
        ...reminderOptions.monitor,
        isEnded: addr => sessions.deliveryRow(addr)?.endedAt != null,
        stalls() {
          return overdueDeliveries(mail.messages, now(), defaultWorkingQueueMs).flatMap(({ message, since, reason }) => {
            if (['delivered', 'abandoned'].includes(delivery.query({ id: message.id })[0]?.status)) return [];
            const target = sessions.rowFor(message.target.addr);
            if (target?.endedAt != null) return [];
            const sender = message.from?.addr ?? (message.startup ? target?.parent : undefined) ??
              (message.userDelivery ? 'super' : undefined);
            const senders = [sender, ...(message.resultWorkers ?? []), ...(message.continuationMembers ?? [])
              .map(id => mail.messages.find(item => item.id === id)?.target.addr)].filter(Boolean).map(addr => {
              const role = reminderOwner(addr)?.role;
              return ['leader', 'auditor', 'super'].includes(role) ? role : addr;
            });
            return [{ id: message.id, project: target?.project ?? project, target: message.target.addr, role: target?.role,
              senders, since, reason }];
          });
        },
        roles(name) {
          const address = role => {
            const row = liveRole(name, role);
            return row && sessions.deliveryAddress(row);
          };
          return { leader: address('leader'), auditor: address('auditor'), super: address('super') ?? 'super',
            recipients: { leader: 'leader', auditor: 'auditor', super: 'super' } };
        },
      },
    },
    notifySuper(event) {
      notifications.add({ ...event, type: 'delivery-health', project, externalOnly: true });
    },
  });
  const quota = quotaReminders(project, {
    read: aliases => accounts.read(aliases, { preferLatestQuota: true }), settings: () => accountSettings(project),
    binding: boundAccount, rows: sessions.rows, reminders });
  function quotaQueuedMessages() {
    if (!quota.hasPausedAccounts()) return [];
    return mail.messages.flatMap(message => {
      if (message.phase !== 'queued' || message.combinedInto || heldDelivery(message)) return [];
      const row = sessions.rowFor(message.target.addr);
      const pause = row?.endedAt === null && quota.low(row);
      return pause ? [{ id: message.id, pauseId: pause.id, queuedAt: message.createdAt,
        target: sessions.deliveryAddress(row), sender: message.from?.addr ?? 'loom' }] : [];
    });
  }
  const agySwitch = agyAccountSwitch(project, {
    rows: sessions.rows, jobs: sessions.jobs,
    ready: async (row, job) => isReleased(job) ||
      (await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => undefined))?.state === 'idle',
    async replace(row, job, ref) {
      const options = { role: row.role, cwd: row.cwd, cli: row.cli, model: row.model, effort: row.effort, mode: row.backend };
      if (row.role === 'worker') {
        const cardId = currentCard(row, job) ?? job.firstId;
        const path = await writeWorkerHandoff(project, row, job.card ?? '', 'agy-account-switch', { cardId, startedAt: row.startedAt });
        const target = configuredAgyAccount(project);
        quota.assert(row, { accountRef: target.accountRef });
        if (row.endedAt === null) {
          const ended = await sessions.stop(row);
          if (ended.endedAt === null) throw new CommandError('not-ready', '原 agy Worker 尚未退出');
        }
        Object.assign(options, { task: row.task, wave: row.wave, ...job.scheduleRequest, parent: row.parent ? parentFor(row.parent) : undefined,
          prompt: `先读交接单 ${path}。核对原卡及工作区，只继续未完成事项。`, deliver: 'stream', barrier: undefined });
      } else {
        Object.assign(options, { 'handover-from': row.addr, prompt: '## 立即继续\n- 核对交接简报和在途事项后接任。' });
      }
      const successor = await sessions.prepareJob(options, undefined, checkBarrier, occupied, handoverState);
      successor.agySwitchFrom = row.addr;
      sessions.persistJob(successor);
      try {
        const active = await launchSession(successor);
        sessions.requireLive(active);
        if (row.role === 'worker') mail.rerouteScheduledMessages(row.addr, sessions.targetBinding(active));
      } catch (error) {
        await sessions.failSpawn(successor, error);
        throw error;
      }
      return successor;
    },
  });
  function refreshQuota(settings) {
    quota.refresh([...['claude', 'opencode'].map(cli => ({ cli, accountRef: 'default' })), codexBinding, ...settings.profiles]);
  }

  function activateDelivery() {
    delivery.activate();
    mail.syncDispositions();
    reminders.activate(new Map(notifications.list(project, false, true)
      .filter(event => event.type === 'needs-decision' && event.resolvedAt != null)
      .map(event => ['decision:' + event.id, event])));
    refreshQuota(accountSettings(project));
  }

  function todoList(filters) {
    const active = reminders.list(filters);
    const known = new Set(active.map(item => item.id));
    return [...active, ...todos.list(filters).filter(item => item.project === project &&
      !known.has(item.id) && !reminders.isMigrated(item.id))];
  }
  const hotswapPausedAddrs = new Set();
  const codexVaultEnv = accountOptions.env ?? process.env;
  const makeDefaultCodexVault = codexHome => createCodexVault({
    codexHome,
    env: codexVaultEnv,
    vaultDir: accountOptions.codexVaultDir,
    lockDir: accountOptions.lockDir,
    storage: accountOptions.codexVaultStorage,
    now,
  });
  const defaultCodexSwapAuth = async ({ codexHome, targetAccount }) => {
    const vault = makeDefaultCodexVault(codexHome);
    const switched = await vault.switchAccount(targetAccount, {
      codexHome,
      requireStoppedDaemon: true,
      requireDaemonVerification: true,
      // The coordinator drains matching sessions and stops credential writers before the swap.
      checkActiveSessions: async () => ({ active: false, count: 0 }),
    });
    return {
      ...switched,
      fromAccount: switched.from?.alias ?? switched.from?.id ?? null,
      toAccount: switched.to?.alias ?? switched.to?.id ?? targetAccount,
      expectedAccountId: switched.to.id,
    };
  };
  const defaultCheckConfig = async ({ codexHome }) => {
    try {
      await ensureCodexHomeConfig(codexHome);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: error?.code ?? 'invalid-config',
        message: error?.message ?? String(error),
      };
    }
  };
  const defaultStopDaemon = async ({ codexHome }) => stopCodexDaemon(codexHome, {
    env: codexVaultEnv,
    ...(accountOptions.codexDaemonOptions ?? {}),
  });
  async function verifyRestartedCodex({ codexHome, expectedAccount }) {
    const vault = makeDefaultCodexVault(codexHome);
    const raw = await vault.storage.readLiveAuth(codexHome);
    const tokens = raw && JSON.parse(raw).tokens;
    const claims = decodeJwtPayload(tokens?.id_token);
    const access = decodeJwtPayload(tokens?.access_token);
    const expectedEmail = claims?.email ?? claims?.['https://api.openai.com/profile']?.email ?? access?.email;
    const observed = await readCodexDaemonAccount(resolveCliExecutable('codex', { env: codexVaultEnv }), {
      env: { ...codexVaultEnv, CODEX_HOME: codexHome }, deadline: performance.now() + 8_000,
    }).catch(() => null);
    if (observed?.account?.type !== 'chatgpt') return null;
    const reportedId = observed.account.accountId ?? observed.accountId;
    if (reportedId != null) return reportedId === expectedAccount ? { accountId: expectedAccount, verified: true } : null;
    if (typeof expectedEmail !== 'string' || typeof observed.account.email !== 'string' ||
        observed.account.email.toLowerCase() !== expectedEmail.toLowerCase()) return null;
    const known = await vault.listAccounts();
    const target = known.find(row => row.id === expectedAccount);
    if (!target?.accountMasked || known.some(row => row.id !== target.id && row.accountMasked === target.accountMasked)) return null;
    return { accountId: expectedAccount, verified: true };
  }
  const defaultRestartDaemon = async ({ codexHome, expectedAccount, daemonWasStopped, tuiSessions, requireDaemonVerification }) => {
    if (!daemonWasStopped && !tuiSessions?.length && !requireDaemonVerification && !accountOptions.codexDaemonSpawn) {
      return { restarted: false, skipped: true, codexHome };
    }
    return restartCodexDaemon(codexHome, {
      env: codexVaultEnv, expectedAccount,
      codexBinary: accountOptions.codexDaemonOptions?.codexBinary ?? resolveCliExecutable('codex', { env: codexVaultEnv }),
      ...(accountOptions.codexDaemonSpawn && { spawnDaemon: accountOptions.codexDaemonSpawn }),
      ...(accountOptions.codexDaemonOptions ?? {}),
    });
  };
  const defaultCheckResidualDaemon = async ({ codexHome }) => {
    const { livePids } = await cleanStaleCodexDaemonFiles(codexHome, {
      env: codexVaultEnv,
      ...(accountOptions.codexDaemonOptions ?? {}),
    });
    if (livePids.length) {
      return { ok: false, code: 'active-codex-daemon', message: 'A Codex app-server is still running after stop' };
    }
    return { ok: true };
  };
  const codexHotswap = createCodexHotswapCoordinator({
    listSessions: async () => sessions.rows()
      .filter(row => row.endedAt === null && row.cli === 'codex')
      .map(row => ({
        addr: row.addr,
        cli: row.cli,
        backend: row.backend,
        tui: row.backend === 'tui',
        ...(row.backend === 'tui' && { daemonAttached: sessions.jobs.get(row.addr)?.tui?.daemonAttached === true }),
        codexHome: sessions.sessionCodexHome(row),
        sessionId: row.sessionId,
        threadId: row.sessionId,
        cwd: row.cwd,
        model: row.model,
        effort: row.effort,
        rolloutPath: row.transcriptPath,
      })),
    isSessionBusy: async session => {
      const row = sessions.rowFor(session.addr);
      if (!row || row.endedAt !== null) return false;
      const snapshot = await sessions.transport.inspect(sessions.targetBinding(row));
      return snapshot.state === 'busy' || Boolean(snapshot.active);
    },
    pauseDeliveries: async ({ sessions: targets }) => {
      for (const session of targets) hotswapPausedAddrs.add(session.addr);
    },
    resumeDeliveries: async ({ sessions: targets }) => {
      for (const session of targets ?? []) hotswapPausedAddrs.delete(session.addr);
    },
    stopSessionProcess: async session => {
      const row = sessions.rowFor(session.addr);
      if (!row || row.endedAt !== null) return;
      await sessions.suspendForHotswap(row, now());
    },
    restartSessionWithResume: async (session, { codexHome }) => {
      const row = sessions.rowFor(session.addr);
      if (!row || row.endedAt !== null) throw new Error(`Session ${session.addr} is no longer live`);
      const resumed = await sessions.resumeFromHotswap(row, mail, { codexHome });
      return { addr: resumed.addr, sessionId: resumed.sessionId, threadId: resumed.sessionId };
    },
    swapAuth: accountOptions.codexSwapAuth ?? sessionOptions?.codexSwapAuth ?? defaultCodexSwapAuth,
    checkConfig: accountOptions.codexCheckConfig ?? defaultCheckConfig,
    stopDaemon: accountOptions.codexStopDaemon ?? defaultStopDaemon,
    restartDaemon: accountOptions.codexRestartDaemon ?? defaultRestartDaemon,
    verifyAccount: accountOptions.codexVerifyAccount ?? (accountOptions.codexRestartDaemon ? undefined : verifyRestartedCodex),
    checkTuiAlive: async session => {
      const row = sessions.rowFor(session.addr);
      if (!row || row.endedAt !== null) return false;
      const snapshot = await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => null);
      return Boolean(snapshot?.state && snapshot.state !== 'finished' && snapshot.state !== 'missing');
    },
    checkResidualDaemon: accountOptions.checkResidualDaemon ?? sessionOptions?.checkResidualDaemon ?? defaultCheckResidualDaemon,
    now,
    ...(accountOptions.codexHotswapOptions ?? {}),
  });
  const manualCodex = createManualCodexRpc(project, {
    env: codexVaultEnv, lockDir: accountOptions.lockDir, fetchImpl: accountOptions.fetchImpl, now,
    makeVault: makeDefaultCodexVault,
    checkActiveSessions: async codexHome => ({
      active: sessions.rows().some(row => row.endedAt === null && row.cli === 'codex' && sessions.sessionCodexHome(row) === codexHome),
    }),
    switchAccount: ({ codexHome, ...args }) => codexHotswap.switchCodexAccount({
      ...args, codexHome: codexHome ?? resolveCodexHome({ env: codexVaultEnv }), requireDaemonVerification: true,
      confirmSwitch: ({ codexHome: home, switchId, accountId }) => makeDefaultCodexVault(home).confirmDaemonSwitch(switchId, accountId),
    }),
  });
  const org = organization(project, index, sessions, mail, now, report);
  const watchJournal = join(project, '.project', 'watch', 'events.jsonl');
  const recordedLiveness = new Map(jsonRows(prepareJournal(watchJournal)).filter(event => event.liveness).map(event => [event.addr, event]));
  const idleAlarm = projectIdleAlarm(project);
  const charter = watchCharter(project);
  const processActivity = sessionProcessActivity(now);
  const childActivity = new Map();
  let nextProcessSample = -Infinity;
  let healthRoles = [];
  const deliveries = addr => mail.messages.filter(message => message.target.addr === addr);
  const receiptFor = message => ({ ...receipt(message, now()), deliveryId: message.id, phase: message.phase,
    ...(message.dispatch && { dispatch: message.dispatch, dispatchReason: message.dispatchReason }),
    ...(message.nextCard && { nextCard: true }),
    ...(message.issue === auditorWakeFiltered && { reason: auditorWakeFiltered, nextWakeDigest: Boolean(message.from) }) });
  const saved = (target, text, fields = {}) => {
    const message = mail.enqueue({
      id: randomUUID(), createdAt: now(), target, text, requestedMode: 'queue', mode: 'queue', phase: 'queued', ...fields,
    });
    todos.sync(message.gateId ? todoSources() : messageTodos(message));
    return message;
  };
  function enqueueReview(id, text, routedTo) {
    const reviewer = liveRole(project, 'super');
    if (!reviewer || reviewer.addr === routedTo) return reviewer?.addr;
    const deliveryId = batchDeliveryId('memory-proposal:' + id, reviewer.addr);
    if (!mail.messages.some(message => message.id === deliveryId)) {
      saved(sessions.targetBinding(reviewer), 'User memory proposal for Super review\n' + text,
        { id: deliveryId, memoryReview: true, superPriority: true });
    }
    return reviewer.addr;
  }
  projectMemory.captureBoundaries();
  const rotation = selfRotation(project, { sessions, index, mail, notifications, now, spawn: spawnSession, failHandover, inFlight: rotationWork, report,
    beginRotation: (row, overrides, launch) => lifecycle.beginRotation(row, overrides, launch),
    cancelRotation: (row, job) => lifecycle.cancelRotation(row, job),
    v2: () => v2, cleanBoundary: name => rotationBoundary(name, sessions.rows().filter(row => row.project === name)) });
  const v2 = rotationPolicy(project, { now, sessions, mail, notifications, policy: policyForTick,
    propose: rotation.propose, emergency: rotation.emergency, reviewNote: queueRotationNoteReview });
  function queueRotationNoteReview(member, row, request, work, id) {
    const messageId = batchDeliveryId(id, 'v2-note-review');
    if (mail.messages.some(message => message.id === messageId)) return messageId;
    const proof = replyForDelivery(project, request.note, 0);
    saved(sessions.targetBinding(member), [
      `请先核对 ${row.role} ${row.addr} 的交接单，用命令确认 SHA、路径及在途项。`, proof,
      `loomd 在途项：${work.map(item => [item.task, item.addr].filter(Boolean).join(' ')).join(' · ') || '无'}`,
      `用 "$LOOM_BIN" internal rotation-policy verify-note --target ${row.addr} --id ${id} --verdict pass|fail --detail TEXT --evidence FILE[:LINE] 登记。`,
    ].join('\n'), { id: messageId, rotationVerification: true, rotationVerifier: true });
    return messageId;
  }
  const budget = roleBudget(project, { now, sessions, notifications, batchDeliveryId, report, signalRotation: rotation.propose,
    shadowWindow: roleRotationWindow,
    factualErrors(row, identity) {
      const seen = new Set();
      return org.notices().filter(event => event.type === 'fact-miss' && event.addr === row.addr &&
        event.sessionId === identity.sessionId && event.generation === identity.generation).flatMap(event => {
        const independent = event.misses.some(({ kind, value }) => !seen.has(JSON.stringify([kind, value])));
        for (const { kind, value } of event.misses) seen.add(JSON.stringify([kind, value]));
        return independent ? [{ ...identity, id: event.id, verified: true, independent: true }] : [];
      });
    },
    observeRotation: (row, usage, snapshot, safe) => v2.observe(row, usage, { ...snapshot,
      health: progress.get(row.addr)?.health?.status }, safe), policyV2: v2.enabled });
  const parentFor = addr => sessions.routeParent(addr)?.addr ?? addr;
  const roleRules = createRoleRules(project, { deliveries, scope: v2.activeScope, report,
    events: row => row.cli === 'claude' && row.backend === 'tui' ?
      claudeCompactionEvents(row, sessions.events(row.addr)) : sessions.events(row.addr) });
  const ruleStatus = row => {
    const job = sessions.jobs.get(row.addr);
    return job && row.role !== 'reviewer' ? roleRules.status(row, job) : undefined;
  };
  function scheduledSuccessor(row) {
    const visited = new Set();
    for (;;) {
      visited.add(row.addr);
      const next = [...sessions.jobs.values()].find(job => job.scheduleResumeFrom === row.addr &&
        mail.messages.some(message => message.id === job.firstId && message.target.addr === job.row.addr));
      if (!next) return row;
      const replacement = sessions.rowFor(next.row.addr);
      if (!replacement || visited.has(replacement.addr)) return row;
      row = replacement;
    }
  }
  const waitingForSchedule = addr => {
    const id = sessions.jobs.get(addr)?.scheduleStopPending;
    return id !== undefined && scheduleQueue.list().some(entry => entry.id === id);
  };
  const targetEnded = addr => sessions.rowFor(addr)?.endedAt != null;
  function inactiveRotationCaller(addr) {
    const row = sessions.rowFor(addr);
    const job = sessions.jobs.get(addr);
    if (sessions.retiring(addr) || job?.roleRotationAttempt && sessions.awaitingBrief(job)) return row;
  }
  const senior = row => row.role === 'leader' || row.role === 'auditor';
  const liveRole = (name, role) => sessions.rows().findLast(row => {
    const job = sessions.jobs.get(row.addr);
    return row.project === name && row.role === role && row.endedAt === null && job && !job.stopping && !job.handoverFailure &&
      !sessions.awaitingBrief(job) && !sessions.successorOf(row.addr) && !sessions.retiring(row.addr);
  });
  let health = new Map();
  const liveness = createLiveness({ now, hangMs: watchOptions?.busyMs });
  const progress = new Map();
  const observations = new Map();
  const startupBlockers = new Map();
  const failedWorkerLaunches = new Map();
  const desktop = externalNotification !== notifyExternal || desktopEnabled() ? async (name, batch) => {
    try { await externalNotification(name, batch); }
    catch (error) { report(`macOS project notification: ${error.message}`); return false; }
  } : undefined;

  async function pushNotifications() {
    const history = notifications.list(undefined, false, true);
    await notifications.push(async batch => {
      const { project: name, pushBatch } = batch[0];
      const resumed = batch[0].type === 'worker-schedule-resumed';
      const id = batchDeliveryId(pushBatch, resumed ? 'parent' : 'super');
      const existing = mail.messages.find(message => message.id === id);
      if (existing) return existing.target.addr;
      if (resumed) {
        const parent = sessions.routeParent(batch[0].addr);
        if (parent?.endedAt !== null || sessions.jobs.get(parent.addr)?.stopping) return;
        saved(sessions.targetBinding(parent), batch.map(event => event.text).join('\n'),
          { id, projectEvents: batch.map(event => event.id) });
        return parent.addr;
      }
      if (batch[0].auditor) {
        const auditor = liveRole(name, 'auditor');
        if (auditor) {
          const details = batch.map(event => event.text).join('\n');
          const deliveryEscalations = batch.map(event => event.deliveryId).filter(Boolean);
          const heading = batch[0].retryRoute ? 'Loom 项目停滞' : 'Loom delivery infrastructure exception';
          saved(sessions.targetBinding(auditor), heading + '\n\n' + details, {
            id, auditorNotice: true, ...(deliveryEscalations.length && { deliveryEscalations }), projectEvents: batch.map(event => event.id),
            ...(batch[0].retryRoute && { idleAlarm: true }),
          });
          return auditor.addr;
        }
        return;
      }
      const rows = sessions.rows();
      const superSession = rows.findLast(row => row.role === 'super' &&
        row.project === name && row.endedAt === null && sessions.jobs.has(row.addr));
      if (superSession && !batch[0].externalOnly) {
        const details = [...new Set(batch.map(event => event.phase !== undefined ? `[${event.phase}] ${event.text}` :
          event.text ?? `${event.type} ${event.addr ?? ''} ${event.reason ?? ''}`.trim()))];
        const heading = `Loom 项目通知：${[...new Set(batch.map(event => event.type))].join(', ')}`;
        saved(sessions.targetBinding(superSession), [heading, ...details].join('\n\n'),
          { id, projectEvents: batch.map(event => event.id),
            ...(batch.some(event => event.type === 'needs-decision') && { superPriority: true }),
            ...(batch.every(event => event.retryRoute) && { idleAlarm: true }) });
        return superSession.addr;
      }
    }, desktop, event => !retiredTodoNotices.has(event.type) && (event.type !== 'needs-decision' ||
      event.resolvedAt == null && (event.addr || event.reason || history.some(other =>
        other.project === event.project && other.batch === event.batch && other.pushedAt == null &&
        !other.logOnly && !retiredTodoNotices.has(other.type) && other.type !== 'needs-decision'))));
  }

  const watcher = createWatcher({
    listSessions: () => sessions.rows().filter(row => (row.backend === 'headless' || row.pane) && !isReleased(sessions.jobs.get(row.addr))),
    inspectAgent: agentView,
    readHooks(row) {
      const events = sessions.events(row.addr);
      return row.cli === 'claude' && row.backend === 'tui' ? withClaudeTranscriptStops(row, events, row.sessionId) : events;
    },
    eventFile: watchJournal,
    hc: sessions.managedHc, report, now, ...watchOptions, managedLiveness: true,
    async inspectRuntime(row) {
      const snapshot = await sessions.transport.inspect(sessions.targetBinding(row));
      const last = snapshot.events.findLast(event => ['stuck', 'recovered'].includes(event.type));
      return { state: progress.get(row.addr)?.health?.status === 'waiting-poll' ? 'waiting-poll' : snapshot.state,
        reason: snapshot.reason ?? (last?.type === 'stuck' ? last.reason : undefined),
        lastEventAt: snapshot.runtimeStatus?.lastEventAt ?? snapshot.active?.since ?? row.startedAt };
    },
    enqueue: async ({ addr, message, eventId }) => receiptFor(saved(sessions.targetBinding(sessions.rowFor(addr)), message,
      { id: eventId, watchResume: true })),
  });

  const workers = () => sessions.rows().filter(row => row.role === 'worker' && sessions.jobs.has(row.addr));
  const superseded = (worker, rows) => rows.some(row => row.project === worker.project && row.task === worker.task &&
    row.startedAt > worker.startedAt);
  const workPending = message => !deliveryFailed(message) && !message?.completion?.body && !message?.completion?.noReply;
  const messagesForWorker = (row, job) => deliveries(row.addr).filter(message => message.id !== job.firstId && workPending(message));
  function occupied(row) {
    const job = sessions.jobs.get(row.addr);
    return !job || workPending(mail.messages.find(message => message.id === job.firstId)) || messagesForWorker(row, job).length > 0;
  }

  function rotationWork(row) {
    return sessions.rows().filter(item => item.endedAt === null && item.role === 'worker' &&
      item.project === row.project && parentFor(item.parent) === row.addr && occupied(item));
  }

  function rotationBoundary(name, rows) {
    return !rows.some(row => row.endedAt === null && row.role === 'worker' &&
      sessions.jobs.has(row.addr) && occupied(row)) &&
      !index.rotations().some(item => item.project === name && item.verifiedAt === null && item.failedAt === null);
  }

  function handoverState(old) {
    const active = sessions.rows().filter(row => row.role === 'worker' &&
      row.project === old.project && parentFor(row.parent) === old.addr);
    const latest = [...new Map(active.map(row => [row.task ?? row.addr, row])).values()];
    const pending = pendingWork(mail.messages, old.addr, parentFor, targetEnded);
    const ids = new Set(pending.pendingDeliveries.map(item => item.id));
    const resultWorkers = new Set(mail.messages.filter(message => ids.has(message.id)).flatMap(message => [
      ...(message.resultWorkers ?? []), ...(message.continuationMembers ?? []).map(id =>
        mail.messages.find(item => item.id === id)?.target.addr),
    ]));
    const cards = latest.flatMap(row => {
      const result = deliveries(row.addr).findLast(message => message.completion?.body)?.completion.body;
      const work = row.endedAt === null && occupied(row);
      return work || isBlockedReply(result) || resultWorkers.has(row.addr) ? [{ row, work, result }] : [];
    });
    const packets = mail.messages.filter(message => message.gatePacket && message.completion?.body &&
      sessions.rowFor(message.target.addr)?.project === old.project)
      .sort((a, b) => b.completion.at - a.completion.at).slice(0, 4);
    const gates = notifications.list(old.project, false, true).filter(gateBoundary).slice(-4);
    return leaderHandoverState(project, { cards, pending, packets, gates });
  }

  const rotationAction = 'reviewed rotation readiness';
  const rotationViews = new Map();
  const rotationObservers = new Set();
  const rotationAbort = new AbortController();
  const rotationRow = record => sessions.rowFor(record.launchId.split(':', 1)[0]);

  async function observeRoleRotation(row) {
    const view = await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => undefined);
    rotationViews.set(row.addr, view);
  }

  function roleRotationWindow(row, view = rotationViews.get(row.addr)) {
    return {
      activity: view?.state === 'idle' && !view.active && !view.userPrompt ? 'idle' :
        view?.active || view?.userPrompt || view?.state === 'busy' ? 'busy' : 'unknown',
      reviewingCards: workers().filter(card => card.project === row.project && card.endedAt === null && occupied(card)).length,
      reviewingGates: todos.list({ all: false }).filter(item => item.project === row.project && item.kind === 'gate').length,
      blockingHandovers: index.rotations().filter(item => item.project === row.project && item.verifiedAt == null && item.failedAt == null).length,
    };
  }

  function waitForRotation(read, signal) {
    signal = AbortSignal.any([signal, rotationAbort.signal]);
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        rotationObservers.delete(check);
        signal.removeEventListener('abort', cancel);
        fn(value);
      };
      const cancel = () => finish(reject, new CommandError('receipt-timeout', 'Rotation receipt wait expired'));
      const check = () => {
        try {
          const result = read();
          if (result !== undefined) finish(resolve, result);
        } catch (error) { finish(reject, error); }
      };
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      rotationObservers.add(check);
      check();
    });
  }

  function rotationSummary(record) {
    const row = record.session ? rotationRow(record.session) : record;
    const phase = v2.activeScope(row.project).phase;
    const head = baseHead(row.project);
    return {
      phase: typeof phase === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,59}$/i.test(phase) ? phase : 'active',
      shas: { head: head || null, base: row.baseCommit || null, rulings: rulingsVersion(row.project) },
      redLines: ['no-credentials', 'scoped-write'],
      inFlightCards: rotationWork(row).filter(item => safeName.test(item.task ?? '') && item.task.length <= 60)
        .map(item => ({ id: item.task, state: 'active', owner: 'worker' })),
      pendingItems: todos.list().filter(item => item.project === row.project && item.resolvedAt == null &&
        /^[a-z0-9][a-z0-9_.:-]{0,59}$/i.test(item.id ?? '')).map(item => ({ id: item.id })),
    };
  }

  function witnessedRotationNote(row) {
    const summary = rotationSummary(row);
    const facts = v2.repositoryFacts(row);
    const status = ['Branch', 'Base SHA', 'WIP'].map(label => `${label}: ${facts[label]}`).join('\n');
    const contents = [status, 'Verify the fixed rulings digest against .project/rulings.md.',
      'Review the checked-in decision ledger.', 'Review the pending items below.',
      'Follow the cited project rulings.', 'Verify the fixed project versions and report rotation readiness.',
      'Inspect deliveries reassigned to this role after activation.'];
    return handoverFields.map((field, index) => `## ${field}\n${contents[index]}`).join('\n\n') +
      '\n\n' + buildHandoverBrief(row, summary);
  }

  async function mutateRoleRotation(action) {
    const applied = await runScheduled(async () => ({ value: await action() }));
    if (!applied) throw new CommandError('not-ready', 'loomd is not accepting role rotation writes');
    return applied.value;
  }

  async function openRoleSuccessor(row, spec) {
    const job = await mutateRoleRotation(async () => {
      const predecessor = sessions.jobs.get(row.addr);
      const next = await sessions.prepareJob({ cli: spec.cli, model: spec.model, effort: spec.effort ?? undefined,
        cwd: spec.cwd, mode: spec.channel, role: row.role, 'handover-from': row.addr,
        'trust-workspace': predecessor.autoTrustWorkspace }, undefined, checkBarrier, occupied, handoverState,
      { roleRotationAttempt: spec.rotationAttemptId, inheritFast: true });
      if (next.row.cli !== 'claude') {
        if (predecessor.account) next.account = predecessor.account;
        for (const key of ['accountRef', 'accountDir', 'codexHome']) next[key] = predecessor[key];
      }
      quota.assert(next.row, next);
      sessions.persistJob(next);
      try {
        const opened = await launchSession(next);
        sessions.requireLive(opened);
      } catch (error) {
        await sessions.failSpawn(next, error);
        if (sessions.rowFor(next.row.addr)?.endedAt === null) throw new CommandError('startup-cleanup-failed', 'Successor startup needs reconciliation');
        throw error;
      }
      return next;
    });
    try {
      return await waitForRotation(() => {
        const fresh = sessions.rowFor(job.row.addr);
        if (fresh?.endedAt !== null) throw new CommandError('successor-exited', 'Successor exited during startup');
        if (fresh.sessionId && sessions.lifecycleAttached(fresh)) return fresh;
      }, AbortSignal.timeout(60_000));
    } catch (error) {
      try { await mutateRoleRotation(async () => {
        const fresh = sessions.rowFor(job.row.addr);
        if (fresh?.endedAt === null) await sessions.stop(fresh);
      }); }
      catch { throw new CommandError('startup-cleanup-failed', 'Successor startup needs reconciliation'); }
      throw error;
    }
  }

  async function deliverRoleHandover({ successor, attemptId, brief, briefDigest, acknowledgement }) {
    const row = rotationRow(successor);
    const job = sessions.jobs.get(row.addr);
    if (job.roleRotationAttempt !== attemptId) throw new CommandError('replacement-identity-unsafe', 'Rotation attempt changed');
    const sent = await mutateRoleRotation(() => {
      const id = batchDeliveryId(attemptId, row.addr);
      const existing = mail.messages.find(message => message.id === id);
      if (existing) return existing;
      job.firstId = id;
      sessions.persistJob(job);
      const text = [brief.trimEnd(), '## First turn', 'Return the acknowledgement on its own line.',
        'To report the readiness review instead, verify the rulings digest against the project and return Rulings SHA-256 and DONE ' + rotationAction + '.',
        'Brief SHA-256: ' + briefDigest, acknowledgement].join('\n');
      return saved(sessions.targetBinding(row), text, { id, startup: true, handoverVerification: true, roleRotation: true });
    });
    return waitForRotation(() => {
      const message = mail.messages.find(item => item.id === sent.id);
      if (deliveryFailed(message) || sessions.rowFor(row.addr)?.endedAt != null) return { delivered: false };
      if (message?.received?.sessionId === successor.sessionId && !message.received.recovered) {
        return { delivered: true, deliveryId: sent.id };
      }
    }, AbortSignal.timeout(180_000));
  }

  function roleHandoverReceipt({ successor, deliveryId, briefDigest, signal }) {
    const row = rotationRow(successor);
    return waitForRotation(() => {
      const message = mail.messages.find(item => item.id === deliveryId);
      if (deliveryFailed(message) || sessions.rowFor(row.addr)?.endedAt != null) {
        throw new CommandError('successor-exited', 'Successor can no longer confirm the handover');
      }
      const done = reliableCompletion(row, message);
      if (!done || terminalBlock(message)) return;
      const body = done.body?.trim() ?? '';
      const claims = body.split(/\r?\n/).filter(line => !/^(?:Brief|Rulings) SHA-256: /.test(line)).join('\n');
      const claimedDigest = ruleFields(body).get('Brief SHA-256');
      const completed = body.split(/\r?\n/).filter(line => /^DONE(?:\s|$)/.test(line));
      const blocked = /^MISMATCH(?:\b|$)/im.test(body);
      const verified = !blocked && claimedDigest === briefDigest &&
        body.split(/\r?\n/).includes('Rulings SHA-256: ' + rulingsVersion(row.project)) &&
        startedOutstanding(rotationAction, completed) &&
        !checkFacts(claims, row.cwd, project, undefined, { locationsOnly: true }).misses.length;
      return { completed: true, sessionId: done.sessionId, deliveryId, turnId: done.turnId ?? deliveryId,
        blocked, text: body, briefDigest: claimedDigest, ...(verified && { kind: 'business-turn', verified }) };
    }, signal);
  }

  async function closeRoleRotation(row) {
    if (!row) throw new CommandError('not-ready', 'Rotation session is unavailable for close');
    await mutateRoleRotation(async () => {
      const replacement = sessions.successorOf(row.addr);
      if (row.endedAt === null) {
        if (replacement?.herdr && !replacement.herdrPublished) await sessions.publishSuccessor(replacement);
        await sessions.stop(row);
      }
      if (replacement) {
        const next = sessions.rowFor(replacement.row.addr);
        const done = mail.messages.find(message => message.id === replacement.firstId)?.completion;
        mail.handoverMessages(row.addr, sessions.targetBinding(next), true);
        const pending = index.beginRotation({ successor: next.addr, predecessor: row.addr, project: row.project,
          role: row.role, startedAt: next.startedAt });
        if (pending) throw new CommandError('rotation-in-progress', 'A previous handover is awaiting reconciliation');
        index.bindRotation(next.addr, now());
        index.reportRotation(next.addr, { at: done.at, turn: done.turnId ?? replacement.firstId, misses: 0 });
      }
    });
  }

  function reliableCompletion(row, message) {
    const done = message?.completion;
    const receipt = message?.received;
    return done && !done.unconfirmed && (!done.outcome || done.outcome.kind === 'completed') &&
      row.sessionId && receipt?.sessionId === row.sessionId && !receipt.recovered &&
      done.sessionId === receipt.sessionId && done.turnId === receipt.turnId ? done : undefined;
  }

  function ruleFields(body) {
    return new Map(body.split(/\r?\n/).flatMap(line => {
      const match = /^(Brief SHA-256|ruleVersion|rulingsVersion): (\S+)$/.exec(line);
      return match ? [[match[1], match[2]]] : [];
    }));
  }

  function versionsMatch(rules, fields) {
    return rules &&
      fields.get('ruleVersion') === rules.ruleVersion && fields.get('rulingsVersion') === rules.rulingsVersion;
  }

  function handoverRules(job, row, message) {
    // First-turn usage can stale the live rule status before this receipt is checked.
    if (!row || !message.startup || message.id !== job.firstId || message.target.addr !== row.addr) return;
    const received = message.received;
    if (!received?.sessionId || received.recovered || received.sessionId !== row.sessionId) return;
    const rules = message.roleRules;
    if (!rules || rules.addr !== row.addr) return;
    if (rules.sessionId && rules.sessionId !== received.sessionId) return;
    return rules;
  }

  function normalizedHandoverAck(job, row, message, done = reliableCompletion(row, message)) {
    return done && acknowledges({ completed: true, sessionId: done.sessionId, deliveryId: message.id,
      turnId: done.turnId ?? message.id, text: done.body }, { successor: row, deliveryId: message.id,
      acknowledgement: job.handoverAck, briefDigest: job.handoverDigest });
  }

  function firstWorkReport(job, row, message) {
    const done = reliableCompletion(row, message);
    if (!done || terminalBlock(message)) return {};
    const body = done.body?.trim();
    if (!body) return { problem: 'first-turn-missing-acknowledgement' };
    const ack = normalizedHandoverAck(job, row, message, done);
    const fields = ruleFields(body);
    if (fields.has('Brief SHA-256') && fields.get('Brief SHA-256') !== job.handoverDigest) {
      return { problem: 'payload-mismatch' };
    }
    if (/^MISMATCH(?:\b|$)/im.test(body)) return { problem: 'first-report-mismatch' };
    if (!job.handoverDigest || !fields.has('Brief SHA-256') ||
        !fields.has('ruleVersion') || !fields.has('rulingsVersion')) {
      return ack ? {} : { problem: 'first-turn-missing-acknowledgement' };
    }
    if (!versionsMatch(handoverRules(job, row, message), fields)) return { problem: 'first-report-rules-mismatch' };
    if (!v2.reportMatches(job, body)) return { problem: 'first-report-mismatch' };
    const claims = body.split(/\r?\n/).filter(line =>
      !/^(?:HANDOVER-ACK |Brief SHA-256: |ruleVersion: |rulingsVersion: )/.test(line)).join('\n');
    if (checkFacts(claims, row.cwd, project, undefined, { locationsOnly: true }).misses.length) {
      return { problem: 'first-report-mismatch' };
    }
    const completed = body.split(/\r?\n/).filter(line => /^DONE(?:\s|$)/.test(line));
    if (!startedOutstanding(job.handoverItems[0], completed)) {
      return ack ? {} : { problem: 'first-turn-missing-acknowledgement' };
    }
    return { done };
  }

  async function settleClaudeRecovery() {
    for (const job of sessions.jobs.values()) {
      if (!job.claudeRecovery) continue;
      const row = sessions.rowFor(job.row.addr);
      if (row?.endedAt !== null) continue;
      const first = deliveries(row.addr).find(message => message.recoveryCheck === job.claudeRecovery.after);
      const done = reliableCompletion(row, first);
      if (!done) continue;
      const body = done.body?.trim() ?? '';
      const rules = ruleStatus(row);
      if (v2.reportMatches({ rotationFacts: job.claudeRecovery.facts }, body) &&
          rules?.state === 'sent' && versionsMatch(rules, ruleFields(body)) && /^DONE(?:\s|$)/m.test(body)) {
        delete job.claudeRecovery;
        sessions.persistJob(job);
      } else {
        await sessions.stop(row);
      }
    }
  }

  const handoverRestricted = addr => [...sessions.jobs.values()].some(job =>
    job.handoverAck && !job.handoverBound && !job.handoverFailure && !job.stopping &&
    sessions.rowFor(job.row.addr)?.endedAt === null && (job.row.addr === addr || job.handoverFrom === addr));

  async function settleV2Handover(job, row, message, rotation) {
    const record = v2.pending(row.addr) ?? v2.begin(sessions.rowFor(job.handoverFrom), job, job.rotationPhase);
    if (record.failed) {
      if (!job.stopping || rotation.failedAt == null) await sessions.failSpawn(job, new Error(record.failed.reason));
      return;
    }
    const old = sessions.rowFor(record.predecessor);
    const verification = record.verification;
    const { done, problem } = firstWorkReport(job, row, message);
    const reason = record.cancelled ? 'verification-cancelled' : problem ??
      (verification?.verdict === 'fail' ? 'first-report-rejected' :
        !done && v2.firstReportExpired(record) ? 'first-report-timeout' :
        job.error ?? (row.endedAt !== null ? 'successor-exited' : deliveryFailed(message) ? message.issue : undefined));
    if (reason) {
      v2.fail(old, job, reason);
      await failHandover(job, reason);
      return;
    }
    if (!done) return;
    if (!verification) {
      const announced = v2.ready(row, done.body, message.id);
      v2.verificationTimeout(row, announced);
      return;
    }
    const target = sessions.targetBinding(row);
    const plan = record.messages ?? mail.handoverMessages(old.addr, target);
    if (!record.completedAt) {
      v2.savePlan(row, plan);
      if (!job.handoverBound) sessions.bindSuccessor(old, row);
      index.reportRotation(row.addr, { at: verification.at, turn: done.turnId ?? message.id, misses: 0 });
      mail.handoverMessages(old.addr, target, true);
      v2.finish(row, plan);
    }
    sessions.finalizeV2(job);
    await retirePredecessor(job).catch(error => report(`handover retirement: ${error.message}`));
  }

  async function failHandover(job, reason) {
    const row = sessions.rowFor(job.row.addr);
    const type = `${row.role}-handover-failed`;
    const title = row.role === 'leader' ? 'Leader' : 'Auditor';
    const at = now();
    notifications.add({ id: `${type}:${job.firstId}`, project: row.project, type,
      addr: row.addr, deliveryId: job.firstId, reason, at, ...(job.selfRotationId && { logOnly: true }),
      text: `${title} ${row.addr} 交接失败（${reason}）。` });
    await sessions.failHandover(job, reason, at);
  }

  async function settleHandovers() {
    for (const rotation of index.rotations().filter(item => item.failedAt == null)) {
      const job = sessions.jobs.get(rotation.successor);
      if (!job?.handoverAck) continue;
      if (job.rotationV2) {
        const row = sessions.rowFor(rotation.successor);
        if (row && !job.rotationV2Finalized) await settleV2Handover(job, row, mail.messages.find(item => item.id === job.firstId), rotation);
        continue;
      }
      const row = sessions.rowFor(rotation.successor);
      if (!row) continue;
      if (job.handoverBound) {
        if (row.endedAt === null) await retirePredecessor(job).catch(error => report(`handover retirement: ${error.message}`));
        continue;
      }
      const message = mail.messages.find(item => item.id === job.firstId);
      const { done, problem } = firstWorkReport(job, row, message);
      if (row.endedAt === null && !job.stopping && done) {
        const old = sessions.rowFor(job.handoverFrom);
        sessions.bindSuccessor(old, row);
        index.reportRotation(row.addr, { at: done.at, turn: done.turnId, misses: 0 });
        mail.handoverMessages(old.addr, sessions.targetBinding(row), true);
        await retirePredecessor(job).catch(error => report(`handover retirement: ${error.message}`));
        continue;
      }
      const reason = job.error ?? (row.endedAt !== null ? 'successor-exited' : deliveryFailed(message) ? message.issue : problem);
      if (reason) await failHandover(job, reason);
    }
  }

  function workerSeats(limit) {
    const assigned = new Set();
    const scopes = Map.groupBy(workers().filter(row => row.endedAt === null),
      row => JSON.stringify([row.project, parentFor(row.parent)]));
    for (const scope of scopes.values()) {
      const active = scope.filter(row => {
        const job = sessions.jobs.get(row.addr);
        return workPending(mail.messages.find(message => message.id === job.firstId)) ||
          messagesForWorker(row, job).some(message => message.phase !== 'queued');
      });
      for (const row of active) assigned.add(row.addr);
      const waiting = new Set(scope.filter(row => !assigned.has(row.addr)).map(row => row.addr));
      const next = new Set(mail.messages.filter(message => message.phase === 'queued' && waiting.has(message.target.addr))
        .map(message => message.target.addr));
      for (const addr of [...next].slice(0, Math.max(0, limit - active.length))) assigned.add(addr);
    }
    return assigned;
  }
  const stepRelay = relay(project, [], window, undefined, report, undefined, {
    withEvidence: true, index, sealWindow, partialWindow, blockedWindow,
    parentFor,
    onBatch: batch => {
      const fields = { text: batch.message, batch: batch.id };
      notifications.add(...[
        batch.timeout && { id: batch.id, type: 'wave-timeout', ...batch.timeout, ...fields },
        batch.blocked && { id: `${batch.id}:blocked`, type: 'blocked-escalation', at: now(), ...batch.blocked, ...fields },
      ].filter(Boolean));
    },
    async managedWorkers() {
      const rows = workers();
      const pending = new Set(scheduleQueue.list().map(entry => entry.id));
      const members = new Map();
      for (const row of rows) {
        const job = sessions.jobs.get(row.addr);
        const key = job.scheduleMember ?? row.addr;
        if (!members.has(key) || members.get(key).startedAt <= row.startedAt) members.set(key, row);
      }
      for (const job of sessions.jobs.values()) {
        if (!members.has(job.row.addr) && pending.has(job.schedulePlaceholder)) {
          members.set(job.row.addr, { ...job.row, endedAt: null });
        }
      }
      const byId = new Map(mail.messages.map(message => [message.id, message]));
      return Promise.all([...members].map(async ([memberAddr, row]) => {
        const job = sessions.jobs.get(row.addr);
        const message = byId.get(job.firstId);
        const completion = message?.completion;
        const mismatch = job.firstReportCheck?.status === 'mismatch' && job.firstReportCheck.mismatches;
        const queued = [job.schedulePlaceholder, job.scheduleStopPending, job.scheduleQueueId].some(id => pending.has(id));
        const settled = !queued && (completion?.body || completion?.noReply || row.endedAt !== null || deliveryFailed(message));
        const continued = Boolean(job.scheduleMember);
        const unconfirmed = Boolean(completion?.unconfirmed ||
          job.retention?.resultUnconfirmedAt != null && (job.retention.resultUnconfirmedFor ?? job.firstId) === job.firstId);
        const reply = settled ? {
          key: job.firstId, at: completion?.at ?? row.endedAt ?? now(),
          body: mismatch ? `BLOCKED ${row.task}\nWorker first-report mismatch: ${mismatch.join(', ')}` :
            unconfirmed ? `UNCONFIRMED ${row.task} 未确认正文\n${completion?.body ?? completion?.unconfirmedBody ?? ''}` :
            completion?.body ?? `FAILED ${row.task}\n${job.error ?? message?.issue ?? '无原生最终回复'}`,
          source: completion?.source ?? 'loom inbox', failed: !mismatch && !unconfirmed && !completion?.body,
          unconfirmed, sessionId: row.sessionId,
          evidenceInput: !mismatch && { cwd: row.cwd, sessionId: row.sessionId, expectRed: job.expectRed, nativeTurnIndex: completion?.nativeTurnIndex ?? 1,
            nativeTurnId: completion?.nativeTurnId ?? (row.backend === 'tui' ? completion?.turnId : undefined),
            transcriptPath: () => row.transcriptPath },
        } : undefined;
        const last = sessions.events(row.addr).at(-1);
        const activityAt = sessions.lastActivity(row, last);
        const sealed = job.deliver !== 'stream' && (stepRelay.isSealed(row.parent, row.project, job.barrier ?? row.wave, job.deliver) ||
          await sessions.sealed(row.parent, job.gate));
        return { id: row.task, addr: row.addr, provider: row.cli, wave: row.wave, managed: {
          parent: row.parent ?? liveRole(row.project, 'leader')?.addr, project: row.project,
          startedAt: job.scheduleStartedAt ?? row.startedAt, activityAt, reply,
          memberAddr, schedulePending: queued || continued && !settled,
          superseded: !continued && !queued && superseded(row, rows), sealed,
          deliver: job.deliver, barrier: job.barrier,
        } };
      }));
    },
    async deliver(addr, batch) {
      const parent = sessions.routeParent(addr);
      if (!parent) throw new Error(`No wave recipient ${addr}`);
      // Old outboxes may still contain a copy to the Auditor.
      if (parent.role === 'auditor' && !batch.waveKey?.split('/', 1)[0].endsWith(':' + addr)) return;
      const row = parent.role === 'leader' ? parent : liveRole(parent.project, 'leader');
      if (!row) return;
      const late = batch.lateWorker && sessions.rowFor(batch.lateWorker);
      if (late && superseded(late, workers())) return;
      const auditor = liveRole(row.project, 'auditor');
      for (const recipient of [row, ...(auditor && auditor.addr !== row.addr ? [auditor] : [])]) {
        saved(sessions.targetBinding(recipient), batch.message, {
          id: batchDeliveryId(batch.id, recipient === row ? addr : recipient.addr),
          waveBatch: batch.id, waveKey: batch.waveKey, waveKind: batch.waveKind,
          ...(batch.failed && { workerResultsFailed: true }),
          ...(batch.resultWorkers?.length && { resultWorkers: batch.resultWorkers }),
          ...(batch.streamAt != null && { streamAt: batch.streamAt }),
          ...(late && { lateWorker: late.addr }),
        });
      }
    },
  });

  function checkBarrier(parent, name, barrier, gate) {
    const queued = new Set(scheduleQueue.list().map(entry => entry.id));
    const prior = [...sessions.jobs.values()].filter(job => job.row.role === 'worker' && job.row.parent === parent &&
      job.row.project === name && job.barrier === barrier && (!job.schedulePlaceholder || queued.has(job.schedulePlaceholder)));
    if (stepRelay.isSealed(parent, name, barrier, 'barrier') || prior.some(job => now() >= job.row.startedAt + sealWindow ||
        (Boolean(gate) !== Boolean(job.gate) || (gate && !sessions.transport.sameTurn(job.gate, gate))))) {
      throw new CommandError('wave-sealed', 'Use a new barrier set for later dispatch');
    }
  }

  function deliveryAttention() {
    const pending = new Map();
    for (const message of mail.messages) {
      if (message.idleAlarm || message.received || deliveryFailed(message) || heldDelivery(message)) continue;
      if (!['queued', 'stopped'].includes(message.phase) &&
          !(message.phase === 'sending' && message.pendingReason === 'agent-state-unreported')) continue;
      const addr = message.target.addr;
      const group = pending.get(addr) ?? { count: 0, unreportedAt: Infinity };
      group.count++;
      if (message.pendingReason === 'agent-state-unreported' && message.stalledAt != null) {
        group.unreportedAt = Math.min(group.unreportedAt, message.stalledAt);
      }
      pending.set(addr, group);
    }
    return pending;
  }

  function agentView(row, pending) {
    const agent = agentStatus(row, sessions.agentState.lookup, {
      offline: !sessions.observationOnline(row), job: sessions.jobs.get(row.addr),
    });
    const unreportedAt = pending?.get(row.addr)?.unreportedAt;
    return Number.isFinite(unreportedAt) && !['needs-you', 'released', 'exited'].includes(agent.state) ?
      { ...agent, state: 'needs-you', reason: 'unreported', stateSince: unreportedAt } : agent;
  }

  function workingQueues() {
    const result = [];
    const at = now();
    const grouped = Map.groupBy(delivery.query({ status: 'queued' }).filter(row => !row.id.startsWith('agent-reminders:')),
      row => row.target);
    for (const [address, records] of grouped) {
      const addr = address.replace(/^oar:/, '');
      const count = records.length;
      const row = sessions.rowFor(addr);
      if (!row || row.endedAt != null) continue;
      const observed = agentView(row);
      if (observed?.offline || observed?.state !== 'working' || observed.stateSince == null ||
          at - observed.stateSince < (deliveryOptions?.longQueueMs || policy.delivery?.workingQueueMs || defaultWorkingQueueMs)) continue;
      const target = row.pane ?? row.role;
      result.push({ id: `${addr}:working-queue:${observed.stateSince}`, project: row.project, addr, role: row.role,
        target, since: observed.stateSince, count, text: `${count} 条投递排队：${target} working 已 ${Math.floor((at - observed.stateSince) / 60_000)}m` });
    }
    return result;
  }

  async function inspectSession(row) {
    const snapshot = await Promise.resolve().then(() => sessions.transport.inspect(sessions.targetBinding(row))).catch(() => undefined);
    const userPrompt = sessions.rememberUserPrompt(row.addr, snapshot, now());
    return { snapshot, userPrompt };
  }

  async function observeSessions(stallMs) {
    await Promise.all(sessions.rows().filter(row => sessions.jobs.has(row.addr)).map(async row => {
      const job = sessions.jobs.get(row.addr);
      if (row.endedAt !== null || isReleased(job)) {
        progress.delete(row.addr);
        accounts.clearHealth(row.addr);
        observations.delete(row.addr);
        liveness.remove(row.addr);
        if (row.endedAt !== null && job.exit && !sessions.successorOf(row.addr)) {
          const hint = ['super', 'leader', 'auditor'].includes(row.role) ? ` Relaunch with loom spawn ${row.role} --cwd ${JSON.stringify(row.cwd)} --handover-from ${row.addr} and a startup prompt.` : '';
          notifications.add({ id: `${row.addr}:exit`, type: row.role === 'leader' ? 'leader-exited' : 'session-exited',
            project: row.project, addr: row.addr, role: row.role, at: job.exit.since, reason: 'exited',
            text: `Loom ${row.role} ${row.addr} · ${job.exit.reason}.${hint}`,
            ...(row.role === 'super' && { externalOnly: true }) });
        }
        return;
      }
      const { snapshot, userPrompt } = await inspectSession(row);
      if (!job.stopping && (snapshot?.exit || snapshot?.livenessScreen?.kind === 'unknown' &&
          (row.transcriptPath || snapshot.events.length) &&
          await returnedToShell(snapshot.terminal, snapshot.livenessScreen.text).catch(() => false))) {
        await sessions.finishObserved(row, snapshot.exit ?? snapshot.terminal, now());
        return;
      }
      const recorded = recordedLiveness.get(row.addr);
      const durable = recorded?.at > (job.liveness?.observedAt ?? -Infinity) ? recorded.liveness : job.liveness;
      const result = await liveness.observe(row, snapshot, durable).catch(error => {
        report(`${row.addr} liveness: ${error.message}`);
      });
      const incident = result?.health;
      if (result?.authWarning) {
        const { account, text } = result.authWarning;
        notifications.add({ id: `agy-auth-warning:${account}`, type: 'session-liveness', project: row.project,
          addr: row.addr, role: row.role, at: now(), reason: 'auth-warning', summary: text, text, batch: 'auth-warning' });
      }
      if ((senior(row) || row.role === 'super') && ['quota-wait', 'auth-expired', 'silent-hang'].includes(incident?.status)) {
        const { status, since } = incident;
        const id = `${row.addr}:liveness:${status}:${since}`;
        if (recorded?.incidentId !== id) {
          const event = { type: 'stuck', addr: row.addr, incidentId: id, at: now(), since, reason: status, liveness: result };
          appendFileSync(watchJournal, JSON.stringify(event) + '\n', { mode: 0o600, flush: true });
          recordedLiveness.set(row.addr, event);
        }
      }
      if (result) {
        accounts.observeHealth(row, snapshot, incident, boundAccount(row, job)?.accountRef);
        progress.set(row.addr, result);
        sessions.rememberLiveness(row.addr, { ...result, observedAt: now() });
      }
      const roleStatus = {};
      const event = snapshot?.events?.at(-1) ?? sessions.events(row.addr).at(-1);
      roleStatus.activityAt = Math.max(row.startedAt, result?.lastProgressAt ?? 0, snapshot?.runtimeStatus?.lastEventAt ?? 0,
        typeof event?.at === 'number' ? event.at : event?.receivedAt ?? 0);
      if (row.role === 'worker' && row.backend === 'headless') {
        roleStatus.workerContext = contextFor(row, snapshot);
        roleStatus.stalledSince = workerStalledSince(snapshot, result?.lastProgressAt, now());
      }
      if (senior(row)) {
        const events = sessions.events(row.addr);
        const root = events.filter(event => !event.agent_id && !event.isSidechain &&
          (!row.sessionId || (event.session_id ?? event.sessionId ?? event.conversationId) === row.sessionId));
        roleStatus.context = reportedContext(snapshot ?? {}, root, []);
      }
      if (senior(row) || row.role === 'super') {
        const { compactions } = workerContext(snapshot?.events ?? sessions.events(row.addr), snapshot);
        roleStatus.compactions = compactions;
        roleStatus.rotationDue = !v2.enabled() && compactions >= policy.roles?.[row.role]?.rotateAtCompactions;
      }
      observations.set(row.addr, { state: userPrompt?.kind ?? result?.health?.status ?? reportedState(snapshot, health.get(row.addr)),
        awaitingUser: Boolean(userPrompt), awaitingUserAt: userPrompt?.since, idle: idleForRelease(snapshot), ...roleStatus });
      if (!userPrompt || now() - userPrompt.since < stallMs ||
          !(senior(row) || row.role === 'super' || ['awaiting-user', 'overlay'].includes(userPrompt.kind))) return;
      const { kind, since, summary } = userPrompt;
      notifications.add({ id: `${row.addr}:user-prompt:${kind}:${since}`, type: 'target-awaiting-user',
        project: row.project, addr: row.addr, at: now(), reason: kind, role: row.role, summary,
        text: `Loom ${row.role} ${row.addr} ${kind} · ${summary}`,
        ...(row.role === 'leader' ? { auditor: true, batch: 'user-prompt:auditor',
          ...([approval, choice, 'awaiting-user', 'overlay'].includes(kind) && { desktopAlso: true }) } :
          { externalOnly: true, batch: 'user-prompt:external' }),
      });
    }));
  }

  function publishNotifications() {
    const pending = deliveryAttention();
    for (const row of sessions.rows().filter(row => row.endedAt === null)) {
      const job = sessions.jobs.get(row.addr);
      const mark = (event, reason) => notifications.add({ id: `${row.addr}:${reason}:${event.at}`,
        type: 'stuck', project: row.project, addr: row.addr, at: event.at, reason,
        ...(row.role === 'worker' && { logOnly: true }) });
      const agent = agentView(row, pending);
      if (agent?.state === 'needs-you') {
        notifications.add({ id: `${row.addr}:agent-needs-you:${agent.reason}:${agent.stateSince}`, type: 'target-awaiting-user',
          project: row.project, addr: row.addr, role: row.role, at: now(), reason: 'needs-you',
          summary: agent.reason, text: `Loom ${row.role} ${row.pane ?? row.addr} needs-you · ${agent.reason}`, externalOnly: true });
      }
      if (job?.pipeRecovery?.exhausted) mark(job.pipeRecovery, 'codex-resume-exhausted');
    }
    for (const event of jsonRows(readText(watchJournal)).filter(event => event.type === 'stuck')) {
      const row = sessions.rowFor(event.addr);
      if (!row) continue;
      // Replay the journal even when the agent has recovered since it recorded the incident.
      if (event.liveness?.health) {
        const { status, retryAt, reason } = event.liveness.health;
        const retry = retryAt == null ? '' : ` · retry ${new Date(retryAt).toISOString()}`;
        notifications.add({ id: event.incidentId, type: 'session-liveness',
          project: row.project, addr: row.addr, role: row.role, at: event.at, reason: status,
          summary: reason, text: `${row.role} ${row.addr} · ${status} · ${reason}${retry}`, externalOnly: true });
        continue;
      }
      if (event.liveness || ['picker', 'trust', 'rate-limit', 'auth'].includes(event.reason)) continue;
      const job = sessions.jobs.get(row.addr);
      notifications.add({ id: event.incidentId, type: 'stuck', project: row.project, addr: row.addr,
        at: event.at, reason: event.reason, ...(row.role === 'worker' && { logOnly: true }) });
      if (row.role === 'worker') continue;
      const pending = deliveries(row.addr).find(message => message.from && message.id !== job?.firstId &&
        message.attemptAt <= event.at && message.received && !message.completion && !continuationGroup(message));
      const parent = pending && sessions.routeParent(pending.from.addr);
      if (parent && row.addr !== parent.addr && parent.endedAt === null) {
        const text = `Loom STUCK ${row.addr} ${event.reason}\n续作 ${pending.id}`;
        saved(sessions.targetBinding(parent), text, { id: batchDeliveryId(event.incidentId, parent.addr), stuckOf: pending.id });
      }
    }
    for (const row of sessions.rows().filter(row => row.role === 'leader' && row.endedAt !== null)) {
      const job = sessions.jobs.get(row.addr);
      if (job && !job.handoverFailure && !sessions.successorOf(row.addr)) notifications.add({ id: `${row.addr}:exit`, type: 'leader-exited',
        project: row.project, addr: row.addr, at: row.endedAt });
    }
    for (const message of mail.messages) {
      if (message.idleAlarm) continue;
      if (message.from?.external && message.from.addr === 'super') {
        const row = sessions.rowFor(message.target.addr);
        const identity = { project: row?.project ?? project, addr: message.target.addr, deliveryId: message.id,
          externalOnly: true, batch: `super-delivery:${message.id}` };
        if (message.received || deliveryFailed(message)) {
          const reason = deliveryFailed(message) ? message.issue ?? message.phase : 'received';
          notifications.add({ ...identity, id: `external-super:${message.id}:receipt:${reason}`, type: 'super-delivery-receipt',
            at: message.corruption?.at ?? message.refusedAt ?? message.received?.at ?? now(), reason,
            text: `Loom 投递 ${message.id} · ${message.target.addr} · ${reason}` });
        }
        const done = message.completion;
        if (message.expectReply && !done?.unconfirmed && done?.body) {
          notifications.add({ ...identity, id: `external-super:${message.id}:reply`, type: 'super-delivery-reply', at: done.at,
            text: replyForDelivery(project, done.body) });
        }
      }
      if (message.phase === 'refused' && message.issue === 'holder-partial-write' && message.partialWrite) {
        const row = sessions.rowFor(message.target.addr);
        const { written, total, reason } = message.partialWrite;
        notifications.add({ id: `${message.id}:partial-write`, type: 'needs-decision', reason: message.issue,
          project: row?.project ?? project, addr: message.target.addr, deliveryId: message.id, at: message.refusedAt,
          text: `Loom 投递 ${message.id} 未送达：holder 只写入 ${written}/${total} 字节（${reason}）。草稿仍受保护。` });
        continue;
      }
      if (message.phase === 'corrupted') {
        const row = sessions.rowFor(message.target.addr);
        if (!row) continue;
        const id = `${message.id}:corrupted`;
        const text = `Loom 投递 CORRUPTED ${message.id}\n${row.addr} 的原生输入与原消息不符，未确认送达。`;
        const sender = message.from && sessions.routeParent(message.from.addr);
        if (sender && sender.addr !== row.addr && sender.endedAt === null) {
          saved(sessions.targetBinding(sender), text, { id: batchDeliveryId(id, sender.addr), corruptedOf: message.id });
        }
        notifications.add({ id, type: 'needs-decision', reason: 'payload-mismatch', project: row.project, addr: row.addr,
          at: message.corruption?.at ?? now(), deliveryId: message.id, text,
          ...(row.role === 'super' && { externalOnly: true, batch: message.id }) });
        continue;
      }
    }
  }

  async function checkStartupBlockers() {
    const pending = mail.messages.filter(message => message.startup && message.target.backend === 'tui' &&
      ['queued', 'sending'].includes(message.phase) && sessions.rowFor(message.target.addr)?.endedAt === null);
    const active = new Set(pending.map(message => message.id));
    for (const id of startupBlockers.keys()) if (!active.has(id)) startupBlockers.delete(id);
    await Promise.all(pending.map(async message => {
      const snapshot = await sessions.transport.inspect(message.target).catch(() => undefined);
      const agent = snapshot?.agent;
      const blocker = Object.hasOwn(snapshot ?? {}, 'agent') ?
        agent?.state === 'blocked' && !agent.closed ? agent.kind ?? 'unknown' : undefined :
        isStartupBlocker(snapshot?.state) && snapshot.state !== 'draft-held' && !snapshot.userPrompt &&
          snapshot.writeEvidence?.heldDeliveryId !== message.id ? snapshot.state : undefined;
      if (!blocker) { startupBlockers.delete(message.id); return; }
      const at = now();
      const previous = startupBlockers.get(message.id);
      const since = agent?.since ?? (previous?.blocker === blocker ? previous.since : at);
      startupBlockers.set(message.id, { blocker, since });
      if (at - since <= 60_000) return;
      const row = sessions.rowFor(message.target.addr);
      notifications.add({ id: `${message.id}:startup:${blocker}`, type: 'needs-decision', project: row.project,
        addr: row.addr, deliveryId: message.id, reason: blocker, at,
        ...(row.role === 'super' && { externalOnly: true, batch: message.id }),
        text: `Loom 启动受阻超过 60 秒，${row.role} ${row.addr} 当前状态为 ${blocker}。请检查会话并决定如何继续。` });
    }));
  }

  const reportedState = (snapshot, incident) => snapshot?.userPrompt || isStartupBlocker(snapshot?.state) ||
    snapshot?.hookGap && snapshot.state === 'idle' && incident?.reason === 'idle-without-stop' ? snapshot.state :
    incident?.state === 'needs-you' ? 'stuck' : snapshot?.state ?? 'unknown';

  function continuations() {
    for (const message of mail.messages) {
      if (message.continuationEvents) notifications.add(...message.continuationEvents);
    }
    const groups = Map.groupBy(mail.messages.filter(message => message.from?.addr && continuationGroup(message)), continuationGroup);
    if (!groups.size) return;
    const rows = new Map(sessions.rows().map(row => [row.addr, row]));
    const at = now();
    const settledAt = message => message.completion?.body || message.completion?.noReply ? message.completion.at :
      rows.get(message.target.addr)?.endedAt ?? (deliveryFailed(message) ? message.corruption?.at ?? message.refusedAt ?? at : Infinity);
    for (const [id, group] of groups) {
      const first = group[0];
      const parent = sessions.routeParent(first.from.addr);
      const target = parent ? sessions.targetBinding(parent) : first.from;
      const noticeId = batchDeliveryId(id, first.from.addr);
      const final = mail.messages.find(message => message.id === noticeId);
      const earlyId = batchDeliveryId(`blocked:${id}`, first.from.addr);
      const early = mail.messages.find(message => message.id === earlyId);
      const completed = new Set([...(early?.continuationMembers ?? []), ...(final?.continuationMembers ?? []),
        ...mail.messages.filter(message => message.continuationBatch === id && message.continuationKind === 'late')
          .flatMap(message => message.continuationMembers)]);
      const resultText = message => {
        const row = rows.get(message.target.addr);
        const result = message.completion;
        const detail = result?.body ?? (result?.unconfirmed ? `UNCONFIRMED 未确认正文\n${result.unconfirmedBody ?? ''}` :
          `FAILED ${message.issue ?? '无原生最终回复'}`);
        return `${row?.task ?? ''} ${message.target.addr}\n${terminalText(detail)}`;
      };
      function announce(delivery, kind, selected, pending = [], missing = 0, deadline = at) {
        const results = selected.map(resultText);
        for (const message of pending) {
          const row = rows.get(message.target.addr);
          const activity = row && sessions.lastActivity(row, sessions.events(row.addr).at(-1));
          results.push(`${row?.task ?? ''} ${message.target.addr}\nSTUCK（最近活动 ${activity ? new Date(activity).toISOString() : '未知'}）`);
        }
        if (missing) results.push(`未提交 ${missing} 项`);
        const label = { blocked: '（阻塞）', late: '（补投）', timeout: '（超时）', merged: '' }[kind];
        const text = [`续作批次 ${id}${label}`, ...results].join('\n\n');
        const alert = { batch: delivery, project: parent?.project ?? rows.get(first.target.addr)?.project,
          addr: target.addr, text };
        const events = [
          kind === 'timeout' && { ...alert, id: delivery, type: 'continuation-timeout', at: deadline },
          selected.some(message => isBlockedReply(message.completion?.body)) &&
            { ...alert, id: `${delivery}:blocked`, type: 'blocked-escalation', at },
        ].filter(Boolean);
        // Retry publication from the durable delivery if interrupted between the two writes.
        const record = saved(target, text, { id: delivery, continuationBatch: id, continuationKind: kind,
          continuationMembers: selected.map(message => message.id), continuationEvents: events,
          ...(selected.some(message => !message.completion?.unconfirmed &&
            (!message.completion?.body || replyConclusion(message.completion.body).tag === 'FAILED')) && { workerResultsFailed: true }),
          ...(first.streamContinuation && { streamAt: selected.length ? Math.min(...selected.map(settledAt)) : deadline }) });
        notifications.add(...(record.continuationEvents ?? []));
      }
      if (final) {
        for (const message of group.filter(message => !completed.has(message.id) && settledAt(message) <= at)) {
          const row = rows.get(message.target.addr);
          if (row && superseded(row, workers())) continue;
          announce(batchDeliveryId(`late:${id}`, message.id), 'late', [message]);
        }
        continue;
      }
      const expected = first.batchSize ?? group.length;
      const earliest = Math.min(...group.map(settledAt));
      const partialDeadline = expected > 1 && partialWindow !== undefined ?
        Math.max(first.createdAt, earliest) + partialWindow : Infinity;
      const deadline = Math.min(first.createdAt + window, partialDeadline);
      const present = group.filter(message => settledAt(message) <= deadline && settledAt(message) <= at);
      const blocked = present.filter(message => isBlockedReply(message.completion?.body));
      const coalesceAt = blocked.length ? Math.min(...blocked.map(message => message.completion.at)) +
        (first.coalesceWindow ?? blockedWindow) : Infinity;
      const ready = present.length === expected &&
        (!first.implicitBatch || !blocked.length || early || at >= coalesceAt);
      if (ready || at >= deadline) {
        announce(noticeId, present.length === expected ? 'merged' : 'timeout',
          present.filter(message => !completed.has(message.id)), group.filter(message => !present.includes(message)),
          expected - group.length, deadline);
      } else if (!early && at >= coalesceAt) {
        announce(earlyId, 'blocked', present.filter(message => settledAt(message) <= coalesceAt));
      }
    }
  }

  function leaderSignals(name) {
    const sent = new Set(mail.messages.filter(message => message.workerNoticeId && !deliveryFailed(message))
      .map(message => message.workerNoticeId));
    return [...org.notices().filter(notice => notice.project === name), ...notifications.list(name, false, true)
      .filter(event => event.type === 'worker-handoff' ||
        (event.type === 'worker-result-unconfirmed' || event.type === 'worker-release-timeout') && !sent.has(event.id) ||
        event.type === 'stuck' && sessions.rowFor(event.addr)?.role === 'worker')];
  }

  function auditorDigest(row) {
    if (row?.role !== 'auditor') return [];
    const targets = new Map();
    const relevant = mail.messages.filter(item => {
      if (!item.auditorDigestIds && item.issue !== auditorWakeFiltered) return false;
      const addr = item.target.addr;
      if (!targets.has(addr)) targets.set(addr, parentFor(addr));
      return targets.get(addr) === row.addr;
    });
    const seen = new Set(relevant.filter(message => message.payloadFrozen && !deliveryFailed(message))
      .flatMap(message => message.auditorDigestIds ?? []));
    return relevant.filter(message => message.issue === auditorWakeFiltered && message.from && !seen.has(message.id));
  }

  function noticeLines(batch) {
    return batch.map(({ type, task, addr, command, ...fields }) => {
      const details = fields.text ?? (type === 'fact-miss' ? fields.misses.map(({ kind, value }) => `${kind} ${value}`).join(', ') +
        (fields.count > fields.misses.length ? ` (+${fields.count - fields.misses.length} more)` : '') : type === 'slow-command' ?
        `${command} ${fields.durationMs} ms (median ${fields.medianMs} ms)` :
        Object.entries(fields).filter(([key]) => !['id', 'at', 'project', 'audience'].includes(key))
          .map(([key, value]) => `${key}=${value}`).join(' '));
      return terminalText(`${type} ${task ?? addr} · ${details}`);
    }).join('\n');
  }

  function messageIssue(message) {
    const row = sessions.rowFor(message.target.addr);
    if (row?.role === 'reviewer' || message.reviewerResult) return 'role-retired';
    if (message.from?.addr && sessions.retiring(message.from.addr)) return 'role-retired';
    const targetJob = sessions.jobs.get(row?.addr);
    if (targetJob?.firstReportCheck?.status === 'mismatch') return 'worker-first-report-mismatch';
    if (targetJob?.handoverFailure) return 'handover-failed';
    if (row?.role === 'leader') {
      const stuck = message.stuckOf && mail.messages.find(item => item.id === message.stuckOf);
      if (message.orgEvents && !message.orgAppendix || stuck && sessions.rowFor(stuck.target.addr)?.role === 'worker' ||
          notifications.list(row.project, false, true).some(event =>
            event.type === 'auditor-budget-exceeded' && batchDeliveryId(event.id, 'leader') === message.id)) {
        return 'leader-signal-deferred';
      }
    }
    if (row?.role !== 'auditor') return;
    const job = sessions.jobs.get(message.target.addr);
    if ((message.deliveryEscalations || message.auditorNotice) && message.projectEvents) return;
    const request = message.replyKey && mail.messages.find(item => item.id === message.replyTo);
    if (request?.expectReply && request.completion?.relay?.deliveryId === message.id &&
        request.target.addr === message.from?.addr && parentFor(request.from?.addr) === row.addr) return;
    if (!auditorWakeSource(message, { startupId: job?.firstId,
      handoverId: job?.handoverReportId,
      handoverFollowupId: job?.handoverBound && job.handoverItems?.length && batchDeliveryId(job.firstId, 'handover-do-now'),
      senderRole: sessions.rowFor(message.from?.addr)?.role })) return auditorWakeFiltered;
  }

  const retainMs = row => workerWarmMs(policy, row.cli);
  const currentCard = (row, job) => workerCardId(deliveries(row.addr), job.firstId);
  const workerFindings = (row, job) => org.workerFindings(currentCard(row, job));
  const incidentFinding = (row, job) => workerFindings(row, job).findLast(finding =>
    finding.kind === 'overreach' || finding.kind === 'fabrication');
  function contextFor(row, view) {
    const cached = sessions.jobs.get(row.addr)?.retention?.lastContext;
    if (cached) return cached;
    if (view) return workerContext(row.backend === 'tui' ? sessions.events(row.addr) : view.events ?? sessions.events(row.addr), view);
    return observations.get(row.addr)?.workerContext ?? workerContext(sessions.events(row.addr));
  }
  function retainedContext(row, view, context) {
    if (row.backend !== 'tui' || context.contextPercent != null || !row.transcriptPath) return context;
    try {
      const events = rootEvents(row, sessions.events(row.addr));
      const raw = transcriptRows(readTranscript(transcriptFor(row), { tailBytes: 128 * 1024 })).map(item => item.row);
      const native = sessionContext(row, { raw }, { events, snapshot: view });
      return { ...context, contextPercent: native.percent, compactions: native.compactions ?? context.compactions };
    } catch { return context; }
  }
  async function requireNextCardReuse(row) {
    const job = sessions.jobs.get(row.addr);
    if (row.role !== 'worker' || row.backend !== 'headless' || !job) {
      throw new CommandError('invalid-arguments', 'Cross-card reuse requires a managed headless Worker');
    }
    const view = !isReleased(job) && await sessions.transport.inspect(sessions.targetBinding(row));
    await mail.observe(releaseConditions(mail.messages).relatedTargets(row.addr), now(),
      policy.delivery?.stallMs ?? uncertainWindow ?? defaultStallMs);
    const conditions = releaseConditions(mail.messages);
    if (job.retention?.keepWarm || view && !idleForRelease(view) || conditions.pending(row.addr) || !conditions.workerResult(row, job)) {
      throw new CommandError('not-ready', 'Wait for the current card and its deliveries to settle before reusing this Worker');
    }
    await org.collect([row]);
    const context = contextFor(row, view);
    const reason = retirementReason(context, workerReuseLimits(policy), workerFindings(row, job));
    if (reason || context.contextPercent == null) {
      throw new CommandError('worker-not-reusable', `Next-card reuse refused: ${reason ?? 'context-unmeasured'}`);
    }
  }
  function lifecycleWorkerFacts() {
    const conditions = releaseConditions(mail.messages);
    return (row, job) => {
      const cardId = cardRow(job, currentCard(row, job)).task ?? row.addr;
      const result = conditions.workerResultState(row, job, {
        allowBlocked: true, allowUnconfirmed: true, at: now(), receiptMs: workerResultReceiptMs,
      });
      const pending = result.confirmed || result.unconfirmed ? result.pendingWithoutResult : result.pending;
      const lastActivityAt = job.retention?.idleSince ?? sessions.lastActivity(row, sessions.events(row.addr).at(-1));
      const context = contextFor(row);
      return { cardId, cardActive: !job.closed && (!result.settled || pending),
        cardUnfinished: !job.closed && (!result.confirmed || result.blocked || pending),
        lastActivityAt, ...(Number.isFinite(context.contextPercent) && {
          context: { observedAt: lastActivityAt, usedPercent: context.contextPercent, compactions: context.compactions },
        }), resumable: !job.hostGrant && !job.workerHandoff?.ready && job.firstReportCheck?.status !== 'mismatch' };
    };
  }
  const lifecycle = lifecycleService(project, {
    sessions, delivery, now, report, idleMs: retainMs, fixtureProfile: sessionOptions?.open,
    workerFacts: lifecycleWorkerFacts, roleRoster,
    roleRotation: { open: openRoleSuccessor, observe: observeRoleRotation, close: closeRoleRotation,
      ports: { readWindow: record => roleRotationWindow(rotationRow(record.session)), summarize: rotationSummary,
        deliver: deliverRoleHandover, waitForReceipt: roleHandoverReceipt },
    },
    retentionClose: sessions.release,
    resumeReleased: row => sessions.resume(row, mail, now(), retainMs(row)),
    resumeInterrupted: row => {
      quota.assert(row);
      return sessions.resumeSession(row.addr, { recoveryFacts: v2.repositoryFacts }, mail);
    },
  });
  const retirePredecessor = job => sessions.retirePredecessor(job, lifecycle.retireRotation);
  const resumeWorker = row => lifecycle.resume(row);
  const retentionFor = (row, at = now()) => retentionStatus(sessions.jobs.get(row.addr), at, retainMs(row));
  function workerStatus(row, snapshot) {
    const retention = retentionFor(row);
    if (!retention) return;
    const idle = snapshot ? idleForRelease(snapshot) : observations.get(row.addr)?.idle;
    const context = contextFor(row, snapshot);
    const job = sessions.jobs.get(row.addr);
    const stalledSince = snapshot ? workerStalledSince(snapshot, progress.get(row.addr)?.lastProgressAt, now()) :
      observations.get(row.addr)?.stalledSince;
    const pressure = row.role === 'worker' && row.endedAt === null && (incidentFinding(row, job)?.kind ||
      (stalledSince != null && 'no-progress') || handoffReason(context, workerHandoffLimits(policy)));
    const draft = job.workerHandoff;
    const handoff = draft?.ready ? draft : pressure && (draft?.reason === pressure &&
      (draft.cardId == null || draft.cardId === currentCard(row, job)) ? draft : { reason: pressure, ready: false });
    const details = workerDetails(deliveries(row.addr));
    return { state: retainedState(retention, idle, row.endedAt != null), retention,
      ...(job?.firstReportCheck?.status === 'mismatch' ? { lastResultTag: 'BLOCKED' } :
        { lastResultTag: job?.retention?.resultUnconfirmedAt != null ? 'UNCONFIRMED' : details.lastResultTag }), ...context,
      ...(row.role === 'worker' && reuseStatus(job, row.endedAt != null, context, workerReuseLimits(policy), workerFindings(row, job))),
      ...(job?.firstReportCheck && { firstReportCheck: job.firstReportCheck }),
      ...(handoff && { handoff }) };
  }
  const metrics = rows => workerMetrics(rows, addr => sessions.jobs.get(addr), sessions.events, mail.messages);
  async function publishWorkerHandoff(row, job, reason, { acceptance, evidence } = {}) {
    const cardId = currentCard(row, job);
    const card = deliveries(row.addr).find(message => message.id === cardId);
    const handoff = await sessions.workerHandoff(job, reason, now(), { acceptance, card, evidence });
    notifications.add({ id: `worker-handoff:${row.addr}:${cardId}:${reason}:${handoff.ready ? 'ready' : 'draft'}`,
      project: row.project, addr: row.addr, task: row.task, type: 'worker-handoff', reason, at: handoff.at, logOnly: true,
      text: `Worker ${row.task} handoff ${handoff.ready ? 'ready' : 'draft'} · ${reason} · ${handoff.path}` });
    if (reason === 'context-after-compaction' && !handoff.ready) {
      saved(sessions.targetBinding(row), `Loom 交接提示：${handoff.path}。在步骤边界提交交接单。`,
        { id: batchDeliveryId(cardId, 'worker-handoff'), workerHandoffReminder: true });
    }
    return handoff;
  }
  async function seniorWorkerHandoff(args, caller, external) {
    const actor = sessions.liveCaller(caller) ?? (external && { role: 'super', project, endedAt: null });
    if (!actor || actor.endedAt !== null || !(senior(actor) || actor.role === 'super')) {
      throw new CommandError('invalid-arguments', 'A live Leader, Auditor or Super must request a replacement handoff');
    }
    const { target, evidence, reason = 'no-progress' } = args;
    const reported = reason === 'fabrication' || reason === 'overreach';
    if (typeof target !== 'string' || !target.trim() || [args.wip, args.passed, args.pending].some(value => value !== undefined) ||
        (reported ? !validInput(evidence) || Buffer.byteLength(evidence) > 2048 : reason !== 'no-progress' || evidence !== undefined)) {
      throw new CommandError('invalid-arguments', 'Use no-progress or a confirmed fabrication/overreach finding with evidence up to 2048 bytes');
    }
    const row = sessions.resolve(target, caller, { latestTask: true, projectScoped: true });
    const job = sessions.jobs.get(row.addr);
    if (row.role !== 'worker' || row.backend !== 'headless' || row.endedAt !== null || !job || job.stopping) {
      throw new CommandError('invalid-arguments', 'Select a live managed headless Worker in your project');
    }
    if (reported) {
      org.confirmWorkerFinding(currentCard(row, job), { kind: reason, at: now(), reporter: actor.addr, evidence });
    } else {
      const view = !isReleased(job) && await sessions.transport.inspect(sessions.targetBinding(row));
      const current = view && await liveness.observe(row, view, job.liveness);
      if (workerStalledSince(view, current?.lastProgressAt, now()) == null) {
        throw new CommandError('not-ready', 'No active Worker turn has gone 10 minutes without progress');
      }
    }
    if (job.workerHandoff?.ready) return { handoff: job.workerHandoff };
    return { handoff: await publishWorkerHandoff(row, job, reason, { evidence }) };
  }
  function notifyLeader(row, noticeId, text) {
    const parent = row.parent && sessions.routeParent(row.parent);
    const leader = parent?.role === 'leader' && parent.endedAt === null ? parent : liveRole(row.project, 'leader');
    if (!leader || leader.endedAt !== null) return;
    saved(sessions.targetBinding(leader), text, {
      id: batchDeliveryId(noticeId, 'leader'),
      workerNoticeId: noticeId,
    });
  }
  function recordReleaseTimeout(row, job, idle, idleSince, at, detail) {
    const ttl = retainMs(row);
    if (!idle || !Number.isFinite(idleSince) || ttl <= 0 || at - idleSince < 2 * ttl ||
        isReleased(job) || sessions.rowFor(row.addr)?.endedAt !== null ||
        job.retention?.releaseTimeoutAt != null) return;
    sessions.setRetention(job, { releaseTimeoutAt: at });
    const noticeId = `worker-release-timeout:${row.addr}:${idleSince}`;
    const state = retainedState(retentionFor(row, at), true, false);
    const suffix = detail ? `（${detail}）` : '';
    const text = `Worker ${row.task} ${row.addr} 处于 ${state} 超过 TTL 的 2 倍（已空闲 ${Math.round((at - idleSince) / 1000)}s，TTL ${Math.round(ttl / 1000)}s）仍未下线${suffix}，请 Leader 与 Super 介入处理。`;
    notifications.add({ id: noticeId, project: row.project, addr: row.addr, task: row.task,
      type: 'worker-release-timeout', at, reason: 'ttl-2x', batch: noticeId, text });
    notifyLeader(row, noticeId, text);
  }
  async function backfillAdoptedRetention(at = now()) {
    const conditions = releaseConditions(mail.messages);
    for (const row of sessions.rows()) {
      const job = sessions.jobs.get(row.addr);
      if (!job || row.endedAt !== null || job.stopping || job.hostGrant || isReleased(job) ||
          row.role !== 'worker' || row.backend !== 'headless' || job.retention?.idleSince != null) continue;
      const view = await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => undefined);
      if (!idleForRelease(view)) continue;
      const resultState = conditions.workerResultState(row, job, {
        allowBlocked: true, allowUnconfirmed: true, at, receiptMs: workerResultReceiptMs,
      });
      const boundary = view.events?.findLast(event =>
        (!view.streamId || !event.streamId || event.streamId === view.streamId) &&
        ['turn-end', 'compaction_ended', 'turn-start'].includes(event.type));
      if (resultState.pendingWithoutResult && !resultState.settled &&
          boundary?.type !== 'turn-end' && boundary?.type !== 'compaction_ended') continue;
      const revivedStream = Boolean(view.streamId && job.revivals?.some(item => item.streamId === view.streamId));
      const fallbackAt = !revivedStream && Number.isFinite(resultState.resultAt) ? resultState.resultAt : undefined;
      const idleSince = !boundary && Number.isFinite(fallbackAt) ? Math.min(at, fallbackAt) :
        workerIdleSince(view, at, job.retention, fallbackAt);
      const pending = resultState.unconfirmed || resultState.confirmed && !resultState.allReceipts ?
        resultState.pendingWithoutResult : resultState.pending;
      const eligible = Boolean(resultState.confirmed && !pending);
      sessions.setRetention(job, { idleSince, idleStream: view.streamId, ...(eligible && { eligible: true }) });
    }
  }
  async function reapSessions() {
    const conditions = releaseConditions(mail.messages);
    const rows = sessions.rows();
    const approvals = approvedWaves(mail.messages, rows, packet => !versionedGate(packet) ||
      !gateReceiptBlock(project, packet, gateActor));
    const at = now();
    for (const row of rows) {
      const job = sessions.jobs.get(row.addr);
      if (!job || row.endedAt !== null || job.stopping || job.hostGrant ||
          row.role !== 'worker') continue;
      if (job.retention?.keepWarm && deliveries(row.addr).some(message => message.id !== job.firstId &&
          message.received && !deliveryFailed(message))) sessions.setRetention(job, { keepWarm: undefined });
      const approved = row.role === 'worker' && [row.wave, job.barrier].filter(Boolean)
        .some(gate => approvals.get(JSON.stringify([row.project, gate])) >= row.startedAt);
      const context = row.role === 'worker' && contextFor(row);
      const mismatch = job.firstReportCheck?.status === 'mismatch';
      const handoff = job.workerHandoff?.ready;
      const closingReason = mismatch ? 'first-report-mismatch' : row.backend === 'headless' &&
        (handoff ? 'worker-handoff' : approved && 'gate-approved');
      if (isReleased(job) && (!closingReason || job.retention.resuming)) continue;
      const resultState = mismatch ? undefined : conditions.workerResultState(row, job, {
        allowBlocked: true, allowUnconfirmed: true, at, receiptMs: workerResultReceiptMs,
      });
      if (resultState?.confirmed && job.retention?.resultUnconfirmedAt != null) {
        sessions.setRetention(job, { resultUnconfirmedAt: undefined, resultUnconfirmedFor: undefined });
      }
      const reportId = resultState?.final?.id ?? job.firstId;
      if (resultState?.stale && (job.retention?.resultUnconfirmedAt == null ||
          job.retention.resultUnconfirmedFor !== reportId)) {
        sessions.setRetention(job, { resultUnconfirmedAt: at, resultUnconfirmedFor: reportId });
        const noticeId = `worker-result-unconfirmed:${row.addr}:${reportId}`;
        const minutes = Math.max(1, Math.round(workerResultReceiptMs / 60_000));
        const text = `UNCONFIRMED ${row.task} ${row.addr}\nWorker 最终结果超过 ${minutes} 分钟未收到父级原生投递回执，已标为未确认；空闲 TTL 照常计时，到期后自动下线（保留原生会话可 resume）。`;
        notifications.add({ id: noticeId, project: row.project, addr: row.addr, task: row.task,
          type: 'worker-result-unconfirmed', at, reason: 'missing-result-receipt', text });
        notifyLeader(row, noticeId, text);
      }
      const resultDelivered = mismatch ? conditions.workerSummaryDelivered(row.addr) :
        Boolean(resultState?.confirmed || resultState?.unconfirmed);
      const pending = resultState && (resultState.unconfirmed || resultState.confirmed && !resultState.allReceipts) ?
        resultState.pendingWithoutResult : conditions.pending(row.addr);
      const eligible = row.backend === 'tui' && !mismatch ?
        Boolean(resultState?.confirmed && !resultState.blocked && !conditions.pending(row.addr)) :
        Boolean(resultDelivered && !pending);
      if (isReleased(job)) {
        if (eligible) {
          try { await sessions.closeWorker(row, closingReason, at, context?.contextPercent); }
          catch (error) { report(`${row.addr} release: ${error.message}`); }
        }
        continue;
      }
      if (!eligible && observations.has(row.addr) && !observations.get(row.addr).idle &&
          !job.retention?.eligible && job.retention?.idleSince == null && job.retention?.releaseTimeoutAt == null) continue;
      let idle = false;
      let idleSince;
      try {
        const view = await sessions.transport.inspect(sessions.targetBinding(row));
        idle = idleForRelease(view);
        const revivedStream = Boolean(view?.streamId && job.revivals?.some(item => item.streamId === view.streamId));
        const fallbackAt = !revivedStream && Number.isFinite(resultState?.resultAt) ? resultState.resultAt : undefined;
        const settledOrIdle = Boolean(resultState?.settled || mismatch || !conditions.pending(row.addr, { ignoreResult: true }));
        idleSince = idle && (eligible || settledOrIdle) ? workerIdleSince(view, at, job.retention, fallbackAt) : undefined;
        const idleStream = idle && idleSince != null ? view.streamId : undefined;
        if (!eligible) {
          if (context && !handoff && idle && !conditions.pending(row.addr)) {
            const reason = handoffReason(context, workerHandoffLimits(policy));
            const draft = job.workerHandoff;
            if (reason && (draft?.cardId !== currentCard(row, job) || draft.reason !== reason) && !incidentFinding(row, job)) {
              await publishWorkerHandoff(row, job, reason).catch(error => report(`${row.addr}: ${error.message}`));
            }
          }
          sessions.setRetention(job, {
            eligible: false,
            idleSince,
            idleStream,
            ...(!idle && { releaseTimeoutAt: undefined }),
          });
        } else {
          sessions.setRetention(job, {
            idleSince,
            idleStream,
            eligible: idle,
            ...(!idle && { releaseTimeoutAt: undefined }),
          });
          const finalContext = idle && contextFor(row, view);
          if (idle && closingReason) {
            if (row.backend === 'headless') await sessions.release(row, view, at, closingReason, finalContext);
            await sessions.closeWorker(row, closingReason, at, finalContext.contextPercent);
          } else if (idle && !job.retention.keep && !job.retention.keepWarm && row.sessionId) {
            const context = at - idleSince >= retainMs(row) ? retainedContext(row, view, finalContext) : finalContext;
            lifecycle.observeIdle(row, view, at, idleSince, context);
          }
        }
      } catch (error) {
        sessions.setRetention(job, { eligible: false });
        recordReleaseTimeout(row, job, idle, idleSince ?? job.retention?.idleSince, at, `释放异常：${error.message}`);
        report(`${row.addr} release: ${error.message}`);
      }
    }
    await lifecycle.reclaim();
    for (const row of rows) {
      const job = sessions.jobs.get(row.addr);
      if (job && !job.hostGrant && row.role === 'worker' && row.backend === 'headless') {
        const since = job.retention?.idleSince;
        recordReleaseTimeout(row, job, since != null, since, at);
      }
    }
  }

  function notifyProfile(name, addr, warnings) {
    for (const warning of warnings ?? []) {
      if (warning.code === 'preferred-fallback') {
        notifications.add({ id: randomUUID(), project: name, type: warning.code, addr, at: now(), text: warning.message });
      }
    }
  }

  async function launchSession(job) {
    if (!job.herdr) await sessionOptions?.layout?.ensure(false).catch(error => {
      if (error.code !== 'herdr-unavailable') throw error;
      report(`Herdr layout unavailable for ${job.row.addr}: ${error.message}`);
    });
    return sessions.activate(job, mail);
  }

  async function resumeScheduled(entry) {
    const prior = sessions.rowFor(entry.previousAddr);
    if (prior?.endedAt === null) return { kind: 'deferred', reason: 'previous-worker-live', resetsAt: null };
    const jobs = [...sessions.jobs.values()];
    const previous = sessions.jobs.get(entry.previousAddr);
    const placeholder = jobs.find(job => job.schedulePlaceholder === entry.id);
    const original = previous ?? placeholder;
    let job = jobs.find(job => job.scheduleQueueId === entry.id);
    let needsSave = !job;
    if (!job) {
      try {
        // The persisted request already passed barrier admission. Only the
        // internal queue may continue a member after its barrier seals.
        job = await sessions.prepareJob(entry.request, original?.sender?.addr, () => {}, occupied, handoverState);
      } catch (error) {
        if (error.code === 'worker-capacity') return { kind: 'deferred', reason: 'worker-capacity', resetsAt: null };
        throw error;
      }
      if (original) {
        job.row.project = original.row.project;
        job.gate = original.gate;
        job.fast = original.fast;
        job.fastRequested = original.fastRequested;
        job.requested = original.requested;
        job.scheduleMember = original.scheduleMember ?? original.row.addr;
        job.scheduleStartedAt = original.scheduleStartedAt ?? original.row.startedAt;
      }
      if (typeof entry.request.fast === 'boolean') job.fast = entry.request.fast;
      try { quota.assert(job.row, job); }
      catch (error) {
        if (error.code === 'account-low-water') return { kind: 'deferred', reason: error.code, resetsAt: null };
        throw error;
      }
      job.scheduleQueueId = entry.id;
      job.scheduleLaunchPending = true;
    }
    const indexed = sessions.rowFor(job.row.addr);
    const started = () => mail.messages.some(message => message.id === job.firstId && message.target.addr === job.row.addr);
    if (entry.previousAddr && !job.scheduleResumeFrom && !started()) {
      job.scheduleResumeFrom = entry.previousAddr;
      job.prompt = [
        '## Loom quota resumption',
        `This card is resuming after a quota interruption. Previous worker address: ${entry.previousAddr}.`,
        'Before making any changes, verify the branch, SHA, WIP, and active rulings.',
        'Continue in the existing worktree and inspect its current changes before resuming.',
        'loomd automatically forwards follow-up messages sent to the previous worker address. There is no need to check the old address separately.',
        '',
        job.prompt,
      ].join('\n');
      needsSave = true;
    }
    if (needsSave) sessions.persistJob(job);
    if (!(indexed?.endedAt != null && started())) await launchSession(job);
    if (!started()) throw new CommandError('not-ready', 'Scheduled worker startup has not been accepted');
    if (entry.previousAddr) {
      mail.rerouteScheduledMessages(entry.previousAddr, sessions.targetBinding(sessions.rowFor(job.row.addr)));
    }
    if (entry.previousAddr && job.row.parent) {
      const { addr: workerAddr, task, project: name } = job.row;
      const previousAddr = entry.previousAddr;
      notifications.add({ id: `schedule-resumed:${entry.id}`, project: name,
        addr: parentFor(job.row.parent), type: 'worker-schedule-resumed', at: now(), batch: `schedule-resumed:${entry.id}`,
        previousAddr, workerAddr, text: `Worker ${task} resumed after a quota interruption (${previousAddr} → ${workerAddr}).` });
    }
    if (job.scheduleLaunchPending) {
      delete job.scheduleLaunchPending;
      sessions.persistJob(job);
    }
    return { kind: 'dispatched' };
  }

  let scheduleEvidence;
  async function wakeSchedule() {
    if (!scheduleQueue.list().length) return;
    const state = JSON.stringify([accounts.read().snapshots, sessions.rows().map(row => [row.addr, row.endedAt]), workerLimit(policy)]);
    if (state === scheduleEvidence) return;
    await scheduleQueue.wake();
    scheduleEvidence = state;
  }

  async function spawnSession(args, caller, selfHandoff) {
    if (args['resume-session'] && ['leader', 'auditor', 'super'].includes(args.role) &&
        sessions.rows().some(row => row.cli === 'claude' && row.role === args.role && row.sessionId === args['resume-session'])) {
      throw new CommandError('not-ready', 'Use loom role resume to check the managed Claude session’s recovery evidence.');
    }
    const actor = caller && sessions.rows().find(row => row.addr === caller || row.pane === caller);
    if (args.role === 'auditor' && actor &&
        (actor.endedAt !== null || actor.role !== 'super' &&
          !(actor.role === 'leader' && ownsSession(sessions.rowFor(args['handover-from']))))) {
      throw new CommandError('invalid-arguments', 'Auditor startup requires Super or a Leader supervising succession');
    }
    await projectMemory.prepareLibrary();
    const old = sessions.rowFor(args['handover-from']);
    // A recorded exit permits a supervised fresh start without an active
    // predecessor to schedule a note review. The same first-work barrier applies.
    const safety = old && (selfHandoff || old.endedAt === null) && v2.checkStart(old, selfHandoff);
    const checkedHandoff = old ? { ...selfHandoff, phase: safety?.phase, expectedFacts: v2.repositoryFacts(old),
      facts: selfHandoff?.automatic ? Object.entries(v2.repositoryFacts(old)).map(([key, value]) => key + ': ' + value).join('\n') : v2.facts(old, [
        ...(selfHandoff?.urgent ? ['## Next action', '接管生效后向 Super 报告事故状态和待裁决事项。'] : []),
        '### 旧地址的在途消息（交接确认后处理）',
        ...mail.handoverMessages(old.addr).map(item => `- ${item.id} ${item.action}`),
      ]) } : selfHandoff;
    const job = await sessions.prepareJob(args, caller, checkBarrier, occupied, handoverState, checkedHandoff);
    if (job.row.cli === 'codex' && !job.account) {
      codexBinding = await codexAccountBinding(accountOptions.env ?? process.env, accountOptions).catch(() => codexBinding);
      if (codexBinding.accountRef !== 'default') job.accountDir = job.codexHome = codexBinding.configDir;
    }
    if (job.row.role === 'worker' && !job.hostGrant && !job.pendingHostGrant &&
        !args['resume-session'] && !args['handover-from'] && !job.integration) {
      const card = { project: job.row.project, cardId: job.row.task };
      if (card.cardId) {
        const choice = lifecycle.decide(card);
        const previous = choice.action === 'resume' && sessions.rowFor(choice.workerId);
        const prior = previous && sessions.jobs.get(previous.addr);
        const priorAccountDir = prior && (previous.cli === 'codex' ? sessions.sessionCodexHome(previous) : prior.accountDir);
        if (prior && previous.endedAt === null && isReleased(prior) && priorAccountDir === job.accountDir &&
            parentFor(previous.parent) === parentFor(job.row.parent) &&
            ['backend', 'cli', 'model', 'effort', 'cwd', 'wave'].every(key => previous[key] === job.row[key]) &&
            prior.barrier === job.barrier && storedWorkerTier(prior) === storedWorkerTier(job)) {
          quota.assert(previous, prior);
          const session = await lifecycle.resume(previous, { ...card, workerId: previous.addr });
          if (session) {
            const dispatchReason = args.reason ?? choice.reason;
            const message = saved(sessions.targetBinding(session), args.prompt, {
              ...(job.sender && { from: job.sender }), mode: 'queue', requestedMode: 'queue',
              dispatch: 'revived', dispatchReason, waveParent: session.parent,
              ...(job.sender && { streamContinuation: true, implicitBatch: 'auto:' + randomUUID(), coalesceWindow: 0 }),
            });
            v2.recordDispatch(actor, session, message, args.prompt);
            return { session, deliveryId: message.id, dispatch: 'revived', dispatchReason, workerTier: storedWorkerTier(prior) };
          }
        }
      }
    }
    quota.assert(job.row, job);
    sessions.persistJob(job);
    if (safety) v2.begin(old, job, safety.phase);
    let session;
    try {
      session = await launchSession(job);
      sessions.requireLive(session);
    } catch (error) {
      if (job.row.role === 'worker') failedWorkerLaunches.set(job.row.project, now());
      if (safety) v2.fail(old, job, error.code ?? 'spawn-failed');
      await sessions.failSpawn(job, error);
      throw error;
    }
    if (session.role === 'worker') {
      failedWorkerLaunches.delete(session.project);
      v2.recordDispatch(actor, session, { id: job.firstId }, args.prompt);
    }
    if (!job.selfRotationId) await lifecycle.sync([session]);
    let retirementIssue;
    const retired = await retirePredecessor(job).catch(error => { retirementIssue = error.message; });
    const handoff = job.hostGrant ? undefined : codexHandoff(session);
    notifyProfile(session.project, session.addr, job.warnings);
    return { session, ...(job.firstId && { deliveryId: job.firstId }), ...(job.resumeNativeId && { resumedSessionId: job.resumeNativeId }),
      requested: job.requested, ...sessions.runtimeSelection(session),
      ...(session.role === 'worker' && { dispatch: 'new', dispatchReason: args.reason ?? 'clean context',
        ...(job.checkpoint && { checkpoint: job.checkpoint }) }),
      ...(session.role === 'worker' && { workerTier: storedWorkerTier(job) }),
      ...(job.integration && { workerProfile: 'integration' }),
      ...(job.hostGrant && { hostGrant: job.hostGrant }),
      ...(storedHostUnconfined(job) && { unconfined: true }),
      ...(job.deliver && { deliver: job.deliver, ...(job.barrier && { barrier: job.barrier }) }),
      ...(handoff && { handoff }), ...(job.handoverFrom && { handoverFrom: job.handoverFrom }),
      ...(retired && { retired: retired.addr }), ...(retirementIssue && { retirementIssue }) };
  }

  const invalidWorkerResult = done => done?.outcome?.kind === 'completed' && done.body?.includes('Leftovers & deviations:') &&
    !/^(?:DONE|FAILED|BLOCKED) [^\r\n]+\r?\n[^\r\n]+\r?\nLeftovers & deviations: [^\r\n]+\s*$/.test(done.body);
  const cardRow = (job, id) => id === job.firstId ? job.row : { ...job.row, task: id };

  function recordHostCardEnds() {
    const byWorker = Map.groupBy(mail.messages, message => message.target.addr);
    const cards = [];
    for (const [addr, messages] of byWorker) {
      const job = sessions.jobs.get(addr);
      if (job?.row.role !== 'worker') continue;
      for (const message of messages) {
        const { completion } = message;
        if (!Number.isFinite(completion?.at)) continue;
        const body = completion?.body ?? completion?.unconfirmedBody;
        if (!conclusoryReply(body) || isBlockedReply(body) || invalidWorkerResult(completion)) continue;
        const card = workerCardId(messages, job.firstId, { inputIds: [message.id] });
        cards.push({ row: cardRow(job, card), at: completion.at });
      }
      if (job.closed?.reason === 'gate-approved') {
        cards.push({ row: cardRow(job, workerCardId(messages, job.firstId)), at: job.closed.at });
      }
    }
    grants.closeCards(cards);
  }

  async function reconcileHostCards() {
    recordHostCardEnds();
    for (const job of sessions.jobs.values()) {
      if (!job.hostGrant || job.pendingHostGrant || job.stopping) continue;
      const row = sessions.rowFor(job.row.addr);
      if (row?.endedAt === null && !grants.active(hostGrantRow(row, job.hostGrant), job.hostGrant.id)) {
        await sessions.stop(row).catch(error => report(`${row.addr} host expiry: ${error.message}`));
      }
    }
  }

  function idleHealth() {
    const events = notifications.list(undefined, false, true);
    const pending = deliveryAttention();
    return { ...projectHealth(idleAlarm.status(events, now(), policy.idleAlarm), {
      roles: healthRoles.map(row => ({ ...row, agent: agentView(row, pending) })), events,
      deliveries: stalledDeliveries(mail.messages.filter(message => !message.idleAlarm), now())
        .map(item => ({ ...item, project: sessions.rowFor(item.target)?.project ?? project })),
    }), workingQueues: workingQueues() };
  }

  function recordDecision(event, at, by, reason) {
    notifications.resolve(event.id, { resolvedAt: at, resolvedBy: by, resolution: reason });
    todos.sync([decisionTodo({ ...event, resolvedAt: at, resolvedBy: by, resolution: reason })]);
  }

  function decisionTodo(event, migratedAt) {
    return { id: 'decision:' + event.id, kind: 'decision', project: event.project, subject: event.id,
      text: event.text, owner: 'super', stage: event.reason === 'rotation-retry-exhausted' ? 'takeover' : 'decision',
      createdAt: event.at, stageEnteredAt: migratedAt,
      ...(migratedAt !== undefined && { migrated: true }),
      close: event.resolvedAt == null ? undefined : { at: event.resolvedAt, by: event.resolvedBy, reason: event.resolution } };
  }

  function recordSuperInbox(args, actor, existing) {
    if (!actor) throw new CommandError('forbidden', 'An authenticated project session is required to send to the external Super inbox');
    if (args.mode !== 'queue' || !validInput(args.text) || args.expectReply !== undefined && typeof args.expectReply !== 'boolean' ||
          args.urgent !== undefined && typeof args.urgent !== 'boolean' ||
        args.id !== undefined && !messageIdPattern.test(args.id) || args.from !== undefined && ![actor.addr, actor.pane].includes(args.from) ||
        args.nextCard !== undefined && args.nextCard !== false ||
        [args.batch, args.batchSize, args.reason].some(value => value !== undefined)) {
      throw new CommandError('invalid-arguments', 'Use loom send super in queue mode to record an external Super todo');
    }
    const id = args.id ?? randomUUID();
    if (mail.messages.some(message => message.id === id) || existing &&
        (existing.addr !== actor.addr || existing.text !== args.text || existing.expectReply !== Boolean(args.expectReply))) {
      throw new CommandError('id-conflict', 'Delivery ID is already bound to a different request');
    }
    const event = existing ?? { id: 'super-inbox:' + id, type: 'needs-decision', kind: 'super-inbox',
      project: actor.project, addr: actor.addr, at: now(), text: args.text,
      externalOnly: true, expectReply: Boolean(args.expectReply) };
    notifications.add(event);
    todos.sync([decisionTodo(event)]);
    return { addr: 'super', id, status: 'recorded', deliveryStatus: 'recorded', todoId: 'decision:' + event.id };
  }

  const gateActor = addr => sessions.rowFor(addr);
  const projectAlias = () => {
    const names = new Set(sessions.rows().filter(ownsSession).map(row => row.project));
    return names.size === 1 ? names.values().next().value : project;
  };
  const currentGate = (name, gate) => mail.messages.filter(message => matchesGate(message, name, gate))
    .reduce((latest, message) => !latest || gateRound(message) >= gateRound(latest) ? message : latest, undefined);
  const versionedGate = packet => typeof packet?.rulingsVersion === 'string';
  const baseHead = name => stateGateGit(name, ['rev-parse', '--verify', 'refs/heads/main']) ??
    stateGateGit(name, ['rev-parse', '--verify', 'HEAD']);

  function authorizeReview(packet, candidate, approval = candidate !== undefined) {
    if (!packet) throw new CommandError('permission-denied', 'A received Auditor approval for this exact gate and SHA is required');
    const verdict = gateVerdict(packet.completion?.body);
    const reason = candidate !== undefined && packet.gateCandidate !== candidate ? 'revision' :
      gateReceiptBlock(project, packet, gateActor) ??
      (approval && packet.gateBase && packet.gateBase !== baseHead(project) ? 'base' : undefined);
    if (reason) {
      mail.updateMessage(packet, { gateBlockReason: reason });
      todos.sync(todoSources());
      throw new CommandError('permission-denied', stateGateReasons[reason]);
    }
    if (verdict !== 'PASS' && verdict !== 'APPROVE' && (approval || verdict !== 'REJECT')) {
      throw new CommandError('permission-denied', 'A valid independent approval is required');
    }
    if (packet.gateBlockReason) mail.updateMessage(packet, { gateBlockReason: null });
  }

  function recordGateSignOff(packet) {
    const { at, body, bodyDigest } = packet.completion;
    const prior = packet.gateSignOff;
    if (prior?.bodyDigest === bodyDigest && prior.signer === packet.target.addr) return;
    mail.updateMessage(packet, { gateSignOff: { at, bodyDigest, signer: packet.target.addr, verdict: gateVerdict(body),
      candidate: packet.gateCandidate, rulingsVersion: packet.rulingsVersion } });
    todos.sync(todoSources());
  }

  function handoverBlock(job, message, row) {
    const body = message?.completion?.body;
    if (!body || !normalizedHandoverAck(job, row, message) && !firstWorkReport(job, row, message).done) return;
    const version = ruleFields(body).get('rulingsVersion');
    return terminalBlock(message) ?? (!version || version !== handoverRules(job, row, message)?.rulingsVersion ? 'rulings' : undefined);
  }

  function cardEvidence(args) {
    const { task, action, tail, file } = args;
    if (!safeName.test(task ?? '') || !['evidence', 'log', 'diff'].includes(action)) {
      throw new CommandError('invalid-arguments', 'Expected a card ID and evidence view');
    }
    const workers = sessions.rows().filter(row => row.project === project && row.role === 'worker' && row.task === task);
    const ids = new Set(workers.map(row => row.addr));
    const cards = workers.flatMap(row => readArtifacts(project).cards(row.addr))
      .sort((a, b) => (b.data.endedAt ?? 0) - (a.data.endedAt ?? 0));
    const latest = cards[0]?.data;
    if (action === 'log') {
      if (!Number.isSafeInteger(tail) || tail < 1 || tail > 200) throw new CommandError('invalid-arguments', 'Tail must be between 1 and 200');
      if (!workers.length) throw new CommandError('not-found', 'No card with that ID');
      const log = mail.messages.filter(message => ids.has(message.target.addr) && message.completion?.body)
        .map(message => ({ at: message.completion.at, body: clip(message.completion.body, 1800) }))
        .sort((a, b) => a.at - b.at).slice(-tail);
      return { task, log };
    }
    if (action === 'diff') {
      const candidates = mail.messages.filter(message => message.gateProject === project && message.gatePacket &&
        (message.gateId === task || workers.some(row => row.wave === message.gateId) ||
          latest?.git?.head && message.gateCandidate === latest.git.head));
      const packet = candidates.at(-1);
      if (!packet) throw new CommandError('not-found', 'No fixed gate candidate for this card');
      return { task, ...stateGateDiff(project, packet, file) };
    }
    const definition = projectText(project, 'cards', task + '.md') ?? (() => {
      const item = evidenceFile(project, `tasks/${task}/TASK.md`);
      return item ? readText(item.path) : '';
    })();
    const acceptance = definition?.match(/^#{1,6}\s+[^\n]*(?:验收|Acceptance)[^\n]*\n([\s\S]*?)(?=^#{1,6}\s|$(?![\s\S]))/im)?.[1] ?? '';
    const commands = [...(latest?.verification?.commands ?? [])].filter(command => command.runner !== 'loom-lint');
    const documented = [...acceptance.matchAll(/`([^`\r\n]+)`/g)].map(match => match[1])
      .filter(command => /^(?:node|npm|bin\/|git|python|pnpm|yarn|make|bash)\b/.test(command));
    const result = commands.findLast(command => !documented.length || documented.includes(command.command)) ?? commands.at(-1);
    if (!workers.length && !definition) throw new CommandError('not-found', 'No card with that ID');
    return { task, acceptance: documented, lastResult: result ?? null, evidence: cards.slice(0, 6).map(card => card.path) };
  }

  function messageTodos(message, sources) {
    const decisions = deliveryDecision(message, project);
    if (heldDelivery(message)) return decisions;
    if (message.idleAlarm || message.projectEvents?.some(id => id.startsWith('idle-decision:'))) return [];
    const row = sources ? sources.rows.get(message.target.addr) : sessions.rowFor(message.target.addr);
    const job = sessions.jobs.get(message.target.addr);
    const scope = { project: row?.project ?? message.gateProject ?? project, subject: message.id,
      owner: row?.role ?? 'user', createdAt: message.createdAt };
    const failed = deliveryFailed(message);
    const failedAt = message.refusedAt ?? message.corruption?.at ?? row?.endedAt ?? now();
    const done = message.completion;
    const conclusion = done?.body && !done.unconfirmed ? replyConclusion(done.body) : undefined;
    const finished = conclusion && !['noreply', 'acknowledgement'].includes(conclusion.reason);
    const key = message.gateId && gateKey(message.gateProject ?? scope.project, message.gateId);
    const latest = sources?.latestGates.get(key);
    const completed = sources?.gateCompletions.get(key)?.find(event =>
      event.round == null ? event.at >= message.createdAt : event.round >= gateRound(message));
    const gateClose = latest && gateRound(latest) > gateRound(message) ? { at: latest.createdAt, reason: 'superseded' } :
      completed && { at: completed.at, reason: 'completed' };
    const result = [{ ...scope, id: 'delivery:' + message.id, kind: 'delivery', stage: 'receipt',
      text: `投递 ${message.id} → ${scope.owner}`,
      close: message.received ? { at: message.received.at ?? message.createdAt, reason: 'received' } :
        failed ? { at: failedAt, reason: message.issue ?? message.phase } : undefined }];
    if (message.expectReply) {
      const reply = message.from && sources?.receivedReplies.get(message.id)?.find(item =>
        item.from?.addr === message.target.addr && (item.target.addr === message.from.addr || item.originalTarget === message.from.addr));
      const answeredAt = !done?.unconfirmed && ((finished ? done.at : undefined) ?? reply?.received.at ?? reply?.createdAt);
      result.push({ ...scope, id: 'expect-reply:' + message.id, kind: 'expect-reply', stage: 'reply', text: message.text,
        close: Number.isFinite(answeredAt) ? { at: answeredAt, reason: 'replied' } : gateClose ??
          (failed ? { at: failedAt, reason: message.issue ?? message.phase } : undefined) });
    }
    if (message.gateId) {
      const verdict = message.received && Number.isFinite(done?.at) && !done.noReply &&
        done.relay?.status !== 'suppressed' && (!done.outcome || done.outcome.kind === 'completed') &&
        ['PASS', 'APPROVE', 'REJECT', 'BLOCKED'].includes(conclusion?.tag);
      const blocker = message.gateBlockReason ??
        (versionedGate(message) ? gateReceiptBlock(project, message, gateActor) :
          done?.unconfirmed ? 'terminal' : undefined);
      const signed = message.gateSignOff && message.gateSignOff.bodyDigest === done?.bodyDigest;
      const replied = verdict && (!versionedGate(message) || (signed || gateVerdict(done?.body) === 'REJECT') && !blocker) ?
        { at: done.at, reason: 'replied' } : undefined;
      const suppression = done?.relay?.status === 'suppressed' && done.relay.reason;
      const senderRole = message.from?.external ? message.from.role :
        (sources?.rows.get(message.from?.addr) ?? sessions.rowFor(message.from?.addr))?.role;
      const needsVerification = senderRole && suppression && !['noreply', 'acknowledgement'].includes(suppression);
      result.push({ ...scope, id: 'gate:' + message.id, kind: 'gate', subject: message.gateId,
        ...(blocker ? { ...(blocker === 'conflict' && { owner: 'super' }), stage: 'state-gate',
          text: stateGateReasons[blocker] } :
          needsVerification ? { owner: senderRole, stage: 'verify-reply',
          text: `${message.gateId} 核对门禁回复 ${message.id}（${suppression}）` } : { text: message.gateId, stage: 'review' }),
        close: reminders.migratedGateClosure('gate:' + message.id) ?? gateClose ?? (failed && !versionedGate(message) ? { at: failedAt, reason: 'superseded' } : replied) });
    }
    if (message.superInbox && !message.expectReply) result.push({ ...scope,
      id: 'super-inbox:' + message.id, kind: 'decision', stage: 'review', text: message.text,
      close: failed ? { at: failedAt, reason: message.issue ?? message.phase } : undefined });
    if (message.startup && job?.handoverAck) {
      const blocker = handoverBlock(job, message, row);
      result.push({ ...scope, id: 'handover:' + message.id,
        kind: 'handover-verify', stage: 'first-report',
        text: `核对 ${scope.owner} 换班首报${blocker ? ' · ' + stateGateReasons[blocker] : ''}`,
        close: job.handoverBound ? { at: done?.at ?? now(), reason: 'verified' } :
          sessions.successorOf(job.handoverFrom)?.handoverBoundAt != null ?
            { at: sessions.successorOf(job.handoverFrom).handoverBoundAt, reason: 'superseded' } : undefined });
    }
    return [...result, ...decisions];
  }

  function hostRenewalTodos() {
    const at = now();
    // The renewal threshold adds a ledger item without enrolling it in model reminders.
    return grants.renewals(at).map(({ id, project, remaining, renewalAt, expiresAt, closedAt }) => {
      const end = Math.min(expiresAt, closedAt ?? Infinity);
      return { id: `standing-host:${id}:renewal`, kind: 'host-renewal', project, subject: id, owner: 'super',
        stage: 'renewal', createdAt: renewalAt,
        text: `常设宿主机授权 ${id} 待续签 · 剩余 ${remaining} 次 · 到期 ${new Date(expiresAt).toISOString()}`,
        close: end <= at ? { at: end, reason: end === closedAt ? 'revoked' : 'expired' } : undefined };
    });
  }

  function todoSources(events = notifications.list(undefined, false, true)) {
    const rows = new Map(sessions.rows().map(row => [row.addr, row]));
    const gateCompletions = Map.groupBy(events.filter(gateCompletion), event => gateKey(event.project, event.gate));
    const latestGates = new Map();
    for (const message of mail.messages) {
      if (!message.gateId) continue;
      const key = gateKey(message.gateProject ?? rows.get(message.target.addr)?.project ?? project, message.gateId);
      const previous = latestGates.get(key);
      if (!previous || gateRound(message) > gateRound(previous)) latestGates.set(key, message);
    }
    const receivedReplies = Map.groupBy(mail.messages.filter(message =>
      message.replyTo && message.replyKey && message.received && !message.unconfirmedReply && !deliveryFailed(message)), message => message.replyTo);
    const sources = { rows, gateCompletions, latestGates, receivedReplies };
    const closedGrants = new Map(events.filter(event => event.type === 'host-tier-expired' && event.id.endsWith(':expired'))
      .map(event => [event.grantId, event.at]));
    const managedWorkers = [...rows.values()].filter(row => row.role === 'worker' && sessions.jobs.has(row.addr));
    const workerMail = Map.groupBy(mail.messages.filter(message => rows.get(message.target.addr)?.role === 'worker'), message => message.target.addr);
    const activity = new Map(healthRoles.map(row => [row.addr, row]));
    const latestWorker = new Map(managedWorkers.map(row => [JSON.stringify([row.project, row.task]), row]));
    return [
      ...unresolvedDecisions(events).map(event => decisionTodo(event)),
      ...events.filter(event => event.type === 'super-delivery-reply' ||
        event.type === 'needs-decision' && !event.auditor && event.resolvedAt != null &&
        (todos.get('decision:' + event.id) || ['self-rotation-overdue', 'rotation-retry-exhausted'].includes(event.reason)))
        .map(event => decisionTodo(event)),
      ...mail.messages.flatMap(message => messageTodos(message, sources)),
      ...[...sessions.jobs.values()].filter(job => job.handoverAck && job.firstId &&
        !mail.messages.some(message => message.id === job.firstId)).map(job => ({
        id: 'handover:' + job.firstId, project: job.row.project, subject: job.firstId, owner: job.row.role,
        createdAt: job.row.startedAt, kind: 'handover-verify', stage: 'first-report', text: `核对 ${job.row.role} 换班首报`,
      })),
      ...hostRenewalTodos(),
      ...events.filter(event => event.type === 'host-tier-grant' && !hostGrantSelfSignedRole(event.grant)).map(event => ({
        id: 'host-run:' + event.grantId, kind: 'host-run', project: event.project, subject: event.grantId,
        text: event.text, owner: 'super', stage: 'execution', createdAt: event.at,
        close: closedGrants.has(event.grantId) ? { at: closedGrants.get(event.grantId), reason: 'closed' } : undefined,
      })),
      ...managedWorkers.map(row => {
        const reports = (workerMail.get(row.addr) ?? []).map(message => message.completion).filter(done => done?.body && !done.unconfirmed);
        const blocked = reports.findLast(done => isBlockedReply(done.body));
        const later = latestWorker.get(JSON.stringify([row.project, row.task]));
        const superseded = later?.addr !== row.addr && later?.startedAt >= row.startedAt;
        const final = reports.at(-1);
        const invalidFormat = invalidWorkerResult(final);
        const endedAt = sessions.jobs.get(row.addr)?.closed?.at ?? row.endedAt;
        const progressAt = activity.get(row.addr)?.lastActivityAt ?? row.startedAt;
        return { id: 'card-step:' + row.addr, kind: 'card-step', project: row.project, subject: row.task,
          owner: rows.get(row.parent)?.role ?? 'leader',
          ...(invalidFormat ? { text: `${row.task} · ${stateGateReasons.format}`, stage: 'state-gate', createdAt: row.startedAt } :
            blocked ? { text: blocked.body, stage: 'blocked', createdAt: blocked.at } :
            { text: row.task, stage: 'work', createdAt: row.startedAt, progressAt, stageEnteredAt: progressAt }),
          close: superseded ? { at: later.startedAt, reason: 'superseded' } :
            final && final !== blocked && !invalidFormat ? { at: final.at, reason: 'completed' } :
              endedAt != null ? { at: endedAt, reason: 'closed' } : undefined };
      }),
    ];
  }

  function syncObligations() {
    todos.sync(todoSources());
  }

  async function refreshProjectHealth() {
    const at = now();
    const workRole = row => ['leader', 'auditor', 'worker'].includes(row.role);
    if (at >= nextProcessSample) {
      nextProcessSample = at + 15_000;
      const roots = (await sessions.sessionProcesses(workRole)).filter(item => item.root);
      if (roots.length) {
        const table = await processTable(undefined, undefined, { cpu: true }).catch(() => null);
        if (table) for (const [addr, when] of processActivity.sample(roots, table)) childActivity.set(addr, when);
      }
    }
    const rows = sessions.rows();
    const byAddr = new Map(rows.map(row => [row.addr, row]));
    const active = row => row.endedAt === null && sessions.jobs.has(row.addr) && !isReleased(sessions.jobs.get(row.addr));
    let events = notifications.list(undefined, false, true);
    const pending = new Map(unresolvedDecisions(events).map(event => [event.id, event]));
    if (pending.size) {
      const ids = new Map(events.filter(event => event.decisionId).map(event => [event.id, event.decisionId]));
      for (const message of mail.messages) {
        if (!message.projectEvents || !message.completion) continue;
        const id = noticeReply({ ...message, projectEvents: message.projectEvents.map(id => ids.get(id) ?? id) },
          [...pending.values()], addr => byAddr.get(addr)?.role === 'super');
        if (!id) continue;
        recordDecision(pending.get(id), message.completion.at, message.target.addr, message.completion.body);
        pending.delete(id);
      }
      events = notifications.list(undefined, false, true);
    }
    const grouped = Map.groupBy(rows, row => row.project);
    const names = new Set([...grouped.keys(), ...events.map(event => event.project).filter(Boolean), ...idleAlarm.scopeNames()]);
    if (!names.size) names.add(project);
    const open = new Set();
    const lastResult = new Map();
    const lastDelivery = new Map();
    const work = new Map([...names].map(name => [name, []]));
    for (const message of mail.messages) {
      const { target, from, createdAt, completion, received } = message;
      const row = byAddr.get(target.addr);
      if (!row || message.idleAlarm || message.projectEvents) continue;
      if (completion?.body) lastResult.set(row.addr, completion.body);
      const times = [createdAt, message.attemptAt, message.typedAt, received?.at, completion?.at].filter(Number.isFinite);
      for (const addr of [row.addr, from?.addr].filter(Boolean)) {
        const prior = lastDelivery.get(addr);
        lastDelivery.set(addr, Math.max(prior ?? 0, ...times));
      }
      if (!deliveryFailed(message) && (!received || workPending(message) || completion?.unconfirmed)) {
        work.get(row.project).push({ kind: row.role === 'worker' ? 'card' : 'delivery', addr: row.addr, at: createdAt });
        open.add(row.addr);
      }
    }
    for (const wave of stepRelay.openWaves()) {
      for (const member of wave.members) {
        if (wave.delivered.includes(member) || wave.timedOut?.includes(member)) continue;
        const addr = member.slice(member.lastIndexOf('/') + 1);
        const row = byAddr.get(addr);
        if (!row || row.endedAt != null) continue;
        work.get(row.project).push({ kind: 'card', addr, at: row.startedAt });
        open.add(addr);
      }
    }
    const activityFor = row => Math.max(row.startedAt ?? 0, observations.get(row.addr)?.activityAt ?? 0,
      childActivity.get(row.addr) ?? 0, lastDelivery.get(row.addr) ?? 0);
    healthRoles = rows.filter(row => !sessions.successorOf(row.addr)).map(row => {
      const observed = observations.get(row.addr);
      const result = lastResult.get(row.addr);
      const blocked = result && isBlockedReply(result);
      if (row.role === 'worker' && active(row) && blocked && !open.has(row.addr)) {
        work.get(row.project).push({ kind: 'card', addr: row.addr, at: activityFor(row) });
      }
      return { ...row, state: observed?.state, awaitingUser: observed?.awaitingUser, health: progress.get(row.addr)?.health,
        lastActivityAt: Math.max(activityFor(row), row.endedAt ?? 0), inFlight: open.has(row.addr) || active(row) && !observed?.idle,
        ...(blocked && { lastResultTag: 'BLOCKED' }) };
    });
    const goals = charter();
    const notices = Map.groupBy(events, event => event.project);
    const scopes = [...names].map(name => {
      const scoped = grouped.get(name) ?? [];
      const history = notices.get(name) ?? [];
      const live = scoped.filter(row => workRole(row) && active(row));
      const waiting = new Set(unresolvedDecisions(history).map(event => event.addr));
      const completedAt = history.findLast(event => event.type === 'project-completed' && event.phase === undefined)?.at;
      const ownedGoals = name === project || names.size === 1 ? goals : undefined;
      const covered = completedAt != null && (!ownedGoals?.at || completedAt >= ownedGoals.at);
      if (ownedGoals?.open && !covered) work.get(name).push({ kind: 'charter',
        addr: liveRole(name, 'leader')?.addr, at: ownedGoals.at });
      const times = history.flatMap(event =>
        [event.resolvedAt, ...(['needs-decision', 'project-completed', 'gate-completed'].includes(event.type) ? [event.at] : [])]);
      return { project: name, work: work.get(name), completed: covered || ownedGoals?.count > 0 && !ownedGoals.open,
        activityAt: Math.max(-Infinity, ...scoped.filter(workRole).map(activityFor),
          ...times.filter(Number.isFinite), ...(ownedGoals?.at <= at ? [ownedGoals.at] : [])),
        sessions: live.map(row => {
          const observed = observations.get(row.addr);
          return { addr: row.addr, health: progress.get(row.addr)?.health, waitingSince: observed?.awaitingUserAt,
            waiting: observed?.awaitingUser || waiting.has(row.addr) && observed?.idle };
        }) };
    });
    idleAlarm.step(scopes, events, at, policy.idleAlarm);
  }

  async function tick() {
    policy = policyForTick();
    await projectMemory.prepareLibrary();
    await reconcileHostCards();
    grants.sweep();
    await sessions.refresh(mail);
    activityHistory.maintain(sessions.rows());
    for (const message of mail.messages) {
      if ((message.idleAlarm || message.deliveryEscalations?.length) && message.phase === 'queued') {
        mail.refuseQueued(message, 'sla-replaced');
      }
    }
    if (v2.enabled()) v2.checkProtectedRefs();
    codexBinding = await codexAccountBinding(accountOptions.env ?? process.env, accountOptions).catch(() => codexBinding);
    await accounts.flush();
    const settings = accountSettings(project);
    refreshQuota(settings);
    accounts.auto(settings);
    await agySwitch.advance().catch(error => report('agy 切换等待处理 · ' + (error.code ?? 'launch-failed')));
    for (const job of sessions.jobs.values()) {
      await retirePredecessor(job).catch(error => report(`handover retirement: ${error.message}`));
    }
    const rows = workers();
    for (const message of mail.messages.filter(message => message.lateWorker && !message.combinedInto && message.phase === 'queued')) {
      const old = rows.find(row => row.addr === message.lateWorker);
      if (old && superseded(old, rows)) mail.refuseQueued(message, 'superseded');
    }
    const routed = new Map();
    let seats;
    await mail.step(({ id, target: { addr } }) => {
      if (id === sessions.jobs.get(addr)?.firstId) return;
      if (!routed.has(addr)) {
        const row = sessions.routeParent(addr);
        routed.set(addr, row?.addr !== addr && row?.endedAt === null ? sessions.targetBinding(row) : undefined);
      }
      return routed.get(addr);
    }, {
      quotaTarget(message) {
        const addr = message.target.addr;
        const row = sessions.rowFor(addr);
        const replacement = row && scheduledSuccessor(row);
        if (replacement?.endedAt === null && replacement.addr !== addr) return sessions.targetBinding(replacement);
      },
      async beforeDispatch() {
        await reconcileHostCards();
        await settleHandovers();
        await settleClaudeRecovery();
        routed.clear();
        await org.collect(sessions.rows());
        await rotation.advance();
        await stepRelay(now());
        continuations();
        const queued = new Set(mail.messages.filter(message => message.phase === 'queued').map(message => message.target.addr));
        for (const row of rows) {
          if (row.endedAt !== null || !isReleased(sessions.jobs.get(row.addr)) || !queued.has(row.addr) ||
              hotswapPausedAddrs.has(row.addr) || quota.low(row)) continue;
          await resumeWorker(row).catch(error => report(`${row.addr} resume: ${error.message}`));
        }
        seats = workerSeats(workerLimit(policy));
        await Promise.all(rows.filter(row => seats.has(row.addr)).map(async row => {
          const job = sessions.jobs.get(row.addr);
          const first = mail.messages.find(message => message.id === job.firstId);
          if (first?.phase === 'queued') await sessions.verifyWorkerStart(job, now(), 'daemon');
        }));
        for (const [name, rows] of Map.groupBy(sessions.rows(), row => row.project)) {
          v2.sync(name);
          const leader = liveRole(name, 'leader');
          const auditor = liveRole(name, 'auditor');
          const boundaryKey = JSON.stringify([leader, auditor].map(row => row &&
            [row.addr, mail.messages.findLast(message => message.target.addr === row.addr && message.completion)?.id,
              v2.enabled() ? mail.messages.findLast(message => message.target.addr === row.addr && message.phase === 'queued')?.id : undefined]));
          await budget.check(name, rows, policy, { safe: rotationBoundary(name, rows), boundaryKey, leader, auditor })
            .catch(error => report(`Role budget ${name}: ${error.message}`));
        }
        // Settle observed work before decorating the next turn. New obligations enter on the normal tick.
        todos.sync(todoSources().filter(item => item.close));
      },
      now,
      messageIssue,
      canDispatchMessage(message) {
        const row = sessions.rowFor(message.target.addr);
        if (row && (quota.low(row) || row.cli === 'agy' && agySwitch.pending(row.addr))) return false;
        if (hotswapPausedAddrs.has(message.target.addr) || waitingForSchedule(message.target.addr) ||
            sessions.holdsForHandover(message) || rotation.holds(message.target.addr) || !v2.deliverable(message)) return false;
        return true;
      },
      coalesceMs: policy.delivery?.coalesceMs ?? defaultCoalesceMs,
      async decorate(message, peers) {
        const row = sessions.rowFor(message.target.addr);
        const job = sessions.jobs.get(row?.addr);
        const guidance = job && row.role !== 'reviewer' ? roleRules.decorate(row, job, message) : {};
        const handoverReceipt = message.startup && job?.handoverAck && guidance.roleRules ?
          `首个动作完成后依简报回执。填写实际读到的 Brief SHA-256、事实卡及两项版本，末行 DONE 加完成的动作。\nruleVersion: ${guidance.roleRules.ruleVersion}\nrulingsVersion: ${guidance.roleRules.rulingsVersion}` : '';
        if (message.roleRotation) return {};
        if (message.startup && job?.compactHandover) {
          return { deliveryAppendix: handoverReceipt,
            ...(guidance.roleRules && { roleRules: guidance.roleRules }) };
        }
        const rotationContext = v2.enabled() && senior(row ?? {}) ? budget.freshContext(row) : budget.context(row?.addr);
        const rotationNotices = [...v2.decorate(message, row, rotationContext), ...rotation.decorate(message, row)];
        const byId = new Map(mail.messages.map(item => [item.id, item]));
        const workerDigest = row?.role === 'leader' && await workerDigestFor(row, [message, ...peers], byId);
        const senderStalls = stalledDeliveries(mail.messages, now()).filter(delivery => {
          const pending = byId.get(delivery.id);
          return [delivery.from, pending.startup && sessions.rowFor(delivery.target)?.parent, ...(pending.resultWorkers ?? []),
          ...(pending.continuationMembers ?? []).map(id => byId.get(id)?.target.addr)]
            .some(addr => addr && parentFor(addr) === row?.addr);
        });
        const delivered = new Set(mail.messages.filter(item =>
          !deliveryFailed(item) && sessions.rowFor(item.target.addr)?.role === 'leader')
          .flatMap(item => item.orgEvents ?? []));
        const batch = row?.role === 'leader' && !message.orgEvents && !message.stuckOf ?
          leaderSignals(row.project).filter(notice => !delivered.has(notice.id)) : [];
        const lines = noticeLines(batch);
        const summary = Buffer.byteLength(lines) > 1200 ?
          clip(lines, 1200) + '\n见 loom status --all --json。' : lines;
        const seenSuppressions = new Set(mail.messages.filter(item => item.received && !deliveryFailed(item) &&
          row && parentFor(item.target.addr) === row.addr).flatMap(item => item.replySuppressionNotices ?? []));
        const senderSuppressions = suppressedReplies(mail.messages).filter(notice =>
          row && notice.from && parentFor(notice.from) === row.addr && !seenSuppressions.has(notice.id));
        const deliveryLines = [...rotationNotices.map(notice => ({ ...notice,
          text: Buffer.byteLength(notice.text) > 950 ? replyForDelivery(project, notice.text, 500) : notice.text })),
          ...senderSuppressions.map(notice => ({ text: suppressedReplyText(notice), id: notice.id }))];
        let deliveryAppendix;
        const visibleIds = new Set();
        if (deliveryLines.length) {
          const visible = [];
          let bytes = 0;
          for (const { text, id } of deliveryLines) {
            bytes += Buffer.byteLength(text) + 1;
            if (bytes > 1200) break;
            visible.push(text);
            if (id) visibleIds.add(id);
          }
          if (visible.length < deliveryLines.length) visible.push('More delivery notices in loom status.');
          deliveryAppendix = visible.join('\n');
        }
        const deferred = auditorDigest(row);
        const digest = deferred.length && replyForDelivery(project, deferred.map(item =>
          `[${item.id}] ${item.from.addr}\n${item.text}`).join('\n\n'), policy.delivery?.replyBytes);
        if (digest) deliveryAppendix = [deliveryAppendix, `Loom Auditor next-wake digest\n${digest}`].filter(Boolean).join('\n\n');
        if (row && (senior(row) || row.role === 'super')) {
          const request = message.replyKey && byId.get(message.replyTo);
          const gateRejection = request?.gatePacket && request.completion?.relay?.deliveryId === message.id &&
            /^REJECT(?:ED)?$/u.test(replyConclusion(request.completion.body).tag ?? '');
          const fromUser = !message.replyKey && (message.from ?
            message.from.external && message.from.addr === 'super' || sessions.rowFor(message.from.addr)?.role === 'super' :
            message.userDelivery === true);
          const reminder = job ? await memory.recall(sessionMemoryBinding(row, job), {
            mode: 'reminder', text: message.text, fromUser, gateRejection,
          }) : '';
          if (reminder) {
            deliveryAppendix = [deliveryAppendix, reminder].filter(Boolean).join('\n\n');
          }
        }
        const replySuppressionNotices = senderSuppressions.filter(notice => visibleIds.has(notice.id)).map(notice => notice.id);
        const shownRotationNotices = rotationNotices.filter(notice => visibleIds.has(notice.id))
          .flatMap(notice => [notice.id, ...notice.aliases ?? []]);
        const sessionEvents = row && row.cli === 'claude' && row.backend === 'tui' ?
          claudeCompactionEvents(row, sessions.events(row.addr)) :
          row ? sessions.events(row.addr) : [];
        const { text: memoryText, ...memoryReceipt } = job ?
          await injection.decorate(job, sessionMemoryBinding(row, job), message, mail.messages, sessionEvents) : {};
        if (memoryText) deliveryAppendix = [deliveryAppendix, memoryText].filter(Boolean).join('\n\n');
        if (message.gatePacket && message.rulingsVersion) {
          deliveryAppendix = [deliveryAppendix, `回执附 Evidence: FILE[:LINE] 与 rulingsVersion: ${message.rulingsVersion}`]
            .filter(Boolean).join('\n\n');
        }
        const related = [message, ...peers];
        const resultAddrs = related.flatMap(item => [
          ...item.resultWorkers ?? [], ...(item.continuationMembers ?? []).map(id => byId.get(id)?.target.addr),
        ]);
        const projectEvents = new Set(related.flatMap(item => item.projectEvents ?? []));
        const prior = deliveries(row?.addr).filter(item => item.id !== message.id && item.payloadFrozen && !deliveryFailed(item));
        const recoveryCheck = job?.claudeRecovery && !message.startup &&
          !prior.some(item => item.recoveryCheck === job.claudeRecovery.after) ? job.claudeRecovery : undefined;
        if (recoveryCheck) {
          const rules = ruleStatus(row);
          const evidence = Object.entries(recoveryCheck.facts).map(([name, value]) => `${name}: ${value}`);
          deliveryAppendix = [deliveryAppendix, ['续接首项：核对事实与版本，然后执行本条工作并报告 DONE。',
            ...evidence, `ruleVersion: ${rules.ruleVersion}`, `rulingsVersion: ${rules.rulingsVersion}`].join('\n')].filter(Boolean).join('\n\n');
        }
        if (guidance.text || handoverReceipt) deliveryAppendix = [deliveryAppendix, guidance.text, handoverReceipt].filter(Boolean).join('\n\n');
        const lastModules = prior.filter(item => item.skillDeferred).sort((a, b) => a.attemptAt - b.attemptAt).at(-1);
        const ledger = projectEvents.size || row?.role === 'super' ? notifications.list(row.project, false, true) : [];
        const seenRed = new Set(prior.flatMap(item => item.skillRedNotices ?? []));
        const red = row?.role === 'super' ? ledger.filter(event => event.type === 'red-escalation' && event.logOnly &&
          !seenRed.has(event.id)).slice(0, 4) : [];
        if (red.length) deliveryAppendix = [deliveryAppendix, 'Loom 红色事实\n' + red.map(event =>
          `${event.gate} · ${event.reason} · ${event.evidencePath}`).join('\n')].filter(Boolean).join('\n\n');
        const lastWorkerTurn = row?.role === 'worker' && !message.startup && !message.nextCard &&
          prior.findLast(item => item.completion);
        const workerDenied = Boolean(lastWorkerTurn?.completion && !prior.some(item => item.skillDenialOf === lastWorkerTurn.id) &&
          readArtifacts(project).cards(row.addr).some(({ data }) =>
            data.endedAt === lastWorkerTurn.completion.at && data.verification?.sandboxDenials > 0));
        const findings = resultAddrs.map(addr => sessions.jobs.get(addr)).filter(Boolean)
          .map(resultJob => incidentFinding(resultJob.row, resultJob)).filter(Boolean);
        const { names, gateRejection } = deliverySkillEvents({ role: row?.role, message, peers,
          notices: [...red, ...ledger.filter(event => projectEvents.has(event.id))], senderStalls: senderStalls.length > 0,
          observed: [...batch, ...findings], requestFor: item => byId.get(item.replyTo),
          senderRole: item => sessions.rowFor(item.from?.addr)?.role,
          resultTags: resultAddrs.map(addr => replyConclusion(deliveries(addr).findLast(item => item.completion?.body)?.completion.body).tag),
          integrated: resultAddrs.some(addr => sessions.jobs.get(addr)?.integration), workerDenied });
        const compact = row && !message.startup && sessionEvents.findLast(nativeCompaction);
        const compactAt = compact?.at ?? compact?.receivedAt ?? rotationContext?.afterCompaction?.at(-1)?.at;
        const newCompact = Number.isFinite(compactAt) && compactAt <= now() &&
          !prior.some(item => item.skillCompactionAt >= compactAt);
        let resumeCheckpoint;
        if (message.workerResume && row?.role === 'worker') {
          try { resumeCheckpoint = await workerCheckpoint(project, row, job.card ?? message.text); }
          catch { resumeCheckpoint = null; }
          const facts = resumeCheckpoint ? workerCheckpointText(resumeCheckpoint) : '无法读取续作基线。';
          deliveryAppendix = [deliveryAppendix, `## 续作基线\n${facts}`].filter(Boolean).join('\n\n');
        }
        if (newCompact) {
          names.unshift('post-compaction');
          if (!rotationNotices.some(notice => visibleIds.has(notice.id) && notice.text.startsWith('## 当前事实卡'))) {
            deliveryAppendix = [deliveryAppendix, v2.facts(row)].filter(Boolean).join('\n\n');
          }
        }
        const modules = skillModules([...rotationNotices.filter(notice => visibleIds.has(notice.id)).map(notice => notice.skillModule),
          ...names, ...lastModules?.skillDeferred ?? []]);
        if (modules.deferred.length) report(`Loom skill modules deferred for ${message.id}: ${modules.deferred.join(', ')}`);
        if (modules.text) deliveryAppendix = [deliveryAppendix, modules.text].filter(Boolean).join('\n\n');
        return { ...(deliveryAppendix && { deliveryAppendix }), ...(workerDigest && { resultContext: workerDigest }),
          ...(guidance.roleRules && { roleRules: guidance.roleRules }),
          ...(recoveryCheck && { recoveryCheck: recoveryCheck.after }),
          ...(modules.names.length && { skillModules: modules.names }),
          ...(modules.deferred.length || lastModules ? { skillDeferred: modules.deferred } : {}),
          ...(workerDenied && { skillDenialOf: lastWorkerTurn.id }),
          ...(red.length && { skillRedNotices: red.map(event => event.id) }),
          ...(newCompact && { skillCompactionAt: compactAt }),
          ...(resumeCheckpoint !== undefined && { resumeCheckpoint }),
          ...(gateRejection && { gateRejection }),
          ...(replySuppressionNotices.length && { replySuppressionNotices }),
          ...(shownRotationNotices.length && { rotationNotices: shownRotationNotices }),
          ...memoryReceipt,
          ...(memoryText && { memoryRecipient: row.addr }),
          ...(deferred.length && { auditorDigestIds: deferred.map(item => item.id) }),
          ...(batch.length && {
            orgEvents: batch.map(notice => notice.id), orgAppendix: 'Loom drift and fact checks\n' + summary,
          }) };
      },
      canDispatch(target) {
        const job = sessions.jobs.get(target.addr);
        return job?.row.role !== 'worker' || seats?.has(target.addr) === true;

      },
    });
    for (const check of rotationObservers) check();
    const awaitingReceipts = new Set(mail.messages.filter(message =>
      message.expectReply && message.phase === 'sending' && !message.received).map(message => message.target.addr));
    if (awaitingReceipts.size) await mail.observe(awaitingReceipts, now(), policy.delivery?.stallMs ?? uncertainWindow ?? defaultStallMs);
    reminders.refreshStalls();
    const extraction = projectMemory.tick(policy, mail.messages);
    if (memoryExtractorOptions || !policy.memory?.extractor) await extraction;
    for (const row of sessions.rows()) {
      const job = sessions.jobs.get(row.addr);
      if (job && row.endedAt === null && row.cli === 'claude') {
        await injection.refreshCompactIndex(job, sessionMemoryBinding(row, job));
      }
    }
    await reconcileHostCards();
    await checkStartupBlockers();
    await observeSessions(policy.delivery?.stallMs ?? uncertainWindow ?? defaultStallMs);
    await wakeSchedule();
    health = new Map((await watcher.poll()).map(row => [row.addr, row]));
    publishNotifications();
    await reapSessions();
    await refreshProjectHealth();
    syncObligations();
    await pushNotifications();
  }

  async function workerDigestFor(leader, messages, byId) {
    const addrs = new Set(messages.flatMap(message => [
      ...message.resultWorkers ?? [],
      ...(message.continuationMembers ?? []).map(id => byId.get(id)?.target.addr),
    ]));
    const gates = new Set(messages.map(message => byId.get(message.replyTo)?.gateId).filter(Boolean));
    const selected = workers().filter(row => row.project === leader.project && row.backend === 'headless' &&
      (addrs.has(row.addr) || gates.has(row.wave) || gates.has(sessions.jobs.get(row.addr)?.barrier)));
    const details = await Promise.all(selected.slice(-16).map(async row => {
      const view = row.endedAt === null && !isReleased(sessions.jobs.get(row.addr)) ?
        await sessions.transport.inspect(sessions.targetBinding(row)).catch(() => undefined) : undefined;
      const status = workerStatus(row, view);
      if (!status) return;
      const { state, retention, contextPercent, lastResultTag, compactions, reuse, retirementReason, handoff, firstReportCheck } = status;
      const at = now();
      const onReceipt = idleForRelease(view) && addrs.has(row.addr) && lastResultTag &&
        lastResultTag !== 'UNCONFIRMED' ?
        Math.max(0, retainMs(row) - (at - workerIdleSince(view, at, retention))) : null;
      const remaining = retention.remainingMs ?? onReceipt;
      const warm = retention.keep || retention.keepWarm ? 'kept warm' :
        remaining != null ? `warm ${Math.ceil(remaining / 1000)}s` : 'warm —';
      const context = contextPercent == null ? 'context unknown' : `context ${Math.round(contextPercent)}%`;
      const lifespan = reuse === 'same-card-only' ? `same card only (${retirementReason})` : reuse;
      let activity;
      if (addrs.has(row.addr) && !activityHistory.closed) {
        try { activity = activityHistory.summary(row); }
        catch (error) { report(`Activity summary: ${error.code ?? 'unavailable'}`); }
      }
      return [row.task, state, warm, context, lastResultTag ?? 'no result', `${compactions} compactions`, lifespan, activity,
        firstReportCheck && `baseline ${firstReportCheck.status}`, handoff && `handoff ${handoff.reason}${handoff.path ? ' · ' + handoff.path : ''}`]
        .filter(Boolean).join(' · ');
    }));
    const lines = details.filter(Boolean);
    if (selected.length > details.length) lines.push(`+${selected.length - details.length} workers in loom status`);
    return lines.length ? 'Loom Workers\n' + clip(lines.join('\n'), 1400) : undefined;
  }

  if (!deferActivation) activateDelivery();
  syncObligations();
  return {
    tick,
    activateDelivery,
    prepareUpgradeQueue(upgrade) {
      mail.protectUpgradeQueue(upgrade);
      todos.sync(mail.messages.flatMap(message => deliveryDecision(message, project)));
    },
    upgradeSessions: sessions.upgradeSessions,
    upgradeHolder: sessions.upgradeHolder,
    async reattach(expected) {
      await sessions.refresh(mail);
      const attached = await sessions.upgradeSessions();
      await backfillAdoptedRetention();
      const represented = new Set(attached.map(session => session.addr));
      for (const binding of expected) {
        if (represented.has(binding.addr)) continue;
        const endedAt = sessions.rowFor(binding.addr)?.endedAt ?? sessions.jobs.get(binding.addr)?.retention?.releasedAt;
        attached.push(endedAt == null ? { ...binding, status: 'unavailable', reason: 'Session index binding missing' } :
          { ...binding, status: 'ended', endedAt });
      }
      return attached;
    },
    async shutdown() {
      rotationAbort.abort();
      lifecycle.close();
      reminders.close();
      await delivery.close();
      stopLocalAgentState?.();
      await scheduleQueue.close();
      await projectMemory.shutdown();
      await accounts.close();
      await sessions.shutdown();
    },
    liveCaller: sessions.liveCaller, inactiveRotationCaller,
    workerMayPlanUpgrade(actor) {
      if (actor?.role !== 'worker' || actor.backend !== 'headless') return false;
      const job = sessions.jobs.get(actor.addr);
      const tier = storedWorkerTier(job);
      return tier === 'integration' || tier === 'host' && job.hostGrant &&
        grants.active(hostGrantRow(actor, job.hostGrant), job.hostGrant.id);
    },
    legacySessions: sessions.legacySessions,
    legacyPeerCaller: sessions.legacyPeerCaller,
    auditDeniedCodex: manualCodex.denied,
    async handle(command, args, caller, { external = false } = {}) {
      const callingRow = caller && sessions.rows().find(row => row.addr === caller || row.pane === caller);
      if (callingRow && inactiveRotationCaller(callingRow.addr)) {
        throw new CommandError('permission-denied', 'The session does not hold the active role');
      }
      const rpcActor = caller && sessions.liveCaller(caller);
      if (command === 'activity-history') {
        if (args.raw && !external && !seniorActivityRole(rpcActor?.role)) {
          throw new CommandError('raw-forbidden', 'Raw history requires an authenticated senior role');
        }
        if (rpcActor?.role === 'worker') throw new CommandError('forbidden', `This Loom caller is not authorized for ${command}`);
        if (typeof args.target !== 'string' || !args.target.trim()) throw new CommandError('invalid-arguments', 'Select an activity history target');
        const chatbox = args.workerChatbox === true;
        const row = chatbox ? sessions.rowFor(args.target) :
          resolveTarget(sessions.rows().filter(ownsSession), args.target);
        if (!ownsSession(row) || chatbox && row.role !== 'worker') {
          throw new CommandError('not-found', 'No matching activity session in this project');
        }
        const tools = chatbox && args.kind === 'tools';
        const options = chatbox ? { view: 'query', kind: tools ? 'tools' : 'messages', cursor: args.cursor,
          maxBytes: args.maxBytes, limit: args.limit, tail: args.tail, from: args.from, to: args.to,
          ...(row.backend === 'tui' && { since: row.startedAt, until: row.endedAt }) } : args;
        const activity = activityHistory.read(row, options, external ? { role: 'super', addr: 'external-super' } : rpcActor);
        if (tools) activity.items = activity.items.map(({ preview, ...item }) => item);
        return { addr: row.addr, activity };
      }
      if (command === 'delivery-admin') {
        if (!external && rpcActor?.role !== 'super') throw new CommandError('forbidden', 'Delivery administration requires Super');
        if (args.action === 'check') return { check: checkUpgradeQueue(project, now(), delivery.query({ status: 'queued' })) };
      }
      if (command === 'cli-alias') {
        if (!supportedAliases.includes(args.alias)) throw new CommandError('invalid-arguments', 'Unknown CLI alias');
        recordCliAlias(project, args.alias);
        return {};
      }
      if (v2.enabled() && (rpcActor || external)) v2.checkProtectedRefs();
      if (command === 'rotation-policy') {
        if (caller && (handoverRestricted(caller) || sessions.jobs.get(caller)?.claudeRecovery) &&
            !['verify', 'verify-note', 'verify-decision'].includes(args.action)) {
          throw new CommandError('permission-denied', 'The role is in read-only verification');
        }
        let verifiedRuling;
        if (args.action === 'ruling' && args.supersedes !== undefined && (rpcActor?.role === 'super' || external)) {
          const source = mail.messages.find(message => message.id === args.delivery && message.target.addr === rpcActor?.addr);
          const id = `ruling:${args.id ?? ''}`;
          const blocked = terminalBlock(source) ??
            (source.completion.rulingsVersion !== rulingsVersion(project) ? 'rulings' : undefined) ??
            (!commitSha.test(args.candidate ?? '') || args.candidate !== baseHead(project) ||
              !source.completion.body.split(/\r?\n/).includes('Candidate ' + args.candidate) ? 'revision' : undefined) ??
            (!evidenceFile(project, args.evidence) || source.completion.evidence !== args.evidence ? 'evidence' : undefined);
          if (blocked) {
            todos.sync([{ id, project, subject: args.id, owner: 'super', kind: 'decision', stage: 'state-gate',
              createdAt: now(), text: `${args.id} · ${stateGateReasons[blocked]}` }]);
            throw new CommandError('not-ready', stateGateReasons[blocked]);
          }
          verifiedRuling = id;
        }
        const result = v2.admin(external ? { ...args, project: projectAlias() } : args, rpcActor, external);
        if (verifiedRuling) todos.finish(verifiedRuling, rpcActor?.addr ?? 'user', 'verified');
        if ((external || rpcActor?.role === 'super') && ['ruling', 'rule-change'].includes(args.action)) {
          return { ...result, handoffReminder: superHandoffReminder() };
        }
        return result;
      }
      const read = ['ls', 'status', 'state', 'board', 'card-evidence', 'gate-show', 'rule-status'].includes(command) || command === 'todo' && ['list', 'show'].includes(args.action) ||
        command === 'audit-findings' && [args.id, args.category, args.evidence, args.regression].every(value => value === undefined) ||
        command === 'notifications' && ![args.take, args.complete, args.gateComplete, args.decision, args.resolveDecision].some(value => value != null && value !== false);
      const handoverWrite = !read && !['send', 'stop'].includes(command) &&
        (handoverRestricted(caller) || sessions.jobs.get(caller)?.claudeRecovery);
      if (caller && (handoverWrite || v2.restricted(caller) && !read && !(command === 'rotate' && v2.canRequest(caller)))) {
        if (manualCodexAction(command)) await manualCodex.denied(command, args, rpcActor);
        throw new CommandError('permission-denied', 'The role is in read-only verification');
      }
      if (command === 'card-evidence') return cardEvidence(args);
      if (command === 'delivery-admin') {
        const delivery = await mail.disposeDelivery(args, now(), rpcActor?.addr ?? 'super');
        reminders.refreshStalls();
        todos.sync(messageTodos(mail.messages.find(message => message.id === delivery.id)));
        return { delivery };
      }
      if (['gate-show', 'gate-pass', 'gate-reject'].includes(command)) {
        if (!gateId.test(args.gate ?? '')) throw new CommandError('invalid-arguments', 'Expected a gate ID');
        const packet = currentGate(rpcActor?.project ?? projectAlias(), args.gate) ?? currentGate(project, args.gate);
        if (!packet) throw new CommandError('not-found', 'No gate with that ID');
        const { gateId: gate, gateCandidate: candidate, gateBase: base, rulingsVersion: version } = packet;
        if (command === 'gate-show') return { gate, round: gateRound(packet), base, candidate,
          rulingsVersion: version ?? rulingsVersion(project),
          blocker: stateGateReasons[packet.gateBlockReason ?? gateReceiptBlock(project, packet, gateActor)] ?? null,
          packet: clip(gatePacketText(project, packet.gatePacket), 16 * 1024) };
        if (rpcActor?.addr !== packet.target.addr || signerBlock(project, packet, rpcActor, gateActor)) {
          throw new CommandError('permission-denied', 'An assigned independent signer is required');
        }
        if (command === 'gate-pass') {
          authorizeReview(packet, args.candidate, true);
          recordGateSignOff(packet);
          return { gate, round: gateRound(packet), candidate, verdict: gateVerdict(packet.completion.body) };
        }
        if (!validInput(args.reason) || Buffer.byteLength(args.reason) > 2048) throw new CommandError('invalid-arguments', 'Expected a rejection reason');
        if (!packet.received || !commitSha.test(candidate ?? '') || version !== rulingsVersion(project) ||
            base && base !== baseHead(project)) throw new CommandError('not-ready', 'The received candidate or rules version is stale');
        const body = `REJECT\n${args.reason.trim()}`;
        if (packet.completion?.body !== body) {
          if (packet.completion && !gateReceiptBlock(project, packet, gateActor)) {
            throw new CommandError('state-conflict', 'A disposition is already recorded for this round');
          }
          mail.updateMessage(packet, { gateBlockReason: null, completion: { at: now(), body, ...receiptFields(body),
            outcome: { kind: 'completed' }, rulingsVersion: version, evidence: packet.gatePacket, source: 'authenticated gate reject' } });
        }
        recordGateSignOff(packet);
        return { gate, round: gateRound(packet), candidate, verdict: 'REJECT' };
      }
      if (command === 'todo') {
        const { action, subject, owner, all, overdue, reason, due, kind = 'manual' } = args;
        if (args.project !== undefined && args.project !== project) throw new CommandError('forbidden', 'Choose your own project');
        if (action === 'list') return { todos: todoList({ owner, all: all === true, overdue: overdue === true }) };
        const find = id => reminders.show(id) ?? reminders.show('decision:' + id) ??
          todos.list().find(item => item.project === project && (item.id === id || item.id === 'decision:' + id));
        if (action === 'show') {
          const todo = find(subject);
          if (!todo) throw new CommandError('not-found', 'No todo with that ID');
          return { todo };
        }
        const ownReminder = rpcActor?.role === 'worker';
        if (!external && !ownReminder && !['leader', 'auditor', 'super'].includes(rpcActor?.role)) {
          throw new CommandError('forbidden', 'Only an operator or senior role may write todos');
        }
        if (action === 'add') {
          const dueMs = durationMs(due);
          if (!validInput(subject) || !Number.isSafeInteger(dueMs) || typeof owner !== 'string' ||
              !(/^(?:super|leader|auditor|user|w[1-9]\d*)$/.test(owner) || ownReminder && owner === 'worker') ||
              typeof kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(kind)) {
            throw new CommandError('invalid-arguments', 'Supply a subject, --owner ROLE and --due 2h');
          }
          if (ownReminder && owner !== 'worker') throw new CommandError('forbidden', 'Workers may schedule their own reminders');
          const dedupeKey = !ownReminder && owner === 'super' && kind === 'release-canary' ?
            canaryAlertUpgradeId(subject) : undefined;
          const existing = dedupeKey && findCanaryAlert(todoList({ owner, all: true }), dedupeKey);
          return { todo: existing ?? reminders.add({ subject, owner: ownReminder ? rpcActor.addr : owner, kind, dueMs, dedupeKey }) };
        }
        if (action !== 'done' || !validInput(reason)) throw new CommandError('invalid-arguments', 'todo done ID requires --reason TEXT');
        const item = find(subject);
        if (!item) throw new CommandError('not-found', 'No todo with that ID');
        if (ownReminder && item.owner !== rpcActor.addr) throw new CommandError('forbidden', 'Workers may close their own reminders');
        const decision = item.id === 'decision:' + item.subject;
        if (decision && !external && rpcActor?.role !== 'super') {
          throw new CommandError('forbidden', 'Only authenticated Super can resolve a project decision');
        }
        const by = rpcActor?.addr ?? 'user';
        if (item.stage === 'state-gate') {
          if (!reminders.migratedGate(item.id)) {
            throw new CommandError('not-ready', 'Supply the missing transition evidence');
          }
          if (!external && rpcActor?.role !== 'super') {
            throw new CommandError('forbidden', 'Only authenticated Super can close an orphaned migrated gate');
          }
          const packet = currentGate(project, item.subject);
          const gatePresent = mail.messages.some(message => message.gateId &&
            (message.gateId === item.subject || item.id === 'gate:' + message.id) &&
            (message.gateProject ?? project) === project && !deliveryFailed(message) &&
            !message.received && !message.completion && message.phase !== 'received' &&
            !mail.messages.some(reply => reply.replyTo === message.id && reply.received &&
              reply.from?.addr === message.target.addr && reply.target.addr === message.from?.addr));
          const packetFile = packet && !deliveryFailed(packet) && evidenceFile(project, packet.gatePacket);
          const completed = packet && notifications.list(project, false, true).some(event =>
            gateCompletion(event) && event.gate === packet.gateId &&
            (event.round == null ? event.at >= packet.createdAt : event.round >= gateRound(packet)));
          const obsolete = packet && item.id === 'gate:' + packet.id && versionedGate(packet) &&
            packet.rulingsVersion !== rulingsVersion(project) && !terminalBlock(packet);
          if (gatePresent || packetFile?.local.startsWith('.project/gates/') && !completed && !obsolete) {
            throw new CommandError('not-ready', 'Supply the missing transition evidence');
          }
          const todo = reminders.finishMigratedGate(item.id, external ? 'external-super' : by, reason.trim(), now());
          if (!todo) throw new CommandError('not-found', 'Missing archived todo');
          todos.sync([{ id: todo.id, project, kind: todo.kind, subject: todo.subject, stage: todo.stage,
            owner: todo.owner, text: todo.text, stageEnteredAt: todo.stageEnteredAt,
            close: { at: todo.resolvedAt, by: todo.resolvedBy, reason: todo.resolution } }]);
          return { todo };
        }
        if (item.stage === 'upgrade-delivery' && item.resolvedAt == null) {
          throw new CommandError('not-ready', 'Resolve this delivery with loom admin delivery');
        }
        const todo = reminders.show(item.id) ? reminders.done(item.id, reason.trim(), by) :
          todos.finish(item.id, by, reason.trim());
        if (decision) notifications.resolve(item.subject, { resolvedAt: todo.resolvedAt,
          resolvedBy: todo.resolvedBy ?? by, resolution: todo.resolution });
        return { todo };
      }
      if (rpcActor && v2.enabled() && command === 'switch') v2.ruleChange(rpcActor, 'budget');
      if (rpcActor && v2.enabled() && command === 'senior-override') v2.ruleChange(rpcActor, 'merge');
      if (command === 'pause') {
        if (!external && rpcActor?.role !== 'super') throw new CommandError('forbidden', 'Only authenticated Super can pause a project');
        if (args.clear !== true && !validInput(args.reason) || args.clear === true && args.reason !== undefined) {
          throw new CommandError('invalid-arguments', 'Supply a reason to pause, or clear the pause');
        }
        const names = new Set(sessions.rows().map(row => row.project));
        const name = rpcActor?.project ?? (names.size === 1 ? names.values().next().value : project);
        const pause = args.clear === true ? null : { at: now(), reason: args.reason.trim(), by: rpcActor?.addr ?? 'external-super' };
        idleAlarm.pause(name, pause);
        syncObligations();
        return { pause };
      }
      if (['mem', 'memory-proposals', 'memory-review', 'memory-index', 'memory-show'].includes(command)) {
        return projectMemory.handle(command, args, rpcActor?.addr);
      }
      if (command === 'spawn' || command === 'resume') {
        try {
          if (command === 'spawn') return await spawnSession(args, caller);
          const target = sessions.resolve(args.target, caller, { projectScoped: true });
          let hostTask;
          if (args.tier !== undefined) {
            if (args.tier !== 'host') throw new CommandError('invalid-arguments', 'Resume only supports --tier host');
            const job = sessions.jobs.get(target.addr);
            if (!external && rpcActor?.role !== 'super' &&
                (rpcActor?.role !== 'leader' || parentFor(target.parent) !== rpcActor.addr)) {
              throw new CommandError('forbidden', 'Leader can only restart its own Worker with a host grant');
            }
            if (!job || target.role !== 'worker') throw new CommandError('not-ready', 'Host resume requires a managed Worker');
            hostTask = cardRow(job, currentCard(target, job)).task;
            recordHostCardEnds();
          }
          quota.assert(target);
          return await sessions.resumeSession(target.addr, { ...args, hostTask, recoveryFacts: v2.repositoryFacts }, mail);
        } catch (error) {
          if (error.code === 'ccp-required') {
            const name = rpcActor?.project ?? sessions.rowFor(args.target)?.project ?? project;
            const at = now();
            const reason = error.code;
            notifications.add({ id: 'guard:' + batchDeliveryId(name, [reason, Math.floor(at / 60_000)].join(':')),
              project: name, addr: rpcActor?.addr, at, type: 'ccp-guard', reason, text: 'CCP 守卫阻止了 Claude 会话操作。' });
          }
          throw error;
        }
      }
      if (command === 'project-resume' || command === 'worker-resume') {
        const senior = command === 'project-resume';
        if (senior ? !external && rpcActor?.role !== 'super' :
            !external && !['super', 'leader', 'auditor'].includes(rpcActor?.role)) {
          throw new CommandError('forbidden', '当前角色不能执行这一层恢复');
        }
        const liveStatus = await this.handle('status', {}, caller, { external });
        const report = await recoverProject(project, { liveStatus });
        const expected = new Set(report.sessions.map(row => row.addr));
        const factsFor = lifecycleWorkerFacts();
        const rows = sessions.rows().filter(row => ownsSession(row) && expected.has(row.addr) && sessions.jobs.has(row.addr) &&
          (senior ? ['leader', 'auditor'].includes(row.role) : row.role === 'worker' && factsFor(row, sessions.jobs.get(row.addr)).cardUnfinished &&
            (external || rpcActor.role === 'super' || parentFor(row.parent) === rpcActor.addr)) &&
          (args.target === undefined || args.target === row.addr || args.target === row.task));
        return { recovery: await lifecycle.recover(rows, senior ? 'senior' : 'worker') };
      }
      if (command === 'recover') {
        const liveStatus = await this.handle('status', {}, caller, { external });
        return recoverProject(project, { liveStatus, all: args.all === true });
      }
      if (command === 'accounts-refresh') {
        const job = rpcActor?.role === 'worker' && sessions.jobs.get(rpcActor.addr);
        if ((sessionOptions?.capabilities || caller) && !external && rpcActor?.role !== 'super' &&
            !(job?.hostGrant && grants.active(hostGrantRow(rpcActor, job.hostGrant), job.hostGrant.id))) {
          throw new CommandError('forbidden', 'Account refresh requires authenticated Super or a Worker with an active host grant');
        }
        const providers = parseAccountClis(args?.providers ?? args?.clis);
        const refreshed = await accounts.refresh({ providers, force: !(args?.auto === true || args?.force === false) });
        refreshQuota(accountSettings(project));
        return refreshed;
      }
      if (command === 'accounts-switch-agy') {
        if (!external && rpcActor?.role !== 'super') throw new CommandError('forbidden', '切换 agy 账号需要 Super 授权');
        return accounts.mutate(() => agySwitch.start(args.accountRef));
      }
      if (manualCodexAction(command)) {
        const result = await accounts.mutate(() => manualCodex.handle(command, args, external ? { role: 'super', external: true } : rpcActor));
        const previous = codexBinding;
        codexBinding = await codexAccountBinding(accountOptions.env ?? process.env, accountOptions).catch(() => codexBinding);
        if (previous.accountRef !== codexBinding.accountRef) {
          for (const row of sessions.rows()) {
            const job = sessions.jobs.get(row.addr);
            if (!job || sessions.sessionCodexHome(row) !== codexBinding.configDir) continue;
            delete job.boundAccount;
            accounts.clearHealth(row.addr);
            sessions.persistJob(job);
          }
        }
        return result;
      }
      if (command === 'grant') {
        const spec = hostGrantSpec(args);
        const { request: requestOnly, ...desired } = spec;
        const names = new Set(sessions.rows().map(row => row.project));
        const name = rpcActor?.project ?? (names.size === 1 ? names.values().next().value : project);
        const role = external ? 'super' : rpcActor?.role;
        if (!canGrantHost(spec, role)) throw new CommandError('forbidden', 'This role cannot issue or request the specified host grant');
        const selfSignedByRole = role === 'super' ? undefined : role;
        if (selfSignedByRole && liveRole(name, selfSignedByRole)?.addr !== rpcActor.addr) {
          throw new CommandError('forbidden', `Use the live authenticated ${selfSignedByRole} session to request or self-sign a host grant`);
        }
        if (!requestOnly && spec.kind === undefined) {
          if (spec.standing) {
            const grant = grants.standing(spec, rpcActor?.addr ?? 'external-super');
            todos.sync(hostRenewalTodos());
            return { grant };
          }
          if (spec.revoke !== undefined) {
            const revoked = grants.revoke(spec, rpcActor?.addr ?? 'external-super');
            todos.sync(hostRenewalTodos());
            await reconcileHostCards();
            return { revoked };
          }
          recordHostCardEnds();
          const grant = grants.grant(name, { ...desired, selfSignedByRole }, rpcActor?.addr ?? 'external-super');
          if (!selfSignedByRole) todos.sync(todoSources());
          return { grant, warning: hostGrantWarning(grant), ...(!selfSignedByRole && { handoffReminder: superHandoffReminder() }) };
        }
        if (spec.kind !== undefined) {
          recordHostCardEnds();
          const result = grants.selfSign(name, spec, rpcActor.addr);
          todos.sync(hostRenewalTodos());
          return result.grant ? { ...result, warning: hostGrantWarning(result.grant) } : result;
        }
        desired.write = hostWritePaths(project, desired.write);
        const id = randomUUID();
        notifications.add({ id, type: 'needs-decision', kind: 'worker-tier-request', project: name, at: now(),
          addr: rpcActor.addr, workerTierRequest: desired, requestOriginVerified: true,
          text: `请求 host${spec.unconfined ? ' (unconfined)' : ''} 权限 · ${spec.wave ? 'wave' : 'task'} ${spec.target} · ${spec.reason} · ${spec.uses} 次` +
            (spec.ttlMs ? ` · TTL ${spec.ttlMs / 1000}s` : '') +
            (spec.write.length ? ` · 写入路径 ${desired.write.join(', ')}` : '') + ` · ${hostGrantWarning(spec)}` });
        todos.sync(todoSources());
        return { requested: desired, notificationId: id };
      }
      if (command === 'worker-handoff' && args.target !== undefined) return seniorWorkerHandoff(args, caller, external);
      if (command === 'worker-check' || command === 'worker-handoff') {
        const actor = caller && sessions.rows().find(row => row.addr === caller || row.pane === caller);
        const job = actor && sessions.jobs.get(actor.addr);
        if (actor?.role !== 'worker' || actor.endedAt !== null || !job || isReleased(job)) {
          throw new CommandError('invalid-arguments', 'This command requires the current live Worker');
        }
        if (command === 'worker-check') {
          await mail.observe(new Set([actor.addr]), now());
          const resume = deliveries(actor.addr).findLast(message => message.workerResume &&
            message.attemptAt && !message.completion && !deliveryFailed(message));
          if (resume) {
            const actual = await workerCheckpoint(project, actor, job.card ?? resume.text).catch(() => null);
            const mismatches = actual && resume.resumeCheckpoint ? workerCheckpointMismatch(resume.resumeCheckpoint, actual) :
              ['checkout-or-rulings-unavailable'];
            if (mismatches.length) throw new CommandError('worker-first-report-mismatch',
              `Stop work and report BLOCKED. Resume baseline mismatch: ${mismatches.join(', ')}`);
            return { firstReportCheck: { status: 'verified', source: 'resume', deliveryId: resume.id, actual } };
          }
          const check = await sessions.verifyWorkerStart(job, now(), 'worker');
          if (check?.status === 'mismatch') {
            throw new CommandError('worker-first-report-mismatch', `Stop work and report BLOCKED. Mismatch: ${check.mismatches.join(', ')}`);
          }
          return { firstReportCheck: check ?? { status: 'unavailable' } };
        }
        const { wip, passed, pending } = args;
        if (![wip, passed, pending].every(value => validInput(value) && Buffer.byteLength(value) <= 2048)) {
          throw new CommandError('invalid-arguments', 'Provide WIP, passed and remaining acceptance checks of up to 2048 bytes each');
        }
        const view = await sessions.transport.inspect(sessions.targetBinding(actor));
        const finding = incidentFinding(actor, job);
        const reason = finding?.kind || handoffReason(contextFor(actor, view), workerHandoffLimits(policy));
        if (!reason) throw new CommandError('not-ready', 'Worker has not reached its mid-card handoff limit');
        return { handoff: await publishWorkerHandoff(actor, job, reason, { acceptance: { wip, passed, pending }, evidence: finding?.evidence }) };
      }
      if (command === 'rule-status') {
        if (args.role !== undefined && !['super', 'leader', 'auditor', 'worker'].includes(args.role)) {
          throw new CommandError('invalid-arguments', 'Choose super, leader, auditor or worker');
        }
        const rows = sessions.rows().filter(row => row.endedAt === null && (!args.role || row.role === args.role));
        const version = rulingsVersion(project);
        const ledgerReceipts = new Map(mail.messages.filter(message => !terminalBlock(message) && message.completion.rulingsVersion)
          .map(message => [message.target.addr, message.completion.rulingsVersion]));
        return {
          sessions: rows.flatMap(row => {
            const rules = ruleStatus(row);
            return rules ? [{ addr: row.addr, role: row.role, rules }] : [];
          }),
          rulingsVersion: version,
          roles: rows.filter(row => row.project === project).map(({ addr, role }) => {
            const acknowledged = ledgerReceipts.get(addr);
            return { addr, role, rulingsVersion: acknowledged ?? null,
              state: !acknowledged ? 'unknown' : acknowledged === version ? 'sent' : 'stale' };
          }),
        };
      }
      if (command === 'session-memory') return { memory: await sessions.sessionMemory() };
      if (command === 'rotate') {
        if (!roleRotationTarget(args)) return rotation.request(args, caller, external);
        if (!(external || rpcActor?.role === 'super') || rpcActor && !ownsSession(rpcActor) ||
            args.project !== undefined && args.project !== project) {
          throw new CommandError('invalid-arguments', 'Only Super may rotate a named role in this project');
        }
        const row = sessions.resolve(args.target, caller, { projectScoped: true });
        if (!sessions.lifecycleAttached(row) || !row.sessionId) {
          throw new CommandError('not-ready', 'Choose an attached role in this project with a verified native session');
        }
        if (v2.enabled()) return rotation.request(args, caller, external, witnessedRotationNote(row));
        const result = await lifecycle.rotateRole(row);
        const successor = result.launchId && rotationRow(result);
        if (result.action === 'rotated') {
          notifications.add({ id: 'role-rotation:' + result.planId, project, at: now(), addr: successor.addr,
            type: row.role + '-rotation-completed', text: `Loom ${row.role} 换班完成：${successor.addr}。`, logOnly: true });
        }
        return { rotation: { ...result, role: row.role, ...(successor && { addr: successor.addr }) } };
      }
      if (command === 'layout-up') {
        if (!sessionOptions?.layout) throw new CommandError('not-ready', 'Herdr layout is unavailable');
        return { layout: await sessionOptions.layout.ensure(true) };
      }
      if (command === 'layout-adopt') return { layout: await sessions.adoptLayout(args) };
      if (command === 'board') {
        const rows = sessions.rows();
        const events = notifications.list(undefined, false, true);
        const names = new Set(rows.map(row => row.project));
        if (!names.size) names.add(project);
        const rolesByAddr = new Map(rows.map(row => [row.addr, row.role]));
        const roleFor = addr => rolesByAddr.get(addr);
        const pending = deliveryAttention();
        const sessionFields = row => {
          const { addr, cli, model, sessionId, cwd, transcriptPath, startedAt } = row;
          return { addr, cli, model, sessionId, cwd, transcriptPath, startedAt,
            ...(agentView(row, pending) ?? { state: observations.get(addr)?.state ?? 'starting' }) };
        };
        const roles = rosterRows(project, rows).filter(row => row.endedAt === null && ['super', 'leader', 'auditor'].includes(row.role)).map(row => ({
          ...sessionFields(row), role: row.role, backend: row.backend, rules: ruleStatus(row),
          ...contextBoard(budget.context(row.addr), observations.get(row.addr)?.context),
          compactions: budget.context(row.addr)?.compactions ?? observations.get(row.addr)?.compactions,
          ...(row.role === 'auditor' && budget.context(row.addr)?.callsPerTurn != null && { callsPerTurn: budget.context(row.addr).callsPerTurn }),
          ...(observations.get(row.addr)?.rotationDue && { rotationDue: true }),
          activityAt: observations.get(row.addr)?.activityAt ?? row.startedAt,
          awaitingUser: observations.get(row.addr)?.awaitingUser,
          awaitingHandover: Boolean(sessions.jobs.get(row.addr)?.handoverAck && !sessions.jobs.get(row.addr)?.handoverBound),
        }));
        const workers = workerBoard(rows, mail.messages, sessions.jobs, observations, sessionFields).map(entry => {
          const job = sessions.jobs.get(entry.addr);
          const worker = { ...entry, rules: ruleStatus(sessions.rowFor(entry.addr)), workerTier: storedWorkerTier(job), ...(storedHostUnconfined(job) && { unconfined: true }) };
          const details = workerStatus(sessions.rowFor(worker.addr));
          return details ? { ...worker, ...details, state: worker.state,
            releasedAt: details.retention.releasedAt ?? worker.releasedAt } : worker;
        });
        const gates = gateBoard(mail.messages, events, roleFor, packet => packet.gateBlockReason ??
          (versionedGate(packet) ? gateReceiptBlock(project, packet, gateActor) : undefined));
        const delivery = deliveryBoard(mail.messages, observations, now());
        return {
          layout: readLayout(project),
          scheduleQueue: scheduleQueue.list(),
          todos: todoList({ all: true }),
          health: idleHealth(),
          accounts: accounts.view(),
          roles, workers, releaseTimeoutCount: workers.filter(worker => worker.releaseTimedOut).length, delivery, gates,
          attention: attentionBoard(delivery, roles, workers, gates, events, roleFor),
          notifications: notificationBoard(events, roleFor),
          workerMetrics: metrics(rows),
          memory: await sessions.sessionMemory(),
          pyramids: [...names].flatMap(name => {
            const sample = budget.pyramid(name);
            return sample ? [{ project: name, ...sample }] : [];
          }),
          release: { id: releaseId(), root: releaseRoot, active: activeRelease(project)?.current?.root, cli: managedCliPath(project),
            warnings: rows.filter(row => row.endedAt === null).flatMap(row =>
              sessions.pathWarnings(row).map(warning => ({ role: row.role, ...warning }))) },
        };
      }
      if (command === 'senior-override') {
        const rows = sessions.rows();
        const actor = caller && rows.find(row => row.addr === caller || row.pane === caller);
        const { command: toolCommand, retryId, reason, file, lines, workdir } = args;
        const validCommand = validInput(toolCommand) && toolCommand.length <= 16_000;
        const hasCommand = retryId === undefined ? validCommand :
          (toolCommand === undefined || validCommand) && typeof retryId === 'string' && denialIdPattern.test(retryId);
        if (!actor || !senior(actor) || actor.endedAt !== null || !sessions.jobs.has(actor.addr) || !hasCommand ||
            workdir !== undefined && !validInput(workdir)) {
          throw new CommandError('invalid-arguments', 'Use a live Leader or Auditor session and supply a command with any denial ID.');
        }
        const at = now();
        const gate = notifications.list(actor.project, false, true).findLast(gateBoundary);
        const since = gate?.at ?? -Infinity;
        const workerUnavailable = at - (failedWorkerLaunches.get(actor.project) ?? -Infinity) < 600_000 ||
          rows.some(row => row.role === 'worker' && row.project === actor.project && row.startedAt >= since &&
            (sessions.jobs.get(row.addr)?.exit?.code > 0 || ['silent-hang', 'auth-expired', 'quota-wait'].includes(progress.get(row.addr)?.health?.status))) ||
          stalledDeliveries(mail.messages, at).some(delivery => sessions.rowFor(delivery.target)?.project === actor.project);
        const permit = authorizeSeniorTool(project, actor, { command: toolCommand, retryId, reason, file, lines, workdir, workerUnavailable, since, at });
        if (permit.category) {
          const count = rows.filter(row => row.role === actor.role && row.project === actor.project).flatMap(row => seniorToolEvents(project, row.addr))
            .filter(event => event.type === 'senior-override' && event.at >= since).length;
          if (count > 3) notifications.add({ id: `senior-override-budget:${batchDeliveryId(actor.project, actor.role + (gate?.id ?? ''))}`,
            type: 'senior-override-budget', project: actor.project, addr: actor.addr, role: actor.role, gate: gate?.gate, at,
            text: `${actor.role} 在本门禁重试重型工具 ${count} 次。请检查分工或卡片设计。` });
        }
        return permit;
      }
      if (command === 'switch') {
        const { role, to } = args;
        if (!['leader', 'auditor', 'worker'].includes(role) || !validInput(to)) {
          throw new CommandError('invalid-arguments', 'Switch requires leader, auditor or worker and a profile');
        }
        if (role === 'worker') {
          const { selected, fastRequested, warnings } = setWorkerProfile(project, to);
          const actor = sessions.rows().find(row => row.addr === caller || row.pane === caller);
          const names = new Set(sessions.rows().map(row => row.project));
          notifyProfile(actor?.project ?? (names.size === 1 ? names.values().next().value : project), actor?.addr, warnings);
          return { role, selected, ...(fastRequested !== undefined && { fastRequested }), warnings };
        }
        const old = sessions.resolve(role, caller, { projectScoped: true });
        return spawnSession({ role, cwd: old.cwd, 'handover-from': old.addr, profileChoice: to, defaultMode: old.backend,
          prompt: '## Do now\n- Reconcile the in-flight work with the current repository and identify the next card to advance.' }, caller);
      }
      if (['notifications', 'gate-pack', 'escalate', 'audit-findings'].includes(command)) {
        const rows = sessions.rows();
        const names = new Set(rows.map(row => row.project));
        const actor = caller && rows.find(row => row.addr === caller || row.pane === caller);
        const name = args.project !== undefined && args.project !== project ? args.project :
          actor?.project ?? (names.size <= 1 ? (names.values().next().value ?? project) : args.project);
        if (actor && name !== actor.project) throw new CommandError('forbidden', 'Choose your own project');
        if (command === 'audit-findings') {
          if (!name || !names.has(name) && name !== project) {
            throw new CommandError('invalid-arguments', 'Select one Loom project for audit findings');
          }
          return recordAuditFinding(project, name, actor, args, notifications, now);
        }
        const gateWriter = name && (names.has(name) || name === project) && (external ||
          ['leader', 'super'].includes(actor?.role) && actor.endedAt === null && actor.project === name);
        if (command === 'notifications' && args.resolveDecision !== undefined) {
          if (!external && rpcActor?.role !== 'super') throw new CommandError('forbidden', 'Only authenticated Super can resolve a decision');
          if (!name || !validInput(args.reason) || !validInput(args.resolveDecision)) {
            throw new CommandError('invalid-arguments', 'Provide a decision ID and resolution reason');
          }
          const event = notifications.list(name, false, true).find(event => event.id === args.resolveDecision &&
            event.type === 'needs-decision' && !event.logOnly && !event.auditor);
          if (!event) throw new CommandError('not-found', 'No Super decision with that ID in this project');
          if (event.resolvedAt == null) recordDecision(event, now(), rpcActor?.addr ?? 'external-super', args.reason.trim());
          return { decision: notifications.list(name, false, true).find(item => item.id === event.id) };
        }
        if (command !== 'notifications') {
          const escalation = command === 'escalate';
          if (!gateWriter || typeof args.gate !== 'string' || !gateId.test(args.gate) ||
              args.round !== undefined && (!Number.isSafeInteger(args.round) || args.round < 1) ||
              args.reuse !== undefined && typeof args.reuse !== 'boolean' ||
              ['base', 'candidate', 'question'].some(key => args[key] !== undefined && (args.reuse || !validInput(args[key])))) {
            throw new CommandError('invalid-arguments', 'A Leader or Super must supply a gate ID in this project');
          }
          if (escalation && (actor?.role !== 'leader' || !redReasons.has(args.reason) ||
              !validInput(args.evidence) || Buffer.byteLength(args.evidence) > 2048)) {
            throw new CommandError('invalid-arguments', 'Escalation requires the live Leader, a red reason and up to 2048 bytes of evidence');
          }
          const { gate } = args;
          const rounds = mail.messages.filter(message => matchesGate(message, name, gate));
          const latest = Math.max(0, ...rounds.map(gateRound));
          const round = args.round ?? (args.reuse || escalation && latest ? latest : latest + 1);
          const existing = rounds.find(message => gateRound(message) === round);
          if (args.reuse && !existing) throw new CommandError('not-found', `No saved packet for ${gate} round ${round || '(latest)'}`);
          if (existing && !args.reuse && !escalation) {
            throw new CommandError('gate-round-exists', `Gate ${gate} round ${round} already exists. Use --reuse or pack a new round.`);
          }
          const id = existing?.id ?? packetDeliveryId(name, gate, round);
          const red = escalation && { id: `red:${batchDeliveryId(id, `${args.reason}\0${args.evidence}`)}`,
            gate, round, project: name, addr: actor.addr, at: now(), type: 'red-escalation', reason: args.reason,
            text: args.evidence, evidencePath: replyForDelivery(project, args.evidence, 0).split(' ')[1], logOnly: true };
          if (existing) {
            if (red) notifications.add(red);
            return { gate, round, reused: true, path: existing.gatePacket, ...(existing.gateFullPath && { fullPath: existing.gateFullPath }),
              ...(red && { wakeQueued: false, evidencePath: red.evidencePath }), ...receiptFor(existing) };
          }
          const version = rulingsVersion(project);
          const priorReview = rounds.sort((a, b) => gateRound(a) - gateRound(b)).at(-1);
          const conflicts = [...(priorReview?.gateReview?.conflicts ?? [])];
          const assignment = Boolean(args.reviewer || args.conflict);
          if (assignment && (!(rpcActor?.role === 'super') || !evidenceFile(project, args.evidence))) {
            throw new CommandError('permission-denied', 'Super must provide evidence for an independent assignment');
          }
          if (args.conflict) {
            const conflicted = sessions.resolve(args.conflict, caller);
            if (conflicted.project !== name) throw new CommandError('forbidden', 'Choose a signer in this project');
            if (!conflicts.some(item => item.addr === conflicted.addr)) conflicts.push({ addr: conflicted.addr,
              reason: 'declared conflict', evidence: args.evidence });
          }
          const auditor = args.reviewer ? sessions.resolve(args.reviewer, caller) : liveRole(name, 'auditor');
          if (!auditor || auditor.project !== name || auditor.endedAt !== null ||
              !['super', 'auditor'].includes(auditor.role)) throw new CommandError('not-ready', 'No eligible live signer in this project');
          const members = rows.filter(row => row.project === name && row.role === 'worker' &&
            (row.wave === gate || sessions.jobs.get(row.addr)?.barrier === gate));
          const decisions = notifications.list(name).filter(event => event.type === 'needs-decision' &&
            (event.gate === gate || members.some(row => row.addr === event.addr)));
          const workerAddrs = new Set(members.filter(row => row.role === 'worker').map(row => row.addr));
          const boundary = notifications.list(name, false, true)
            .findLast(auditorBudgetBoundary)?.at ?? 0;
          const signals = leaderSignals(name).filter(notice => workerAddrs.has(notice.addr) ||
            notice.type === 'auditor-budget-exceeded' && notice.at >= boundary);
          const reassigning = assignment && priorReview?.gateCandidate;
          if (reassigning && (args.question !== undefined || args.candidate !== undefined && args.candidate !== priorReview.gateCandidate ||
              args.base !== undefined && args.base !== priorReview.gateBase)) {
            throw new CommandError('invalid-arguments', 'An independent assignment must retain the prepared candidate and scope');
          }
          const prepared = reassigning ? { candidate: priorReview.gateCandidate, base: priorReview.gateBase ?? undefined,
            question: priorReview.gateQuestion } : {};
          const { path, fullPath, candidate, base } = saveGatePacket(project, { ...args, ...prepared, id, round }, { members,
            decisions, signalSummary: noticeLines(signals), signalCount: signals.length, red,
            memoryProposals: name === project ? await projectMemory.gateText(auditor) : '' });
          const gateReview = (assignment || conflicts.length) && { conflicts,
            ...(args.reviewer && { assignment: { by: rpcActor.addr, to: auditor.addr, project: name, gate, round, candidate,
              rulingsVersion: version, evidence: args.evidence } }) };
          const request = red ? `Loom red escalation (${red.reason}). Read gate packet ${path}` : `Read gate packet ${path}`;
          const from = reassigning && priorReview.from || actor && sessions.targetBinding(actor);
          const delivery = saved(sessions.targetBinding(auditor), request +
            (v2.enabled() && !red ? `\n在门禁原件内记录人工抽查结果、权限拒绝和投递 ID ${id}。` : ''), {
            id, gatePacket: path, gateId: gate, gateProject: name, gateRound: round,
            gateCandidate: candidate, gateBase: base, rulingsVersion: version,
            ...((prepared.question ?? args.question) && { gateQuestion: prepared.question ?? args.question }),
            ...(gateReview && { gateReview }), ...(v2.enabled() && { gatePaths: members.flatMap(member => [...plannedCardPaths(sessions.jobs.get(member.addr)?.prompt ?? '')]) }),
            ...(fullPath && { gateFullPath: fullPath }),
            ...(red && { redEscalation: red.reason }),
            ...(from && { from, expectReply: true }),
          });
          if (red) notifications.add(red);
          v2.recordDecision(actor, 'gate-packet', id, gate);
          return { gate, round, path, ...(fullPath && { fullPath }),
            ...(red && { wakeQueued: true, evidencePath: red.evidencePath }), ...receiptFor(delivery) };
        }
        if (args.take && actor && actor.role !== 'super') {
          throw new CommandError('invalid-arguments', 'Only the Super takes project notifications');
        }
        if (args.complete !== undefined || args.phase !== undefined) {
          if (!name || !names.has(name) && name !== project || !validInput(args.complete) ||
              args.phase !== undefined && (typeof args.phase !== 'string' || !gateId.test(args.phase))) {
            throw new CommandError('invalid-arguments', 'Completion requires a project, summary and a valid phase ID if supplied');
          }
          const { phase } = args;
          const history = notifications.list(name, false, true);
          const completing = phase === undefined ? new Set(history.filter(event => event.type === 'audit-finding')
            .map(event => event.phase)) : [phase];
          for (const phase of completing) requireAuditRegressions(history, phase);
          const sameSummary = phase === undefined && history.findLast(event => event.type === 'project-completed' &&
            event.phase === undefined && event.text === args.complete);
          const newerSessions = sameSummary ? index.query({ project: name }).filter(row => row.startedAt > sameSummary.at) : [];
          const pushedAt = sameSummary?.pushRoute && sameSummary.pushRoute !== 'log' ? sameSummary.pushedAt : undefined;
          // A Super that was already present when the receipt was delivered may be its recipient.
          const reopened = newerSessions.some(row => row.role !== 'super' || row.startedAt > (pushedAt ?? Infinity));
          const id = phase !== undefined ? 'completed-phase:' + batchDeliveryId(name, phase) :
            sameSummary && !reopened ? sameSummary.id : 'completed:' + batchDeliveryId(name, reopened ?
              `${args.complete}\0${sameSummary.id}` : args.complete);
          const prior = history.find(event => event.id === id);
          if (prior && prior.text !== args.complete) {
            throw new CommandError('id-conflict', `Phase ${phase} already has a different completion (${id})`);
          }
          notifications.add({ id, project: name, at: now(), type: 'project-completed',
            ...(phase !== undefined && { phase }), ...(actor && { addr: actor.addr }), text: args.complete });
          if (phase === undefined && name === project && (reopened || newerSessions.length === 0)) activityHistory.close();
          notifications.retryLoggedCompletion(id);
          if (!prior?.pushRoute || prior.pushRoute === 'log') await pushNotifications();
          const completion = notifications.list(name, false, true).find(event => event.id === id);
          if (!completion.pushRoute || completion.pushRoute === 'log') {
            const reason = desktop ? 'no managed Super and desktop notification failed or is throttled' : 'no managed Super or desktop notification route';
            throw new CommandError('notification-pending', `Completion ${id} is persisted at .project/loomd/notifications.json but has not been pushed: ${reason}`);
          }
          return { completion };
        }
        if (args.gateComplete !== undefined) {
          if (!gateWriter || typeof args.gateComplete !== 'string' || !gateId.test(args.gateComplete)) {
            throw new CommandError('invalid-arguments', 'A Leader or Super must supply a completed gate ID in this project');
          }
          const gate = args.gateComplete;
          requireAuditRegressions(notifications.list(name, false, true), gate);
          const packet = currentGate(name, gate);
          if (args.candidate !== undefined && !v2.enabled()) throw new CommandError('invalid-arguments', '--candidate requires rotation v2');
          if (packet || args.candidate !== undefined) authorizeReview(packet, args.candidate);
          if (args.candidate !== undefined) {
            recordGateSignOff(packet);
            v2.authorizeGate(name, gate, args.candidate, { base: packet.gateBase, round: gateRound(packet),
              rulingsVersion: packet.rulingsVersion, delivery: packet.id });
            v2.recordDecision(actor, 'gate-authorization', packet.id, `${gate} ${args.candidate}`);
            return { gate, candidate: args.candidate, authorized: true };
          }
          const completions = notifications.list(name, false, true).filter(event => gateCompletion(event) && event.gate === gate);
          if (!completions.some(event => !packet || (event.round == null ? event.at >= packet.createdAt : event.round === gateRound(packet)))) {
            const gateNoticeId = 'gate:' + batchDeliveryId(name, gate);
            const id = completions.some(event => event.id === gateNoticeId) ? `${gateNoticeId}:${gateRound(packet)}` : gateNoticeId;
            const currentPolicy = policyForTick();
            const scoped = rows.filter(row => row.project === name);
            const auditor = liveRole(name, 'auditor');
            await budget.check(name, scoped, currentPolicy, { completeGate: gate, auditor });
            notifications.add({ id, gate, project: name, at: now(), type: 'gate-completed',
              ...(packet && { round: gateRound(packet) }), ...(actor && { addr: actor.addr }), logOnly: true, text: `门禁 ${gate} 已完成。` });
            v2.recordDecision(actor, 'gate-complete', id, gate);
            await budget.check(name, scoped, currentPolicy, { gateRecorded: true, safe: rotationBoundary(name, scoped),
              leader: liveRole(name, 'leader'), auditor });
          }
        }
        if (args.decision !== undefined || args.auditEscalation !== undefined || args.kind !== undefined) {
          const plain = args.kind === 'decision';
          if (!name || !names.has(name) && name !== project || !validInput(args.decision) || actor?.role === 'worker' ||
              (args.kind !== undefined && (!plain || args.auditEscalation !== undefined)) ||
              (!plain && actor?.role === 'auditor' || args.auditEscalation !== undefined) &&
              (actor?.role !== 'auditor' || !auditEscalations.has(args.auditEscalation))) {
            throw new CommandError('invalid-arguments', 'A decision summary is required. Auditor must use --kind decision or an allowed --audit-escalation reason');
          }
          notifications.add({ id: randomUUID(), project: name, at: now(), type: 'needs-decision', text: args.decision,
            ...(plain && { kind: 'decision' }), addr: actor?.addr, reason: args.auditEscalation });
        }
        if (args.gateComplete !== undefined || args.decision !== undefined) todos.sync(todoSources());
        const listed = notifications.list(name, args.take === true, args.history === true);
        const tookDecision = args.take === true && listed.some(event => event.type === 'needs-decision');
        return { notifications: listed, ...(tookDecision && { handoffReminder: superHandoffReminder() }) };
      }
      if (command === 'status' || command === 'ls') {
        const rows = command === 'status' && args.summary === true && !args.all ? index.query({ endedAt: null }) : sessions.rows();
        const pending = deliveryAttention();
        const live = await Promise.all(rows.filter(row => row.endedAt === null).map(async row => {
          const agent = command === 'status' ? agentView(row, pending) : undefined;
          const { snapshot, userPrompt } = agent ? { userPrompt: agentPrompt(agent) } : await inspectSession(row);
          const incident = health.get(row.addr);
          const observed = progress.get(row.addr);
          const liveness = observed?.health;
          const pathWarnings = sessions.pathWarnings(row);
          const runtimeState = agent?.state ?? userPrompt?.kind ?? liveness?.status ?? reportedState(snapshot, incident);
          const worker = agent && args.summary === true ? { retention: retentionFor(row) } : workerStatus(row, snapshot);
          const job = sessions.jobs.get(row.addr);
          return { addr: row.addr, state: runtimeState, rules: ruleStatus(row),
            ...(row.role === 'worker' && { workerTier: storedWorkerTier(job), ...(storedHostUnconfined(job) && { unconfined: true }) }),
            ...(sessions.jobs.has(row.addr) && { memoryIsolation: memoryIsolationCoverage(row.cli) }),
            lastProgressAt: observed?.lastProgressAt ?? row.startedAt, ...(liveness && { liveness }),
            ...(worker && { ...worker, runtimeState }),
            ...(agent && agent),
            ...((senior(row) || row.role === 'super') && { compactions: observations.get(row.addr)?.compactions ?? 0,
              ...(observations.get(row.addr)?.rotationDue && { rotationDue: true }) }),
            ...(pathWarnings.length && { pathWarnings }),
            ...(userPrompt && { userPrompt }), ...(snapshot?.hookGap && { hookGap: snapshot.hookGap }) };
        }));
        const all = command === 'ls' || args.all === true;
        const closedWorkers = all ? rows.flatMap(row => {
          if (row.endedAt == null) return [];
          const status = workerStatus(row);
          const job = sessions.jobs.get(row.addr);
          return status ? [{ addr: row.addr,
            ...(row.role === 'worker' && { workerTier: storedWorkerTier(job), ...(storedHostUnconfined(job) && { unconfined: true }) }),
            ...status }] : [];
        }) : [];
        if (command === 'status') {
          const reminderSummary = args.summary === true ? reminders.summarize() : undefined;
          const snapshot = { sessions: [...live, ...closedWorkers],
            todos: reminderSummary?.items ?? todoList({ all }),
            ...(reminderSummary && { todoCount: reminderSummary.count, overdueTodoCount: reminderSummary.overdue }),
            health: idleHealth(), releaseTimeoutCount: live.filter(row => row.retention?.releaseTimedOut).length };
          if (args.summary === true) return { ...snapshot, pid: process.pid, release: releaseId() };
          return { ...snapshot, aliasUsage: cliAliasUsage(project), standingHostGrants: grants.standingStatus(),
            workerMetrics: metrics(rows), scheduleQueue: scheduleQueue.list(),
            ...(v2.enabled() && { rotationPolicy: [...new Set(rows.filter(row => row.endedAt === null).map(row => row.project))]
              .map(name => v2.snapshot(name)) }),
            memory: await sessions.sessionMemory(), exits: rows.flatMap(row => {
              const exit = sessions.jobs.get(row.addr)?.exit;
              return row.endedAt !== null && exit && !sessions.successorOf(row.addr) ? [{ addr: row.addr, role: row.role, ...exit }] : [];
            }) };
        }
        return { ...pendingWork(mail.messages, undefined, parentFor, targetEnded),
          workers: [...live.filter(row => row.retention), ...closedWorkers].map(({ addr, state, retention, contextPercent, lastResultTag,
            compactions, reuse, retirementReason, handoff, firstReportCheck }) =>
            ({ addr, state, retention, contextPercent, lastResultTag, compactions, reuse, retirementReason, handoff, firstReportCheck })),
          awaitingUser: live.flatMap(row => row.userPrompt ? [{ addr: row.addr, ...row.userPrompt }] : []) };
      }
      const toSuper = command === 'send' && args.target === 'super';
      if (command === 'send' && args.id !== undefined) {
        const entry = notifications.list(undefined, false, true).find(event => event.id === 'super-inbox:' + args.id);
        if (entry) {
          if (!toSuper) throw new CommandError('id-conflict', 'Delivery ID is already bound to a different request');
          return recordSuperInbox(args, rpcActor, entry);
        }
      }
      let row;
      try { row = sessions.resolve(args.target, caller, { projectScoped: command !== 'state',
        latestTask: ['send', 'keep', 'assign', 'release'].includes(command) }); }
      catch (error) {
        if (toSuper && error.code === 'not-found') return recordSuperInbox(args, rpcActor);
        throw error;
      }
      if (['assign', 'keep', 'release'].includes(command)) {
        const job = sessions.jobs.get(row.addr);
        const actor = caller && sessions.rows().find(item => item.addr === caller || item.pane === caller);
        if (!job || row.role !== 'worker' || row.backend === 'tui' && command !== 'keep' ||
            caller && (!actor || actor.endedAt !== null ||
               actor.role !== 'super' && (actor.role !== 'leader' || parentFor(row.parent) !== actor.addr))) {
          throw new CommandError('invalid-arguments', 'Expected a worker in the Leader’s project');
        }
        sessions.requireLive(row);
        if (command === 'keep') {
          sessions.setRetention(job, { keep: args.keep !== false, ...(args.keep === false && { keepWarm: undefined }) });
          return { addr: row.addr, retention: retentionFor(row) };
        }
        if (command === 'assign') {
          quota.assert(row, job);
          if (!validDispatchReason(args.reason)) throw new CommandError('invalid-arguments', 'Expected a one-line dispatch reason');
          const dispatch = isReleased(job) ? 'revived' : 'continued';
          const dispatchReason = args.reason ?? (dispatch === 'revived' ? 'reuse task context' : 'continue in live context');
          return { session: await resumeWorker(row), dispatch, dispatchReason, retention: retentionFor(row) };
        }
        if (!isReleased(job)) {
          const at = now();
          await mail.observe(releaseConditions(mail.messages).relatedTargets(row.addr), at,
            policy.delivery?.stallMs ?? uncertainWindow ?? defaultStallMs);
          const conditions = releaseConditions(mail.messages);
          const resultState = conditions.workerResultState(row, job, {
            allowBlocked: true, allowUnconfirmed: true, at, receiptMs: workerResultReceiptMs,
          });
          const pending = resultState.unconfirmed || resultState.confirmed && !resultState.allReceipts ?
            resultState.pendingWithoutResult : conditions.pending(row.addr);
          if (pending || !(resultState.confirmed || resultState.unconfirmed)) {
            throw new CommandError('not-ready', 'Worker has pending deliveries or its final result has no native delivery receipt');
          }
          const view = await sessions.transport.inspect(sessions.targetBinding(row));
          if (!row.sessionId || !idleForRelease(view)) throw new CommandError('not-ready', 'Worker is not idle');
          await lifecycle.release(row, view, at, actor ? 'leader' : 'operator', contextFor(row, view));
        } else if (job.retention.resuming) {
          throw new CommandError('not-ready', 'The worker is starting a native resume');
        }
        return { addr: row.addr, state: 'offline', retention: retentionFor(row) };
      }
      if (command === 'handover') {
        if (senior(row) || row.role === 'super') throw new CommandError('rotation-note-required', 'Use a structured successor briefing with a first action.');
        const old = sessions.rowFor(args.from);
        if (!validInput(args.text)) throw new CommandError('invalid-arguments', 'Handover brief is required');
        const actor = caller && sessions.rows().find(item => item.addr === caller || item.pane === caller);
        if (actor?.role === 'leader' && row.role !== 'auditor' && old?.addr !== actor.addr) {
          throw new CommandError('forbidden', 'Leader can hand over itself or its project Auditor');
        }
        if (row.role === 'auditor' && actor && (actor.endedAt !== null ||
            !['leader', 'super'].includes(actor.role))) {
          throw new CommandError('invalid-arguments', 'Auditor succession requires Super or the project Leader');
        }
        let delivery;
        sessions.bindSuccessor(old, row, () => {
          delivery = saved(sessions.targetBinding(row), args.text, { id: batchDeliveryId(old.addr, row.addr) });
          return delivery;
        });
        if (old.endedAt === null && sessions.jobs.has(old.addr)) await retirePredecessor(sessions.jobs.get(row.addr));
        return receiptFor(delivery);
      }
      if (command === 'state') {
        const incident = health.get(row.addr);
        const job = sessions.jobs.get(row.addr);
        const tui = job?.tui;
        const { snapshot, userPrompt } = row.endedAt === null ? await inspectSession(row) : {};
        const observed = progress.get(row.addr);
        const liveness = row.endedAt !== null ? job?.exit : isReleased(job) ? undefined : observed?.health;
        const agent = agentView(row, deliveryAttention());
        const runtimeState = agent && agent.state !== 'unreported' ? agent.state :
          userPrompt?.kind ?? liveness?.status ?? reportedState(snapshot, incident);
        const worker = workerStatus(row, snapshot);
        return { addr: row.addr, state: row.endedAt !== null ? 'exited' : runtimeState,
          ...(agent?.state === 'needs-you' && { reason: agent.reason }),
          ...(row.role === 'worker' && { workerTier: storedWorkerTier(job), ...(storedHostUnconfined(job) && { unconfined: true }) }),
          ...(worker && { ...worker, runtimeState }),
          ...((senior(row) || row.role === 'super') && { compactions: observations.get(row.addr)?.compactions ?? 0,
            ...(observations.get(row.addr)?.rotationDue && { rotationDue: true }) }),
          lastProgressAt: observed?.lastProgressAt ?? row.startedAt, ...(liveness && { liveness }),
          ...(tui && { transport: tui.transport, ...(tui.reason && { transportReason: tui.reason }) }),
          ...((snapshot?.reason ?? incident?.reason) && { reason: snapshot?.reason ?? incident.reason }),
          ...(snapshot?.writeEvidence && { writeEvidence: snapshot.writeEvidence }),
          ...(snapshot?.hcStatus && { hcStatus: snapshot.hcStatus }),
          ...(snapshot?.hookGap && { hookGap: snapshot.hookGap }),
          ...(userPrompt && { userPrompt }),
          ...(snapshot?.runtimeStatus && { runtimeStatus: snapshot.runtimeStatus }),
          deliveries: deliveries(row.addr).map(receiptFor), notifications: notifications.list(row.project),
          rotations: index.rotations().filter(item => item.project === row.project),
          ...pendingWork(mail.messages, row.addr, parentFor, targetEnded) };
      }
      if (command === 'stop') {
        const actor = sessions.liveCaller(caller);
        if (actor?.role === 'leader' && row.addr !== actor.addr && (row.role !== 'worker' ||
            sessions.routeParent(row.parent)?.addr !== actor.addr)) {
          throw new CommandError('forbidden', 'Leader can only stop itself or its own Workers');
        }
        const job = sessions.jobs.get(row.addr);
        if (row.role === 'worker' && job) {
          recordHostCardEnds();
          grants.closeCards([{ row: cardRow(job, currentCard(row, job)), at: now(), reason: 'card-abandoned' }]);
        }
        const closed = row.endedAt !== null ? row : row.role === 'worker' && retentionFor(row) ?
          await sessions.closeWorker(row, 'cancelled', now()) : await sessions.stop(row);
        if (row.role === 'worker') todos.sync(todoSources());
        await wakeSchedule();
        return { addr: row.addr, endedAt: closed.endedAt, ...(row.role === 'super' && { handoffReminder: superHandoffReminder() }) };
      }
      if (command !== 'send') throw new CommandError('invalid-arguments', 'Unknown loomd request');
      if (!validInput(args.text) || !validDispatchReason(args.reason) || !['queue', 'steer', 'interrupt'].includes(args.mode) ||
          args.expectReply !== undefined && typeof args.expectReply !== 'boolean' ||
          args.urgent !== undefined && typeof args.urgent !== 'boolean' ||
          args.nextCard !== undefined && typeof args.nextCard !== 'boolean') {
        throw new CommandError('invalid-arguments', 'Invalid send request');
      }
      if (args.id !== undefined && !messageIdPattern.test(args.id) ||
          (args.batch !== undefined || args.batchSize !== undefined) &&
          (!messageIdPattern.test(args.batch) || !Number.isSafeInteger(args.batchSize) || args.batchSize < 1 || args.mode !== 'queue')) {
        throw new CommandError('invalid-arguments', 'Invalid delivery ID or continuation batch');
      }
      const actor = caller && sessions.rows().find(row => row.addr === caller || row.pane === caller);
      const externalSuper = args.from === 'super' && external;
      if (args.from !== undefined && !externalSuper && (!actor || ![actor.addr, actor.pane,
        ...(actor.role === 'super' ? ['super'] : [])].includes(args.from))) {
        throw new CommandError('invalid-arguments', 'The sender must be the authenticated caller');
      }
      const from = actor;
      const sender = externalSuper ? { addr: 'super', role: 'super', external: true } : from && sessions.targetBinding(from);
      const existing = args.id && mail.messages.find(message => message.id === args.id);
      const requestedRole = rotatingRoles.includes(args.target) ? args.target : undefined;
      if (existing) {
        const initial = existing.originalTarget ?? existing.target.addr;
        const sameTarget = existing.requestedRole ? existing.requestedRole === requestedRole &&
          sessions.rowFor(initial)?.project === row.project : initial === row.addr;
        if (!sameTarget || existing.from?.addr !== sender?.addr || existing.text !== args.text ||
            existing.requestedMode !== args.mode || existing.batchId !== args.batch || existing.batchSize !== args.batchSize ||
            Boolean(existing.expectReply) !== Boolean(args.expectReply) ||
            Boolean(existing.requestedUrgent) !== Boolean(args.urgent) || existing.requestedDispatchReason !== args.reason ||
            Boolean(existing.nextCard) !== Boolean(args.nextCard)) {
          throw new CommandError('id-conflict', 'Delivery ID is already bound to a different request');
        }
        return { addr: row.addr, ...receiptFor(existing) };
      }
      const holdForRole = (requestedRole || sessions.retiring(row.addr)) && sessions.holdsForHandover({ target: { addr: row.addr }, mode: 'queue' });
      const userWake = external || actor?.role === 'super' && actor.endedAt === null;
      const urgent = args.urgent === true && userWake;
      const effectiveMode = holdForRole || args.mode === 'steer' && !urgent ? 'queue' : args.mode;
      const replacement = scheduledSuccessor(row);
      const rerouted = replacement.addr !== row.addr;
      const successor = effectiveMode === 'queue' ? sessions.routeParent(replacement.addr) : replacement;
      const waitingForQuota = effectiveMode === 'queue' && !args.nextCard && waitingForSchedule(successor.addr);
      if (!holdForRole && !waitingForQuota) sessions.requireLive(successor);
      if (from) sessions.requireLive(from);
      const targetJob = sessions.jobs.get(successor.addr);
      if (args.mode !== 'interrupt') quota.assert(successor, targetJob);
      if (targetJob?.handoverFailure) {
        throw new CommandError('not-ready', 'Failed successors do not accept follow-up messages');
      }
      if (targetJob?.firstReportCheck?.status === 'mismatch' || targetJob?.workerHandoff?.ready) {
        throw new CommandError('not-ready', 'This Worker is awaiting closure. Use its report or handoff sheet to start a successor.');
      }
      if (args.batch) {
        if (from?.role !== 'leader' || row.role !== 'worker') {
          throw new CommandError('invalid-arguments', 'Continuation batches require a Leader and workers in the same project');
        }
        const members = mail.messages.filter(message => message.batchId === args.batch);
        if (members.length >= args.batchSize || members.some(message => parentFor(message.from.addr) !== from.addr ||
            message.batchSize !== args.batchSize || message.target.addr === successor.addr) ||
            members.length && (now() >= members[0].createdAt + window ||
              mail.messages.some(message => message.id === batchDeliveryId(args.batch, members[0].from.addr)))) {
          throw new CommandError('batch-closed', 'Continuation batch is full, expired or already has this worker');
        }
      }
      const target = sessions.targetBinding(successor);
      const fields = { ...(sender && { from: sender }), ...(args.expectReply && { expectReply: true }),
        ...(successor.role === 'super' && sender && { superInbox: true }),
        ...(!sender && userWake && { userDelivery: true }),
        ...(userWake && { superPriority: true, ...(successor.role === 'auditor' && { userWake: true }) }),
        ...(row.addr !== successor.addr && { originalTarget: row.addr }),
        ...(rerouted && { reroutedFrom: row.addr }),
        ...(requestedRole && { requestedRole }),
        ...(holdForRole && args.mode !== 'queue' && { queuedForHandover: true }),
        ...(args.id && { id: args.id }), ...(args.batch && { batchId: args.batch, batchSize: args.batchSize }),
        ...(args.urgent && { requestedUrgent: true }), ...(urgent && { urgent }),
        requestedMode: args.mode,
      };
      if (successor.role === 'auditor' && !userWake) {
        const message = saved(target, args.text, { ...fields, mode: args.mode, phase: 'refused',
          issue: auditorWakeFiltered, refusedAt: now() });
        return { addr: row.addr, ...receiptFor(message) };
      }
      if (effectiveMode === 'interrupt' && !sessions.canInterrupt(target)) {
        throw new CommandError('unsupported', 'Runtime cannot guard the requested turn at interrupt submission');
      }
      if (args.nextCard) {
        if (from?.role !== 'leader' || effectiveMode !== 'queue') {
          throw new CommandError('invalid-arguments', 'Next-card dispatch requires a Leader queuing work in this project');
        }
        await requireNextCardReuse(successor);
      }
      const revived = isReleased(targetJob);
      if (revived) {
        if (effectiveMode === 'interrupt') throw new CommandError('not-ready', 'interrupt requires an active turn');
        await resumeWorker(successor);
      }
      const observation = effectiveMode !== 'queue' && await sessions.transport.inspect(target).catch(() => undefined);
      if (observation?.state === 'finished') throw new CommandError('not-ready', 'Target has exited');
      const active = observation?.active;
      if (effectiveMode === 'interrupt' && !active) throw new CommandError('not-ready', 'interrupt requires an active turn');
      const mode = effectiveMode === 'steer' && target.backend === 'tui' && active ?
        'steer' : sessions.requestedMode(target, effectiveMode, active);
      const continuation = mode === 'queue' && from?.role === 'leader' && row.role === 'worker';
      const lastWorkerReply = continuation && !args.nextCard &&
        deliveries(row.addr).findLast(item => item.completion?.body)?.completion.body;
      const rejected = continuation && /^(?:REJECT|REJECTED)$/.test(replyConclusion(args.text).tag ?? '');
      const workerResume = !args.nextCard && (rejected || isBlockedReply(lastWorkerReply));
      const message = saved(target, args.text, { ...fields,
        ...(continuation && !args.batch && { implicitBatch: 'auto:' + randomUUID(), coalesceWindow: 0, streamContinuation: true }),
        ...(row.role === 'worker' && { dispatch: revived ? 'revived' : 'continued',
          dispatchReason: args.reason ?? (revived ? 'reuse task context' : 'continue in live context') }),
        ...(args.reason !== undefined && { requestedDispatchReason: args.reason }),
        ...(args.nextCard && { nextCard: true }),
        ...(workerResume && { workerResume: rejected ? 'REJECT' : 'BLOCKED' }),
        mode, active });
      if (successor.role === 'worker') {
        const card = args.nextCard ? message.id : currentCard(successor, targetJob);
        v2.recordDispatch(actor, successor, message, args.text, card === targetJob.firstId ? successor.task : card);
      }
      const superRuling = userWake && (durableUserMessage(args.text) ||
        notifications.list(successor.project).some(event => event.type === 'needs-decision'));
      return { addr: row.addr, ...receiptFor(message), ...(superRuling && { handoffReminder: superHandoffReminder() }) };
    },
  };
}
