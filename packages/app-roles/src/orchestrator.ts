import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { createCubeMemory, type CubeMemoryOptions } from '@loom/app-memory/cube';
import { cubeRuntimes, isTuiSession, type CubeOptions, type CubeRegistry } from '@loom/cube';
import { createOrchestrator, dispatchSessionAddress, type DispatchContextRow, type Orchestrator, type OrchestratorOptions } from '@loom/orch';
import { decisionPolicy, type DecisionPolicy } from './decisions.ts';
import { routeIncidentNotices, type ExternalIncident } from './incident-policy.ts';
import { businessInput, cardError, parseCardTemplate } from './business-input.ts';
import { cardCheckPrefix, mailCommands } from './mail.ts';
import { projectStatus } from './status.ts';
import { createUsageMeter, type UsageProvider } from './usage.ts';
import { codexRoleConfig, researchSandbox, roleSandbox, sandboxExecutable } from './worker-sandbox.ts';

export type { CubeMemoryOptions, HistoryBacklink, HistoryOpen, MemoryBinding } from '@loom/app-memory/cube';

export type AppOrchestratorOptions = OrchestratorOptions & { memory?: CubeMemoryOptions | false };
export type AppOrchestrator = Orchestrator & { memory?: ReturnType<typeof createCubeMemory> };

export function createAppOrchestrator({ memory, ...options }: AppOrchestratorOptions): AppOrchestrator {
  let core: Orchestrator['core'];
  const recall = memory ? createCubeMemory(memory, () => options.history || undefined, {
    events: { read: after => core?.events.read(after) ?? [] },
    getMessageById: id => core?.getMessageById(id),
  }) : undefined;
  const orch = createOrchestrator(options);
  core = orch.core;
  return { ...orch, memory: recall };
}

type OA = Exclude<AppOrchestratorOptions['oa'], false | undefined>;
type IncidentOptions = Exclude<OA['incidents'], false | undefined>;
type Address = Parameters<IncidentOptions['escalation']>[0];
export type LoomIncidentOptions = Omit<IncidentOptions, 'escalation' | 'finalRecipient' | 'finalNotifier'> & {
  peer: Address | ((owner: Address) => Address);
  super: Address;
  notifyUser?: IncidentOptions['finalNotifier'];
};

export function loomIncidentOptions({ peer, super: supervisor, notifyUser, ...options }: LoomIncidentOptions): IncidentOptions {
  return { ...options, escalation: owner => [typeof peer === 'function' ? peer(owner) : peer, supervisor],
    finalRecipient: 'user', finalNotifier: notifyUser };
}

type Observe = Parameters<CubeRegistry['onSession']>[1];
type Key = Readonly<Parameters<Observe>[0]>;
type Session = Parameters<Observe>[1];
type Sessions = NonNullable<Orchestrator['sessions']>;
type Core = NonNullable<Orchestrator['core']>;
type Caller = NonNullable<ReturnType<Sessions['bind']>>;
type Report = Parameters<Core['settleWorkerReport']>[0];
type LiveOrch = Required<Pick<Orchestrator, 'core' | 'sessions' | 'coordinator' | 'delivery'>>;
const actions = { super: 'decision', auditor: 'review', leader: 'dispatch', worker: 'report' } as const;
export type Role = keyof typeof actions;
export type RoleAction = typeof actions[Role];
type PilotRole = Exclude<Role, 'super'>;
const runtimeIds = { codex: 'codex', agy: 'antigravity', claude: 'claude', opencode: 'opencode', kimi: 'kimi' } as const;
type PermissionMode = 'native' | 'auto' | 'dangerously-skip-permissions';
type RoleRuntime = Readonly<{ runtime: keyof typeof runtimeIds; mode: 'headless' | 'tui'; permissionMode?: PermissionMode }>;
const agyPermissions = {
  native: [],
  auto: ['--mode', 'auto'],
  'dangerously-skip-permissions': ['--dangerously-skip-permissions'],
} as const;
export const appP1Candidate = Object.freeze({
  integration: '627b3a7bc5dafa965b5a2523b51cbf02b19dfdb2',
  app: '0ac9df7658fc3c4762723fe7b61bae4d5073f20b',
});
export type ProjectApproval = Readonly<{
  project: string;
  candidate: Readonly<Record<keyof typeof appP1Candidate, string>>;
  charterSha256: string;
  runtimes?: Readonly<Partial<Record<PilotRole, RoleRuntime>>>;
  readOnlyResearch?: Readonly<{
    runtimeDir?: string;
    executable?: Readonly<{ command: string; version: string }>;
    codex?: Readonly<{ model: string; effort: 'medium'; artifactCwd?: boolean; backend?: string; disabledMcpServers?: readonly string[] }>;
  }>;
}>;
export type RoleSlot = { id: string } & ({ role: 'super' | 'auditor'; runId?: string } |
  { role: 'leader' | 'worker'; runId: string });
type Scope = { project: string; runId?: string; dispatchId?: string; taskId?: string };
export type RoleBinding = Readonly<{ id: string; role: Role; project: string; runId?: string; key: Key; generation: string }>;
type Research = ReturnType<typeof researchSandbox> & { taskId: string; close(): void };
type Active = { binding: RoleBinding; caller: Caller; session: Session; input: ReturnType<typeof businessInput>;
  research?: Research; consumerGeneration?: number; stopReady?: () => void; stopApproval?: () => void };
type TuiOptions = ReturnType<NonNullable<CubeOptions['tui']>>;
type Pending = { keys: Key[]; ready: PromiseWithResolvers<boolean>; launch?: TuiOptions };
type Checkout = { cwd: string; writePaths: readonly string[] };
type Checkpoint = Checkout & { base: string };
type CardInput = { id?: string; project?: string; run?: string; dispatch?: string; path?: string; spec?: string;
  cwd?: string; base?: string; 'write-path'?: string[]; wip?: string; passed?: string; pending?: string; receipt?: string };
type CardView = { id: string; runId: string; dispatchId?: string; taskPath: string; state: string; checked: boolean;
  taskStatus?: NonNullable<ReturnType<Core['getTask']>>['status']; dispatchStatus?: DispatchContextRow['status'];
  closeReason: 'accepted' | 'dropped' | null; checkout?: Checkpoint; receipt?: string; warning?: string;
  handoff?: Pick<CardInput, 'wip' | 'passed' | 'pending' | 'path'> };
const cardSpec = '{"card":1,';
const canonicalPaths = (paths: readonly string[]) => [...new Set(paths)].sort();

function validateCardTemplate(spec: string, paths: readonly string[]) {
  const fields = parseCardTemplate(spec);
  const required = ['goal', 'permissions', 'commit', 'tests', 'red', 'green', 'acceptance', 'prerequisites'];
  if (!fields || typeof fields !== 'object' || required.some(name => {
    const value = fields[name];
    return typeof value !== 'string' || !value.trim();
  })) cardError(`卡面需要以下非空字段：${required.join('、')}。`);
  const { lineBudget, artifacts } = fields;
  if (typeof lineBudget !== 'number' || !Number.isSafeInteger(lineBudget) || lineBudget < 0)
    cardError('卡面 lineBudget 需要非负整数。');
  if (!Array.isArray(artifacts) || !artifacts.length || !artifacts.every(path =>
    typeof path === 'string' && path === resolve(path) &&
    paths.some(root => path === root || path.startsWith(root === sep ? root : root + sep))))
    cardError('卡面 artifacts 需要可写范围内的绝对制品路径。');
}

function cardCheckMessage(dispatch: DispatchContextRow, checkout: Checkpoint) {
  return { id: `${cardCheckPrefix}${JSON.stringify([dispatch.id, dispatch.process_incarnation])}`,
    runId: dispatch.run_id, from: dispatch.assignee_handle, to: `run:${dispatch.run_id}`,
    subject: `${dispatch.task_id} check`, body: JSON.stringify(checkout), senderDispatchId: dispatch.id, type: 'heartbeat' } as const;
}

export type LoomAppOptions = {
  project: string;
  approval: ProjectApproval;
  currentCharterSha256: () => string | undefined;
  cube?: CubeRegistry;
  codexHost?: CubeOptions['codex'];
  codexAuditorHost?: CubeOptions['codex'];
  tui?: Pick<TuiOptions, 'runtimeDir'> & { agy?: AgyLaunch | ((slot: RoleSlot) => AgyLaunch);
    agySandbox?: (slot: RoleSlot) => { settings: string; writePaths: readonly string[]; files?: readonly string[]; port?: number; denyRead?: readonly string[] } };
  history: Exclude<AppOrchestratorOptions['history'], false>;
  delivery: Omit<NonNullable<AppOrchestratorOptions['delivery']>, 'readyForDelivery' | 'formatInput' | 'onInputRefused'>;
  memory?: Omit<CubeMemoryOptions, 'bindingFor' | 'project'> | false;
  oa?: false | (Omit<OA, 'incidents'> & { incidents?: Omit<IncidentOptions, 'escalation' | 'finalRecipient'> | false });
  usageProviders?: Partial<Record<Role, UsageProvider>>;
  decisions?: { autoResolveDefaults?: boolean };
  notifySuper?: ExternalIncident;
  businessAuditor?: string;
  prepareResearchWorker?: (slot: RoleSlot, directory: string) => void;
  workerCheckout?: (binding: RoleBinding) => Checkout | undefined;
  beforePrompt?: (binding: Pick<RoleSlot, 'id' | 'role'>, inputId: string) => void;
};
type AgyLaunch = Pick<TuiOptions, 'agyDataDir' | 'hookEndpointDir' | 'onAgyReady' | 'beforeObserve'> & { executable: NonNullable<TuiOptions['executable']> };
const freezeAgyLaunch = (launch: AgyLaunch) => ({
  ...launch, executable: [...launch.executable] as NonNullable<TuiOptions['executable']>,
});

async function awaitNativeIdle(session: Session) {
  if (!isTuiSession(session) || session.nativeStatus().state === 'idle') return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const check = () => {
    const state = session.nativeStatus().state;
    if (state === 'idle' || state === 'closed' || 'released' in session.status().value) resolve();
  };
  const unsubscribe = session.rawEvents(check, session.cursor());
  const timer = setTimeout(resolve, 10_000);
  try { check(); await promise; } finally { clearTimeout(timer); unsubscribe(); }
  if (session.nativeStatus().state !== 'idle') throw new Error('Role startup requires native idle');
}

export function createLoomApp({ project, approval, currentCharterSha256, history, cube: suppliedCube, codexHost, codexAuditorHost, tui, delivery, oa, memory, decisions: decisionOptions, notifySuper, businessAuditor, usageProviders, prepareResearchWorker, workerCheckout, beforePrompt }: LoomAppOptions) {
  if (tui && Object.keys(tui).some(key => !['runtimeDir', 'agy', 'agySandbox'].includes(key))) throw new Error('Unsupported TUI startup configuration');
  const opening = new AsyncLocalStorage<Pending>();
  const cube = suppliedCube ?? cubeRuntimes({ history, codex: codexHost, codexEphemeral: !!approval?.readOnlyResearch?.codex?.backend, tui() {
    const pending = opening.getStore();
    if (!pending?.launch) throw new Error('TUI startup requires an admitted role');
    const { launch } = pending;
    delete pending.launch;
    return launch;
  } });
  const agy = typeof tui?.agy === 'function' ? tui.agy : tui?.agy && freezeAgyLaunch(tui.agy);
  const runtimeDir = tui?.runtimeDir;
  const admittedTui = new Map<string, { scope: string; nativeId: string; identity: string }>();
  const ticks = new Set<Promise<unknown>>();
  if (!project.trim() || approval?.project !== project || !/^[a-f0-9]{64}$/.test(approval.charterSha256))
    throw new Error('Loom requires a project approval bound to a charter snapshot');
  if (approval.candidate?.integration !== appP1Candidate.integration || approval.candidate.app !== appP1Candidate.app)
    throw new Error('Project approval is for a different candidate');
  const charterSha256 = approval.charterSha256;
  const readOnlyResearch = approval.readOnlyResearch && Object.freeze({
    runtimeDir: approval.readOnlyResearch.runtimeDir,
    executable: approval.readOnlyResearch.executable && Object.freeze({ ...approval.readOnlyResearch.executable }),
    codex: approval.readOnlyResearch.codex && Object.freeze({ ...approval.readOnlyResearch.codex,
      disabledMcpServers: Object.freeze([...(approval.readOnlyResearch.codex.disabledMcpServers ?? [])]) }),
  });
  if (readOnlyResearch && suppliedCube) throw new Error('Read-only research requires the managed runtime registry');
  const senior = { runtime: 'claude', mode: 'tui' } as const;
  const configured: Record<PilotRole, RoleRuntime> = { leader: senior, auditor: senior, worker: { runtime: 'codex', mode: 'headless' } };
  for (const [role, selection] of Object.entries(approval.runtimes ?? {})) {
    if (!Object.hasOwn(configured, role)) throw new Error('Role is not open in this project');
    if (!selection || !Object.hasOwn(runtimeIds, selection.runtime) ||
        (selection.mode !== (['agy', 'claude'].includes(selection.runtime) ? 'tui' : 'headless')))
      throw new Error('Unknown runtime capability');
    const agySenior = selection.runtime === 'agy' && role !== 'worker';
    const permissionMode = selection.permissionMode ?? (agySenior ? 'auto' : undefined);
    if (permissionMode !== undefined && (!agySenior || !Object.hasOwn(agyPermissions, permissionMode)))
      throw new Error('Unsupported role permission mode');
    if (permissionMode === 'dangerously-skip-permissions' && (!runtimeDir || !agy || !tui?.agySandbox || suppliedCube))
      throw new Error('skip-permissions requires the managed role sandbox');
    configured[role as PilotRole] = { runtime: selection.runtime, mode: selection.mode,
      ...(permissionMode !== undefined && { permissionMode }) };
  }
  for (const selection of Object.values(configured)) {
    const id = selection.mode === 'tui' ? 'tui' : runtimeIds[selection.runtime];
    if (!cube.get(id) && !(id === 'codex' && cube.get('codex-hosted'))) throw new Error('Unknown runtime capability');
    Object.freeze(selection);
  }
  const approved = Object.freeze({ project, charterSha256, candidate: appP1Candidate, authority: 'user' as const,
    wip: Object.freeze({ normal: 3, max: 5 }), roles: Object.freeze(configured), readOnlyResearch });
  let current = true;
  const approvalCurrent = () => current && (current = currentCharterSha256() === charterSha256);
  if (!approvalCurrent()) throw new Error('Project approval is stale');
  const active = new Map<string, Active>();
  const changing = new Map<string, Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const scheduling = delivery.scheduling;
  const app = createAppOrchestrator({ cube, history, delivery: { ...delivery, readyForDelivery(key) {
    const pending = opening.getStore();
    if (!pending) return Promise.resolve(false);
    pending.keys.push(key);
    return pending.ready.promise.then(accepted => accepted && pending.keys[0] === key);
  }, formatInput(key, prompt, inputId, event) {
    const entry = active.get(forKey(key)?.id ?? '');
    if (!entry) return prompt;
    beforePrompt?.(entry.binding, inputId);
    return entry.input.format(prompt, inputId, event);
  }, onInputRefused(key, id) {
    active.get(forKey(key)?.id ?? '')?.input.refused(id);
  }, scheduling: { ...scheduling,
    permitsWorker(runId, key, taskId) {
      const actor = forKey(key);
      return actor?.role === 'worker' && actor.runId === runId &&
        (!readOnlyResearch || active.get(actor.id)?.research?.taskId === taskId) &&
        (scheduling?.permitsWorker?.(runId, key, taskId) ?? true);
    },
  } }, oa: oa && { ...oa, incidents: oa.incidents === false ? false : {
    ...oa.incidents, escalation: owner => escalationOf(owner, false), finalRecipient: 'user',
  } }, memory: memory && { ...memory, project, bindingFor(key) {
    const actor = forKey(key);
    return actor && { sessionId: key.nativeId, principal: actor.id, role: actor.role, project };
  } } });
  const { core, sessions, coordinator, delivery: transport } = app;
  if (!core || !sessions || !coordinator || !transport) throw new Error('Loom requires Orch delivery and history');
  const live: LiveOrch = { core, sessions, coordinator, delivery: transport };
  const decisions: DecisionPolicy = decisionPolicy(app.oa, decisionOptions);
  if (app.oa?.incidents) routeIncidentNotices(core, app.oa, show, notifySuper);
  const meter = createUsageMeter(project, delivery.db, history, delivery.onError, core);
  const readPorts = projectStatus(project, app, approved.authority, show, meter.read);

  function coordinatedRun(runId: string, key: Key) {
    return core!.getCoordinatedRun({ orcaSessionId: dispatchSessionAddress(key), paneKey: null, terminalHandle: null }, runId);
  }
  function who(evidence: unknown) {
    if (closing || !approvalCurrent()) return;
    const current = sessions!.authenticateCaller(evidence);
    const entry = current && [...active.values()].find(({ caller }) => caller === current);
    if (!entry || 'released' in entry.session.status().value) return;
    const { binding, consumerGeneration } = entry;
    if (binding.role === 'leader') {
      const run = coordinatedRun(binding.runId!, binding.key);
      if (!run || run.consumer_generation !== consumerGeneration) return;
    }
    return binding;
  }
  function forKey(key: Address & { openId?: string }) {
    const match = [...active.values()].find(({ binding }) => binding.key.openId === key.openId &&
      dispatchSessionAddress(binding.key) === dispatchSessionAddress(key));
    return who(match?.caller);
  }
  function show(): RoleBinding[] {
    return [...active.values()].flatMap(({ caller }) => who(caller) ?? []);
  }
  function authorize(evidence: unknown, action: RoleAction, scope: Scope): boolean {
    const actor = who(evidence);
    if (!actor || actions[actor.role] !== action || scope.project !== project ||
        (actor.runId !== undefined && actor.runId !== scope.runId)) return false;
    if (action !== 'report') return true;
    const dispatch = scope.dispatchId && core!.getDispatchContextById(scope.dispatchId);
    return Boolean(dispatch && dispatch.run_id === scope.runId && dispatch.task_id === scope.taskId &&
      core!.getDispatchContext(dispatch.task_id)?.id === dispatch.id && dispatch.process_incarnation === actor.key.openId &&
      dispatch.assignee_handle === dispatchSessionAddress(actor.key));
  }
  function escalationOf(owner: Address, fallback = true): Address[] {
    const roster = show();
    const origin = roster.find(({ key }) => dispatchSessionAddress(key) === dispatchSessionAddress(owner));
    const candidates = roster.filter(actor => actor !== origin);
    const sameRun = (actor: RoleBinding) => !origin?.runId || !actor.runId || actor.runId === origin.runId;
    const auditors = candidates.filter(({ role }) => role === 'auditor');
    const auditor = businessAuditor ? auditors.find(({ id }) => id === businessAuditor) :
      auditors.find(sameRun) ?? (auditors.length === 1 ? auditors[0] : undefined);
    const peer = auditor ?? (fallback && candidates.find(actor => actor.role === 'leader' && sameRun(actor)));
    return peer ? [{ runtime: peer.key.runtime, nativeId: peer.key.nativeId }] : [];
  }
  function assertReleasable(entry?: Active) {
    if (entry && core!.findActiveDispatchForAssignee(dispatchSessionAddress(entry.binding.key))) {
      throw new Error('Role has an active dispatch');
    }
  }
  async function change<T>(id: string, action: () => Promise<T>) {
    if (closing || changing.has(id)) throw new Error('Role slot is unavailable');
    const work = Promise.resolve().then(() => {
      if (closing) throw new Error('Loom app is closed');
      return action();
    });
    changing.set(id, work);
    try { return await work; } finally { changing.delete(id); }
  }
  async function release(entry: Active) {
    assertReleasable(entry);
    entry.stopReady?.();
    entry.stopApproval?.();
    sessions!.unbind(entry.caller);
    try { await entry.session.dispose(); } finally { entry.research?.close(); active.delete(entry.binding.id); }
  }
  function start(slot: RoleSlot, open: { cwd: string; resume?: string } | { taskId: string } |
    ((selection: RoleRuntime) => Promise<Session>), input = ''): Promise<Caller> {
    const { id, role, runId } = slot;
    return change(id, async () => {
      if (!approvalCurrent()) throw new Error('Project approval is stale');
      if (!Object.hasOwn(approved.roles, role)) throw new Error('Role is not open in this project');
      const selection = approved.roles[role as PilotRole];
      const prior = active.get(id);
      if (!id.trim() || ((role === 'leader' || role === 'worker') && !runId) || (runId !== undefined && !core!.getRun(runId))) {
        throw new Error('Role slot is unavailable');
      }
      if (prior && (prior.binding.role !== role || prior.binding.runId !== runId)) throw new Error('Role slot scope changed');
      assertReleasable(prior);
      const agent = selection.runtime === 'claude' || selection.runtime === 'agy' ? selection.runtime : undefined;
      const agyLaunch = agent === 'agy' ? (typeof agy === 'function' ? freezeAgyLaunch(agy(slot)) : agy) : undefined;
      const sandbox = agent === 'agy' && tui?.agySandbox?.(slot);
      const settingsAt = agyLaunch?.executable.indexOf('--settings') ?? -1;
      if (sandbox && (settingsAt < 0 || agyLaunch?.executable[settingsAt + 1] !== sandbox.settings))
        throw new Error('Role sandbox settings must match the native --settings');
      const launchPrefix = sandbox ? ['/usr/bin/sandbox-exec', '-p', roleSandbox(sandbox.writePaths, sandbox)] as const : undefined;
      const permissionArgs = selection.permissionMode === undefined ? [] : agyPermissions[selection.permissionMode];
      const customOpen = typeof open === 'function';
      const hosted = selection.runtime === 'codex' ? (role === 'leader' ? codexHost : role === 'auditor' ? codexAuditorHost : undefined) : undefined;
      let research: Research | undefined;
      if (role === 'worker' && readOnlyResearch) {
        if (customOpen || !('taskId' in open) || Object.keys(open).length !== 1 || input.trim()) {
          throw new Error('Read-only research requires a managed start for a fixed card');
        }
        const task = core!.getTask(open.taskId);
        if (task?.run_id !== runId || !task?.spec.startsWith(cardSpec)) throw new Error('Research card is unavailable');
        const checkout = JSON.parse(task.spec.split('\n', 1)[0]) as Checkpoint;
        if (checkout.writePaths.length !== 1) throw new Error('Research card needs one artifact directory');
        const output = checkout.writePaths[0];
        const baseDir = readOnlyResearch.runtimeDir;
        const state = baseDir ? resolve(baseDir, task.id) : mkdtempSync(join(realpathSync(tmpdir()), 'loom-state-'));
        if (baseDir) {
          if (realpathSync(baseDir) !== baseDir || state !== join(baseDir, task.id) || !state.startsWith(baseDir + sep))
            throw new Error('Invalid research runtime path');
          mkdirSync(state, { mode: 0o700 });
        }
        const close = () => rmSync(state, { recursive: true, force: true });
        try {
          if (realpathSync(state) !== state || realpathSync(checkout.cwd) !== checkout.cwd || realpathSync(output) !== output)
            throw new Error('Research paths must be canonical');
          const fields = parseCardTemplate(task.spec.slice(task.spec.indexOf('\n') + 1));
          const files = Array.isArray(fields?.artifacts) ? fields.artifacts : undefined;
          if (files && !files.every(file => typeof file === 'string' && resolve(file) === file && file.startsWith(output + sep)))
            throw new Error('Invalid research artifact path');
          research = { ...researchSandbox(checkout.cwd, output, state, files), taskId: open.taskId, close };
          prepareResearchWorker?.(slot, state);
        } catch (error) { close(); throw error; }
      }
      if (agent ? customOpen || suppliedCube || !runtimeDir || (agent === 'agy' && !agyLaunch?.executable[0]) ||
          (selection.permissionMode === 'dangerously-skip-permissions' && !launchPrefix) : !customOpen && !research && !hosted) {
        research?.close();
        throw new Error('Role requires its approved startup path');
      }
      if (!customOpen && !research && (!('cwd' in open) || Object.keys(open).some(key => key !== 'cwd' && key !== 'resume'))) {
        throw new Error('Unsupported TUI startup configuration');
      }
      const launch = research ? { cwd: research.cwd } : !customOpen && 'cwd' in open ? { cwd: realpathSync(open.cwd), resume: open.resume } : undefined;
      const scope = JSON.stringify([role, runId, agent, launch?.cwd]);
      const source = launch?.resume === undefined ? undefined : admittedTui.get(id);
      if (launch?.resume !== undefined && (prior || source?.scope !== scope || source.nativeId !== launch.resume)) throw new Error('Unverified TUI recovery source');
      const generation = randomUUID();
      const pending: Pending = { keys: [], ready: Promise.withResolvers<boolean>(), launch: agent && runtimeDir ?
        { runtimeDir, agent, launchPrefix, ...(agyLaunch ? { ...agyLaunch, executable: [...agyLaunch.executable, ...permissionArgs] } :
          { executable: ['/Users/sun/.local/bin/claude'] }) } : undefined };
      if (research && pending.launch) Object.assign(pending.launch, { launchPrefix: research.prefix, agyDataDir: research.env.CODEX_HOME });
      let session: Session | undefined, stopApproval: (() => void) | undefined;
      try {
        session = await opening.run(pending, async () => {
          if (typeof open === 'function') return open(selection);
          if (hosted && launch?.cwd === hosted.cwd) {
            const { threadId } = await hosted.createThread({ name: `${project} ${role}` });
            if (cube.openHosted) return cube.openHosted(hosted, threadId);
            const runtime = cube.require('codex-hosted');
            const installation = await runtime.installation?.();
            if (installation?.kind !== 'available') throw new Error('Hosted Codex unavailable');
            return runtime.session(installation, { cwd: launch.cwd, resume: threadId });
          }
          if (research && !agent) {
            const runtime = cube.require(runtimeIds[selection.runtime]);
            const installation = readOnlyResearch?.executable;
            if (!installation?.version.trim()) throw new Error('Research runtime needs an approved executable and version');
            const codex = selection.runtime === 'codex' ? readOnlyResearch?.codex : undefined;
            if (codex?.backend && (!isAbsolute(codex.backend) || !isAbsolute(installation.command)))
              throw new Error('Native research requires absolute executables');
            const native = codex?.backend && codexRoleConfig(research.state, [research.state], research.files ?? [],
              runtimeDir ? [runtimeDir] : [], codex.disabledMcpServers);
            if (native && !research.files?.length) throw new Error('Native research requires declared artifacts');
            const launcher = native ? { executable: installation.command, close() {} } : sandboxExecutable(research, installation.command);
            try {
              const opened = await runtime.session({ kind: 'available', via: 'executable', version: installation.version, command: launcher.executable },
                { cwd: codex?.artifactCwd ? research.artifacts : research.cwd, env: research.env,
                  ...(native && { nativePermissions: 'inherit' as const, launchArgs: native.args,
                    env: { TMPDIR: research.state, LOOM_WORKER_RUNTIME: research.state,
                      LOOM_CODEX_PROFILE: native.profile, LOOM_CODEX_BACKEND: codex.backend } }),
                  ...(codex && { model: codex.model, effort: codex.effort }) });
              return { ...opened, async dispose() { try { await opened.dispose(); } finally { launcher.close(); } } };
            } catch (error) { launcher.close(); throw error; }
          }
          const runtime = cube.require('tui');
          const installation = await runtime.installation?.();
          if (installation?.kind !== 'available' || !launch) throw new Error('TUI runtime unavailable');
          return runtime.session(installation, launch);
        });
        const [key] = pending.keys;
        if (closing || pending.keys.length !== 1 || key.nativeId !== session.id) throw new Error('Missing current runtime observation');
        await awaitNativeIdle(session);
        if (!approvalCurrent()) throw new Error('Project approval is stale');
        const status = isTuiSession(session) ? session.nativeStatus() : undefined;
        const native = status?.state === 'idle' ? status.snapshot?.binding : undefined;
        const matchesRuntime = selection.mode === 'tui'
          ? key.runtime === 'tui' && isTuiSession(session) && session.openId === key.openId && native?.profile === selection.runtime &&
            native.nativeId === key.nativeId && native.cwd === launch?.cwd
          : !isTuiSession(session) && (key.runtime === runtimeIds[selection.runtime] ||
              (selection.runtime === 'codex' && key.runtime === 'codex-hosted'));
        if (!matchesRuntime) throw new Error('Runtime observation does not match project approval');
        const identity = native && JSON.stringify([native.coreId, native.programEpoch, native.pid, native.address]);
        if (source && (source.identity !== identity || source.nativeId !== key.nativeId)) throw new Error('Unverified TUI recovery source');
        const target = sessions!.resolveTarget(key, { openId: key.openId });
        if (closing || target.kind !== 'live' || target.target.session.rawEvents !== session.rawEvents || [...active.values()].some(entry => entry !== prior &&
            dispatchSessionAddress(entry.binding.key) === dispatchSessionAddress(key))) throw new Error('Runtime observation is unavailable');
        const hostedRole = key.runtime === 'codex-hosted';
        if ((isTuiSession(session) || hostedRole) && app.oa) {
          const approvals = new Map<string | number, string>();
          const prefix = hostedRole ? 'codex-hosted/' : 'tui/';
          stopApproval = session.rawEvents(event => {
            if (event.kind !== 'frame' || event.sessionId !== key.nativeId || event.agentPath.length) return;
            type Fact = { requestId?: string | number; summary?: string; rootTurnId?: number; turnId?: string };
            const native = event.body.native as (Fact & { threadId?: string; openId?: string; evidence?: Fact }) | null;
            const fact = hostedRole ? (native?.threadId === key.nativeId ? native : undefined) :
              (native?.openId === key.openId ? native?.evidence : undefined);
            const { requestId, summary, rootTurnId, turnId } = fact ?? {};
            if (typeof requestId !== 'string' && typeof requestId !== 'number') return;
            if (event.body.type === prefix + 'approval' && summary && !approvals.has(requestId) && approvalCurrent()) {
              approvals.set(requestId, decisions.request({ kind: 'native-approval', key: JSON.stringify([key, requestId]),
                question: `${[role, key.nativeId, turnId ?? rootTurnId].filter(value => value !== undefined).join(' / ')} · 原生审批 · ${summary}` }).id);
            } else if (event.body.type === prefix + 'approval-closed' && approvals.has(requestId)) {
              decisions.closeApproval(approvals.get(requestId)!);
              approvals.delete(requestId);
            }
          }, { sessionId: key.nativeId, afterSeq: -1 });
        }
        const business = businessInput(role, key.runtime, history.read({ key }));
        if (input.trim()) beforePrompt?.({ id, role }, generation);
        const sent = input.trim() && await session.prompt(business.format(input, generation), { inputId: generation, origin: { kind: 'notification' } });
        if (closing || (sent && sent.kind !== 'accepted')) throw new Error('Role startup was not accepted');
        if (sent && isTuiSession(session)) {
          const end = await session.awaitTurnEnd(sent.seq, generation, 45_000);
          if (end.kind !== 'ended' || end.outcome.kind !== 'completed') throw new Error('Role startup did not complete natively');
          await awaitNativeIdle(session);
        }
        if (!approvalCurrent()) throw new Error('Project approval is stale');
        if (prior) await release(prior);
        if (closing) throw new Error('App closed during role startup');
        if (!approvalCurrent()) throw new Error('Project approval is stale');
        const caller = sessions!.bind(target.target);
        if (!caller) throw new Error('Runtime observation was replaced');
        let consumerGeneration: number | undefined;
        if (role === 'leader') {
          const run = coordinatedRun(runId, caller.key) ??
            core!.bindRun({ runId, coordinatorOrcaSessionId: dispatchSessionAddress(caller.key) });
          if (!run) throw new Error('Run is unavailable');
          consumerGeneration = run.consumer_generation;
        }
        const entry: Active = { binding: Object.freeze({ id, role, runId, project, key: caller.key, generation }),
          caller, session, input: business, research, consumerGeneration };
        if (role === 'worker') {
          const ready = () => {
            if (!entry.stopReady || who(caller) !== entry.binding || entry.session.status().value.kind !== 'idle' || !sessions!.isWritable(target.target)) return;
            entry.stopReady();
            entry.stopReady = undefined;
            const tick = coordinator!.tick(runId).catch(delivery.onError ?? (error => process.emitWarning(String(error))))
              .finally(() => ticks.delete(tick));
            ticks.add(tick);
          };
          entry.stopReady = session.rawEvents(event => {
            if (event.kind === 'frame' && event.sessionId === key.nativeId && !event.agentPath.length &&
                ((agent && event.body.type === 'tui/status') || event.body.events.some(part => part.kind === 'turn_ended'))) queueMicrotask(ready);
          }, { sessionId: key.nativeId, afterSeq: session.status().seq });
          queueMicrotask(ready);
        }
        active.set(id, entry);
        entry.stopApproval = stopApproval;
        if (identity) admittedTui.set(id, { scope, nativeId: key.nativeId, identity });
        else admittedTui.delete(id);
        pending.ready.resolve(true);
        return caller;
      } catch (error) { stopApproval?.(); try { await session?.dispose(); } finally { research?.close(); } throw error; }
      finally { pending.ready.resolve(false); }
    });
  }
  const roles = { async start(...args: Parameters<typeof start>): Promise<Caller> {
    const caller = await start(...args);
    const binding = who(caller);
    if (binding) meter.bind(binding, usageProviders?.[binding.role] ?? (binding.key.runtime === 'tui'
        ? { vendor: configured[binding.role as PilotRole].runtime === 'claude' ? 'Anthropic' : 'Google' } : undefined));
    return caller;
  }, show, who, authorize, escalationOf,
    stop: (id: string) => change(id, async () => {
      const entry = active.get(id);
      if (entry) await release(entry);
      return Boolean(entry);
    }),
    dispatch(evidence: unknown, runId: string): ReturnType<LiveOrch['coordinator']['tick']> {
      if (!authorize(evidence, 'dispatch', { project, runId })) throw new Error('Role is not authorized to dispatch');
      return coordinator.tick(runId);
    },
    report(params: Report): ReturnType<Core['settleWorkerReport']> {
      const task = core.getTask(params.taskId);
      if (!authorize(params.callerEvidence, 'report', { ...params, project, runId: task?.run_id })) throw new Error('Role is not authorized to report');
      if (task?.spec.startsWith(cardSpec)) cardError('任务卡需要通过原卡提交三行回执。');
      return core.settleWorkerReport(params);
    },
  };
  const cards = (evidence: unknown) => async (verb: string, input: CardInput): Promise<CardView> => {
    const store = app.oa?.cards ?? cardError('任务卡未启用。');
    const actor = who(evidence) ?? cardError('需要当前角色会话。');
    const runId = input.run ?? actor.runId ?? cardError('需要 Run ID。');
    if ((actor.runId && actor.runId !== runId) || (input.project !== undefined && input.project !== project))
      cardError('任务卡超出会话授权范围。');
    const address = dispatchSessionAddress(actor.key);
    const ownsRun = () => (authorize(evidence, 'dispatch', { project, runId }) ||
      actor.role === 'auditor' && actor.runId === runId && who(evidence) === actor) && coordinatedRun(runId, actor.key);
    const id = input.id ?? core.findActiveDispatchForAssignee(address)?.task_id ?? cardError('需要任务 ID。');
    let warning: string | undefined;
    if (verb === 'start') {
      const { cwd, base, path, spec, 'write-path': paths } = input;
      if (!/^\S+$/.test(id) || !cwd || !base || !path || !spec?.trim() || !paths?.length || ![cwd, path, ...paths].every(p => p === resolve(p)) ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw cardError('开卡需要绝对路径、固定基线、可写范围和任务正文。');
      const face = { card: 1, cwd, base, writePaths: canonicalPaths(paths), taskPath: path };
      const taskSpec = `${JSON.stringify({ ...face, template: 1, project, runId, owner: address })}\n${spec}`;
      const { normal, max } = approved.wip;
      const occupied = core.transaction(() => {
        if (!ownsRun()) cardError('只有当前 Run 的协调角色可以开卡。');
        const prior = core.getTask(id);
        const card = store.show(id);
        // The approved App uses one project's Orch database across all its Runs.
        const occupied = store.list({ json: true }).count;
        if ((!prior && !card) || prior?.spec === taskSpec) validateCardTemplate(spec, face.writePaths);
        if (!prior && !card) {
          if (occupied >= max) cardError(`项目在途卡已达硬上限 ${max}，请先结案。`);
          core.createTask({ id, runId, taskTitle: id, spec: taskSpec });
          store.add({ id, runId, title: id, taskPath: path, owner: actor.key });
          return occupied + 1;
        }
        const legacySpec = `${JSON.stringify(face)}\n${spec}`;
        if (!card || prior?.run_id !== runId || (prior.spec !== taskSpec && prior.spec !== legacySpec) ||
            dispatchSessionAddress(card.owner) !== address) {
          throw cardError('卡 ID 已用于另一份任务或另一位负责人。');
        }
        return card.closeReason ? 0 : occupied;
      });
      if (occupied >= normal) warning = `项目在途卡已达 ${occupied}/${max}（常态 ${normal}），请优先收口。`;
      if (!core.getDispatchContext(id) && store.show(id)?.state !== 'closed') await coordinator.tick(runId, id);
      if (who(evidence) !== actor) cardError('发起会话已变更，请查询派发回执。');
    }
    const task = core.getTask(id);
    const card = store.show(id);
    if (!task || !card || task.run_id !== runId) throw cardError('当前 Run 中没有这张卡。');
    const dispatch = core.getDispatchContext(id);
    const dispatchId = dispatch?.id;
    const work = { project, runId, taskId: id, dispatchId: input.dispatch ?? dispatchId };
    const assigned = authorize(evidence, 'report', work);
    if ((actor.role === 'worker' || verb === 'check') && !assigned) cardError('卡或派发不属于当前 Worker 会话。');
    const checkout = task.spec.startsWith(cardSpec) ? JSON.parse(task.spec.split('\n', 1)[0]) as Checkpoint : undefined;
    const hasCardCheck = () => {
      const current = core.getDispatchContext(id);
      if (!checkout || !current || current.id !== dispatchId || current.run_id !== runId) return false;
      if (current.status === 'pending' || (current.status === 'dispatched' && !show().some(binding =>
        binding.role === 'worker' && binding.runId === runId && binding.key.openId === current.process_incarnation &&
        dispatchSessionAddress(binding.key) === current.assignee_handle))) return false;
      const expected = cardCheckMessage(current, checkout);
      // New checks are append-only in a private mailbox. The old proof is a fallback for existing databases.
      const latest = core.getAllMessages(expected.id, 1)[0];
      const message = latest ?? core.getMessageById(expected.id);
      return message?.type === expected.type && message.run_id === expected.runId && message.from_handle === expected.from &&
        (latest ? latest.delivery_contract === 'audit_only' && latest.id.startsWith(expected.id + ':') : message.to_handle === expected.to) &&
        message.subject === expected.subject && message.body === expected.body &&
        message.sender_dispatch_id === expected.senderDispatchId;
    };
    const record = (kind: string, body: string, type: 'handoff' | 'status') => core.transaction(() => {
      if (!authorize(evidence, 'report', work)) cardError('卡或派发已变更。');
      const messageId = `${dispatchId}:card:${kind}`;
      if (!core.getMessageById(messageId) && !['pending', 'dispatched'].includes(core.getDispatchContext(id)?.status ?? '')) cardError('派发已结束。');
      return core.insertMessage({ id: messageId, runId: task.run_id, from: address, to: `run:${runId}`,
        subject: `${id} ${kind}`, body, senderDispatchId: dispatchId, type, deliveryContract: core.getMessageById(messageId)?.delivery_contract ??
          (type === 'status' ? 'audit_only' : 'current_delivery') });
    });
    if (verb === 'check' && dispatch?.status !== 'pending') {
      if (dispatch?.status !== 'dispatched' || !checkout) throw cardError('首检需要当前在途派发和固定卡面。');
      let verified: Checkpoint | null = null;
      try {
        const research = active.get(actor.id)?.research;
        const actual = research ? { cwd: research.cwd, writePaths: [research.artifacts] } : workerCheckout?.(actor);
        if (!actual || realpathSync(actual.cwd) !== checkout.cwd ||
            JSON.stringify(canonicalPaths(actual.writePaths)) !== JSON.stringify(checkout.writePaths) ||
            execFileSync('/usr/bin/git', ['rev-parse', '--show-toplevel', 'HEAD'], { cwd: actual.cwd, encoding: 'utf8',
              env: {}, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trimEnd() !== `${checkout.cwd}\n${checkout.base}`) throw new Error();
        verified = checkout;
      } catch { /* Persist the failed check before returning the error. */ }
      core.transaction(() => {
        const current = core.getDispatchContext(id);
        if (current?.status !== 'dispatched' || !authorize(evidence, 'report', work)) throw cardError('卡或派发已变更。');
        const proof = cardCheckMessage(current, checkout);
        core.insertMessage({ ...proof, id: `${proof.id}:${randomUUID()}`, to: proof.id,
          body: JSON.stringify(verified), deliveryContract: 'audit_only' });
      });
      if (!verified) cardError('首检未通过，请停工并提交 BLOCKED。');
    } else if (verb === 'report' || verb === 'handoff') {
      if (!assigned || !input.dispatch) cardError('需指定当前 Worker 的派发 ID。');
      const { wip, passed, pending, receipt } = input;
      if (verb === 'handoff') {
        if (![wip, passed, pending, input.path].every(value => value?.trim() && Buffer.byteLength(value) <= 2048))
          cardError('交接需要 WIP、已通过项、待验收项和制品路径。');
        record('handoff', JSON.stringify({ wip, passed, pending, path: input.path }), 'handoff');
      } else {
        const [head, summary, leftovers, extra] = (receipt ?? '').replace(/\r?\n$/, '').split(/\r?\n/);
        const [outcome, taskId] = head.split(' ');
        if (taskId !== id || head !== `${outcome} ${id}` || !['DONE', 'FAILED', 'BLOCKED'].includes(outcome) ||
            !summary?.trim() || !/^Leftovers & deviations: \S.*$/.test(leftovers ?? '') || extra !== undefined) cardError('回执必须使用原卡三行格式。');
        core.transaction(() => {
          if (outcome === 'BLOCKED') return record('blocked', receipt!, 'status');
          if (!hasCardCheck()) cardError('提交结果前须通过首检。');
          record('result', receipt!, 'status');
          const result = core.settleWorkerReport({ taskId: id, dispatchId: input.dispatch!,
            callerEvidence: evidence, outcome: outcome === 'DONE' ? 'succeeded' : 'failed', result: receipt! });
          if (result.action === 'rejected') cardError(result.reason);
        });
      }
    } else if (verb === 'accept') {
      if (!ownsRun() || dispatchSessionAddress(card.owner) !== address ||
          !['review', 'closed'].includes(card.state) || card.closeReason === 'dropped') cardError('只有负责人可验收当前已完成的派发。');
      store.close(id, 'accepted', actor.key);
    }
    const current = store.show(id)!;
    const dispatchStatus = dispatchId ? core.getDispatchContextById(dispatchId)?.status : undefined;
    const checked = hasCardCheck();
    const handoff = dispatchId && core.getMessageById(`${dispatchId}:card:handoff`)?.body;
    const blocked = dispatchId && core.getMessageById(`${dispatchId}:card:blocked`)?.body;
    return { id, runId, dispatchId, taskPath: card.taskPath, state: dispatchStatus === 'pending' ? 'needs-verification' : current.state,
      taskStatus: core.getTask(id)?.status, dispatchStatus, closeReason: current.closeReason, checkout, checked, handoff: handoff && JSON.parse(handoff),
      receipt: core.getTask(id)?.result ?? blocked, ...(warning && { warning }) };
  };
  const mailLifetime = new AbortController();
  type AddTodo = Parameters<NonNullable<typeof app.oa>['add']>[0];
  const rawOA = app.oa;
  const oaPorts: Pick<Orchestrator, 'oa'> = { oa: rawOA && { ...rawOA, add<Owner extends AddTodo['owner']>(input: AddTodo & { owner: Owner }) {
    if (input?.type === 'decision') throw new Error('Decision 请求必须使用 app.decisions');
    return rawOA.add<Owner>(input);
  } } };
  return Object.assign(app, live, oaPorts, { approved, roles, cards, decisions, status: readPorts.status, readPorts, usage: meter.read,
    mail: mailCommands(core, app.oa, roles, mailLifetime.signal), close: () => closing ??= (async () => {
    mailLifetime.abort();
    await Promise.allSettled(changing.values());
    await Promise.allSettled(ticks);
    try { await transport.close(); }
    finally { const entries = [...active.values()]; active.clear();
      try { meter.close(); } finally {
        await Promise.all(entries.map(async ({ session, stopReady, stopApproval, research }) => {
          stopReady?.(); stopApproval?.(); try { await session.dispose(); } finally { research?.close(); }
        }));
      }
    }
  })() });
}
