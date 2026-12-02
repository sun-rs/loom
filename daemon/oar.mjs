import { nativeToolSidecars } from './activity-sidecars.mjs';
import { activityJournal } from './activity-history.mjs';
import { needsActivityWrapper, wrapWorkerActivity } from './activity-boundary.mjs';
import * as observe from '@botiverse/oar/observe';
import { agyAuthEvidence } from './agy-auth.mjs';
import { writableAgent } from '../lib/agent-state/state.mjs';
import { openOarSession } from '../lib/agent-session/lib/lifecycle.mjs';
import { claudeEnvironment } from '../lib/agent-session/lib/providers.mjs';
import { createOarObserver } from '../lib/agent-state/oar.mjs';
import { accountTime, parseClaudeRateLimitEvent } from '../lib/agent-accounts/adapters/accounts/passive.mjs';
import { approval, choice, codexPrompt, promptDetails } from '../adapters/prompt-state.mjs';
import { appendFileSync, constants, lstatSync, realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appRequestKind, antigravityRuntime, claudeRuntime, codexRuntime, createRuntimeRegistry, opencodeRuntime } from '@botiverse/oar';
import agy from '../adapters/agy/index.mjs';
import { preflightAgyAcp } from '../adapters/agy/acp.mjs';
import { stageAgyHooks } from '../adapters/agy/launch.mjs';
import claude from '../adapters/claude/index.mjs';
import codex from '../adapters/codex/index.mjs';
import { openCodeQuestionDeny, promptObserver } from '../adapters/opencode/index.mjs';
import { deliveryId, wireText } from '../inbox/message.mjs';
import { eventPath, jsonRows, prepareJournal } from './io.mjs';
import { nativeClaude, nativeWorkerExecutable, resolveClaudeExecutable, resolveNativeExecutable, workerBinaryKeys } from './executables.mjs';
import { recordWorkerExecutable } from './worker-executables.mjs';
import { hostWorkerEnvironment, hostWriteBoundary } from './host-worker.mjs';
import { captureOarTurnEnd, headAt } from './turn-heads.mjs';
import { codexConfiguration } from './codex-launch.mjs';
import { codexRefusal } from './codex-pipe-errors.mjs';
import { claudeMemoryArgs, codexDeveloperArgs, memoryLaunch } from '../lib/agent-memory/memory/launch-config.mjs';
import { claudeApiEnvKeys, claudeNetworkEnvKeys } from '../adapters/claude/launch.mjs';
import { allowNativeQuestions, claudeAuthMode, readProjectAccountsConfig } from '../cli/policy.mjs';
import { managedEnvironment } from './release.mjs';
import { seniorToolEnvironment } from './senior-tools.mjs';
import { integrationPs } from './integration-processes.mjs';
import { claudeProfiles } from '../lib/accounts/profiles.mjs';
import { checkClaudeBinding, locateClaudeSlotTranscript } from './claude-slot.mjs';
import { accountEnvironment, configuredAgyAccount, sandboxNativeWorker, workerEnvironment, workerNativeLogin,
  workerHcEnvironment, workerProviderEnvironment } from './worker-environment.mjs';

const registry = createRuntimeRegistry([codexRuntime, antigravityRuntime, opencodeRuntime, claudeRuntime]);
const adapters = { codex, agy, claude };
const rateFailure = new Set(['rate_limited', 'quota']);
const acpProviders = new Set(['agy', 'opencode']);
const activeEvents = new Set(['turn_active', 'user_message', 'text_delta', 'reasoning', 'tool_call_started', 'turn_ended']);
const installationVersions = new WeakMap();
const agyAuthLogs = new WeakMap();
const safeId = /^[0-9a-f-]{36}$/;

export function checkedTranscript(path, row) {
  if (typeof path !== 'string' || !path.startsWith('/') || !path.endsWith('.jsonl') ||
      /(?:^|[/\\])(?:\.env[^/\\]*|provider-homes|memories[^/\\]*|auth\.json)(?:[/\\]|$)/i.test(path)) return null;
  if (row) {
    const { cwd, cli, sessionId } = row;
    const native = cli === 'codex' ? path.endsWith(`-${sessionId}.jsonl`) && path.includes('/sessions/') :
      cli === 'claude' ? path.endsWith(`/${sessionId}.jsonl`) && path.includes('/projects/') :
        cli === 'agy' && path.includes(`/antigravity-cli/brain/${sessionId}/`) && /\/transcript(?:_full)?\.jsonl$/.test(path);
    if (!native && !path.startsWith(`${cwd}/`)) return null;
  }
  try { return realpathSync(path) === path && lstatSync(path).isFile() ? path : null; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

export async function openOar(row, project, resume, { account, beforeLaunch, codexHome } = {}) {
  if (row.cli === 'agy') {
    account ??= configuredAgyAccount(project, row.accountDir);
    row = { ...row, accountDir: account.configDir };
  }
  if (row.cli === 'claude' && account) {
    await checkClaudeBinding(claudeProfiles(readProjectAccountsConfig(project)), { ...row, account }, row.cwd);
  }
  const providerEnv = accountEnvironment(row.cli, account, row.claudeConfigDir);
  const runtime = registry.require(row.runtimeId);
  const executable = row.cli === 'claude' ? nativeClaude() : row.role === 'worker' ? nativeWorkerExecutable(row.cli) : undefined;
  const managed = managedEnvironment(project, row.addr, row.role);
  const host = Boolean(row.hostGrant);
  const freshHeadlessWorker = row.role === 'worker' && !resume;
  const isolated = host ? hostWorkerEnvironment(project, row) : workerEnvironment(row);
  if (host) Object.assign(isolated, await workerHcEnvironment(project));
  const login = host ? undefined : workerNativeLogin({ ...row, account });
  const guard = seniorToolEnvironment(project, row);
  const accountEnv = row.cli === 'codex' && row.accountDir ? { CODEX_HOME: row.accountDir } : {};
  const env = { HC_TERMINAL_ID: null, LOOM_SENIOR_TOOL_LOG: null, LOOM_SENIOR_TOOL_PROJECT: null,
    ...managed, ...isolated, ...workerProviderEnvironment(row), ...accountEnv, ...login, ...guard,
    ...(executable && { [workerBinaryKeys[row.cli]]: executable }) };
  let launchArgs;
  let agyWorkspace;
  let agyLog;
  let integration;
  const questions = !freshHeadlessWorker && allowNativeQuestions(project, row.role);
  if (row.cli === 'opencode' && (host || !questions || guard.LOOM_SENIOR_TOOL_LOG)) {
    const existing = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT ?? '{}');
    const permissions = Array.isArray(existing.permissions) ? existing.permissions : [];
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...existing,
      ...(!questions && { permissions: [...permissions, openCodeQuestionDeny] }),
      ...(host || guard.LOOM_SENIOR_TOOL_LOG ? { plugins: [...new Set([...(existing.plugins ?? []), promptObserver])] } : {}),
    });
  }
  const effectiveCodexHome = codexHome ?? row.codexHome;
  if (row.cli === 'codex') {
    if (effectiveCodexHome) env.CODEX_HOME = effectiveCodexHome;
    launchArgs = codexConfiguration(project, { ...row, ...(effectiveCodexHome && { codexHome: effectiveCodexHome }) }, managed, isolated, { freshHeadlessWorker });
  } else if (row.cli === 'agy') {
    Object.assign(env, providerEnv, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
    // The macOS worker already inherits Seatbelt. agy's inner sandbox tries
    // to generate profiles in the real login home before running a command.
    agyLog = host || login ? join(isolated.TMPDIR, `agy-${randomUUID()}.log`) :
      eventPath(project, row.addr).replace(/\.jsonl$/, `.${randomUUID()}.agy.log`);
    launchArgs = [host || login ? '--sandbox=false' : '--sandbox', '--log-file', agyLog];
    // Each resident already has its own OAR host. With an extra ACP worker,
    // agy routes OAuth to a shared native log instead of this launch's log.
    if (['leader', 'auditor', 'super'].includes(row.role)) launchArgs.push('--process-per-session=false');
  } else if (row.cli === 'claude') {
    Object.assign(env, claudeEnvironment(executable));
    Object.assign(env, providerEnv);
    if (account) env.CLAUDE_CODE_PROJECT_DIR_NAME = null;
    if (row.authMode === 'subscription' || claudeAuthMode(project, row.role) !== 'api-key') {
      for (const key of claudeApiEnvKeys) env[key] = null;
    }
    for (const key of claudeNetworkEnvKeys) delete env[key];
    if (host || login) env.CLAUDE_CODE_TMPDIR = isolated.TMPDIR;
    const { env: memoryEnv, claudeSettings } = memoryLaunch(row.cli, { ...row.memory,
      claudeSettings: row.fast === undefined ? {} : { fastMode: Boolean(row.fast) } });
    Object.assign(env, memoryEnv);
    for (const key of claudeNetworkEnvKeys) delete env[key];
    launchArgs = [...claudeMemoryArgs(), ...(Object.keys(claudeSettings).length ? ['--settings', JSON.stringify(claudeSettings)] : [])];
    if (freshHeadlessWorker) launchArgs.push('--permission-prompts=none');
  }
  try {
    if (row.cli === 'agy' && (host || guard.LOOM_SENIOR_TOOL_LOG)) {
      agyWorkspace = stageAgyHooks({ cwd: row.cwd, hookSink: host ? join(isolated.TMPDIR, 'agy-hooks.jsonl') : eventPath(project, row.addr),
        allowNativeQuestions: questions });
      launchArgs.push('--add-dir', agyWorkspace);
    }
    if (row.role === 'worker' && executable) recordWorkerExecutable(project, row, executable, 'probe');
    let installation = await runtime.installation({ env });
    if (installation.kind !== 'available') throw new Error(`${row.cli} unavailable: ${installation.reason ?? installation.kind}`);
    if (row.cli === 'opencode') Object.assign(env, memoryLaunch(row.cli, {
      ...row.memory, openCodeConfig: env.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT,
      openCodeNative: !/^(?:opencode\s+)?v?1\./u.test(installation.version ?? ''),
    }).env);
    if (row.cli === 'claude') {
      if (resolveClaudeExecutable(installation.command) !== executable) throw Object.assign(
        new Error('Claude must be launched through the CCP entry'), { code: 'ccp-required' });
      installation = { ...installation, command: executable };
    } else if (executable) {
      if (resolveNativeExecutable(installation.command) !== executable) throw new Error('Worker installation changed during probe');
      installation = { ...installation, command: executable };
    }
    if (row.cli === 'agy') await preflightAgyAcp(installation.command, row.cwd, env, launchArgs);
    if (host) installation = { ...installation, command: hostWriteBoundary(project, row,
      { ...isolated, ...providerEnv }, installation.command) };
    else if (login) installation = { ...installation, command: sandboxNativeWorker(project, row, { ...isolated, ...login, ...providerEnv }, isolated, installation.command) };
    else if (needsActivityWrapper(row)) installation = { ...installation, command: wrapWorkerActivity(isolated, installation.command) };
    integration = await integrationPs(row, isolated, managed.PATH);
    if (integration) {
      Object.assign(env, integration.env);
      if (row.cli === 'codex') launchArgs = codexConfiguration(project, { ...row, ...(effectiveCodexHome && { codexHome: effectiveCodexHome }) },
        { ...managed, ...integration.env }, isolated, { freshHeadlessWorker });
    }
    const { cwd, model, effort } = row;
    if (row.cli === 'codex') launchArgs.push(...codexDeveloperArgs(row.memory?.indexText));
    await beforeLaunch?.();
    if (row.role === 'worker' && executable) recordWorkerExecutable(project, row, executable, 'launch');
    const session = await openOarSession(runtime, installation, { cwd, model, effort, env: { ...env, ...providerEnv }, launchArgs,
      ...(row.cli === 'claude' && row.memory?.indexText && { appendSystemPrompt: row.memory.indexText }),
      ...(row.cli === 'claude' && !questions && { disallowedTools: ['AskUserQuestion'] }),
      ...(row.cli === 'codex' && { endTurnProcessesOnAbort: true }), ...(resume ? { resume } : {}) });
    installationVersions.set(session, installation.version);
    if (agyLog) agyAuthLogs.set(session, agyLog);
    if (agyWorkspace || integration) {
      const dispose = session.dispose.bind(session);
      session.dispose = async () => {
        try { return await dispose(); }
        finally {
          if (agyWorkspace) rmSync(agyWorkspace, { recursive: true, force: true });
          integration?.close();
        }
      };
    }
    return session;
  } catch (error) {
    if (agyWorkspace) rmSync(agyWorkspace, { recursive: true, force: true });
    integration?.close();
    throw error;
  }
}

export async function bindOarTranscript(session, row, account) {
  if (row.cli === 'claude' && account) {
    return checkedTranscript(await locateClaudeSlotTranscript({ ...row, sessionId: session.id }, account.configDir), row);
  }
  const reported = checkedTranscript(await session.nativeSessionFile?.(), row);
  if (reported) return reported;
  const configDir = account?.configDir ?? (row.cli === 'agy' ? row.accountDir : undefined);
  return checkedTranscript(await adapters[row.cli]?.transcript.locate({ cwd: row.cwd, sessionId: session.id,
    codexHome: account?.configDir, configDir }), row);
}

export function trackOar(project, row, session, onError, incarnation, onExit, accounts = {}) {
  const path = eventPath(project, row.addr);
  const rows = jsonRows(prepareJournal(path));
  let number = rows.reduce((max, event) => Math.max(max, event.turn ?? 0), 0);
  const streamId = randomUUID();
  let active;
  let pending;
  let nextHead;
  let seq = -1;
  let ordinal = 0;
  let failure = rows.findLast(event => ['stuck', 'recovered'].includes(event.type));
  failure = failure?.type === 'stuck' ? failure.reason : undefined;
  let suspending = false;
  const prompts = new Map();
  const cliVersion = installationVersions.get(session) ?? session.cliVersion;
  const accountBinding = { ...accounts.binding, cliVersion, sessionId: session.id, generation: incarnation ?? streamId };
  const priorIncident = rows.findLast(event => event.type === 'account-incident' && event.sessionId === session.id)?.incident;
  let accountIncident = priorIncident?.cleared_at ? undefined : priorIncident;
  let unsubscribeRaw;
  let unsubscribeActivity;
  let historyJournal;
  if (session.rawEvents) {
    try {
      historyJournal = activityJournal(project, row, onError);
      if (historyJournal) unsubscribeActivity = session.rawEvents(frame => {
        if (frame.sessionId !== session.id && !frame.agentPath?.length) return;
        if (frame.kind === 'frame' && Array.isArray(frame.body?.events) && frame.body.events.length) {
          const events = frame.body.events.map(event => event.kind === 'user_message' ? {
            ...event, kind: 'message_ended', role: 'user', messageId: event.nativeMessageId ?? event.inputId,
            text: event.input,
          } : event);
          const sidecars = nativeToolSidecars(row.cli, frame);
          historyJournal.append({ kind: frame.kind, streamId, seq: frame.seq, receivedAt: frame.receivedAt,
            agentPath: frame.agentPath, inputId: frame.inputId, body: { events }, ...(sidecars.length && { sidecars }) });
        } else if (frame.kind === 'request' && frame.direction === 'toApp' && frame.body?.kind === 'native') {
          historyJournal.append({ kind: frame.kind, streamId, seq: frame.seq, receivedAt: frame.receivedAt,
            direction: frame.direction, requestId: frame.id, body: { kind: frame.body.kind, type: frame.body.type } });
        }
      }, { sessionId: session.id, afterSeq: -1 });
    } catch { historyJournal?.close(); onError(new Error('Could not start the OAR activity journal')); }
  }
  let readingRaw = true;

  function stopRaw() {
    readingRaw = false;
    unsubscribeRaw?.();
    unsubscribeRaw = undefined;
  }

  function onRaw(frame) {
    if (!readingRaw || frame.kind !== 'frame' || frame.sessionId !== session.id ||
        !Array.isArray(frame.agentPath) || frame.agentPath.length) return;
    const diagnostics = [];
    const native = frame.body?.native;
    const observations = parseClaudeRateLimitEvent(native, { ...accountBinding, sequence: frame.seq,
      observedAt: frame.receivedAt, isReplay: true, observeAccountDiagnostics: batch => diagnostics.push(...batch) });
    if (incarnation && (observations.length || diagnostics.length)) {
      append(frame, 'account-evidence', { observations, diagnostics });
    } else {
      return Promise.all([
        observations.length && accounts.observeAccounts?.(observations),
        diagnostics.length && accounts.observeAccountDiagnostics?.(diagnostics),
      ]);
    }
  }

  const append = (event, type, fields = {}) => {
    if (seq !== event.seq) { seq = event.seq; ordinal = 0; }
    const item = { eventId: `${row.addr}:${streamId}:${seq}:${ordinal++}`, addr: row.addr, cwd: row.cwd,
      ...(incarnation && { incarnation, version: 1 }),
      streamId, seq, sessionId: session.id, at: event.receivedAt, type, ...fields };
    appendFileSync(path, JSON.stringify(item) + '\n', { mode: 0o600, flush: true,
      flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW });
    rows.push(item);
  };

  function onEvent(event) {
    if (event.agentPath.length || event.sessionId !== session.id) return;
    if (event.kind === 'app_request') {
      const kind = appRequestKind(event.type);
      if (kind === 'approval' || kind === 'question') {
        const request = session.records().findLast(record => record.kind === 'request' && record.id === event.requestId);
        const prompt = codexPrompt(event.type, request?.body?.native) ?? promptDetails(kind === 'approval' ? approval : choice);
        prompts.set(event.requestId, { ...prompt, since: event.receivedAt, cli: row.cli, source: 'native' });
      }
    } else if (event.kind === 'app_answered') prompts.delete(event.requestId);
    if (['turn_ended', 'exited', 'released'].includes(event.kind)) prompts.clear();
    if (event.kind === 'turn_started') {
      pending = { requestId: event.requestId, id: deliveryId(event.input), seq: event.seq };
      return;
    }
    if (event.kind === 'control_rejected' && pending?.requestId === event.requestId) {
      pending = undefined;
      return;
    }
    if (event.kind === 'exited' || event.kind === 'released' || event.kind.startsWith('compaction_')) {
      append(event, event.kind, event.kind.startsWith('compaction_') ? { outcome: event.outcome } :
        { suspending, ...(event.kind === 'exited' && { exitCode: event.exitCode ?? event.code }) });
      if (event.kind === 'exited' || event.kind === 'released') { stopRaw(); onExit?.(); }
    }
    if (event.kind === 'input_dropped' && event.inputId) {
      append(event, 'input-dropped', { inputId: event.inputId });
    }
    if (event.kind === 'usage') append(event, 'usage', { ...(active && { turn: active.turn, turnId: active.turnId }), usage: event.usage });
    if (!active && activeEvents.has(event.kind)) {
      const turn = ++number;
      const status = session.status().value;
      const sinceSeq = pending?.seq ?? status.sinceSeq ?? event.seq;
      const turnId = event.spanId ?? event.turnId ?? `${streamId}:${turn}`;
      const start = nextHead ?? headAt(row.cwd);
    active = { sinceSeq, turnId, turn, since: event.receivedAt, inputIds: new Set(), text: '' };
      append(event, 'turn-start', { turn, turnId, sinceSeq, ...start });
      nextHead = undefined;
    }
    if (!active) return;
    active.nativeTurnId ??= event.spanId ?? event.turnId;
    const { turnId, turn, sinceSeq } = active;
    const identified = [...(event.inputIds ?? []), event.inputId, event.kind === 'user_message' && deliveryId(event.input)]
      .filter(id => typeof id === 'string' && safeId.test(id));
    // Some ACP versions omit the input ID. Native activity in this exact
    // prompt slot proves the prompt took effect before its final response.
    const acpSlot = activeEvents.has(event.kind) && acpProviders.has(row.cli) &&
      pending?.id && sinceSeq === pending.seq;
    if (acpSlot && !identified.length && (event.kind !== 'turn_ended' || event.outcome.kind !== 'failed' ||
        rateFailure.has(event.outcome.failure))) {
      identified.push(pending.id);
    }
    if (acpSlot || ['turn_active', 'user_message', 'turn_ended'].includes(event.kind)) {
      for (const id of identified) {
        if (active.inputIds.has(id)) continue;
        active.inputIds.add(id);
        append(event, 'input-received', { inputId: id, turnId, turn, sinceSeq });
      }
    }
    if (event.kind === 'tool_call_started' && row.cli !== 'codex') active.text = '';
    if (event.kind === 'text_delta' && (row.cli !== 'codex' || event.phase === 'final_answer')) {
      if (event.messageId !== active.messageId) active.text = '';
      active.messageId = event.messageId;
      active.text += event.text;
    }
    if (['tool_call_started', 'tool_call_input', 'tool_call_ended'].includes(event.kind)) {
      append(event, event.kind, { turnId, turn, callId: event.callId, tool: event.toolName ?? event.tool,
        input: event.input, exitCode: event.exitCode, result: event.result, status: event.status,
        content: event.content?.filter(part => part.type === 'text') });
    }
    if (['text_delta', 'reasoning'].includes(event.kind) && !active.progress) {
      append(event, 'model-progress', { turn, turnId });
      active.progress = true;
    }
    if (event.kind !== 'turn_ended') return;
    const outcome = event.outcome;
    const reason = rateFailure.has(outcome.failure) ? 'rate-limit' : outcome.failure === 'auth' ? 'auth' : undefined;
    if (reason || accountIncident && outcome.kind === 'completed') {
      const observed_at = accountTime(event.receivedAt);
      const bucket = /^seven_day(?:_(?:opus|sonnet|haiku|fable))?$|^five_hour$/.test(outcome.rateLimitType) ?
        outcome.rateLimitType : undefined;
      const next = reason && { status: reason === 'auth' ? 'auth-expired' : 'quota-wait',
        observed_at, resets_at: accountTime(outcome.resetsAt) ?? accountTime(outcome.retryAt),
        ...(row.cli === 'claude' && bucket && { limit_id: 'claude', bucket }) };
      const incidents = [
        ...(accountIncident && (!next || accountIncident.status !== next.status || accountIncident.bucket !== next.bucket) ?
          [{ ...accountIncident, cleared_at: observed_at }] : []),
        ...(next ? [next] : []),
      ];
      accountIncident = next;
      if (incarnation || accountBinding.accountRef) {
        try { for (const incident of incidents) append(event, 'account-incident', { incident }); }
        catch { onError(new Error('Could not collect OAR account incident')); }
      }
      if (!incarnation && accountBinding.accountRef && incidents.length) {
        try {
          accounts.observeAccountIncidents?.(incidents.map(incident => ({
            cli: row.cli, account_ref: accountBinding.accountRef, session_id: row.addr, ...incident,
          })));
        } catch { onError(new Error('Could not collect OAR account incident')); }
      }
    }
    if (reason && failure !== reason) append(event, 'stuck', { reason, turn });
    if (!reason && failure) append(event, 'recovered', { reason: failure, turn });
    failure = reason;
    const text = outcome.kind === 'completed' && active.text.trim() ? active.text : null;
    const unconfirmed = outcome.kind === 'completed' && acpProviders.has(row.cli);
    append(event, 'turn-end', {
      turn, turnId, nativeTurnId: active.nativeTurnId, sinceSeq, outcome, inputIds: [...active.inputIds],
      ...captureOarTurnEnd(project, row),
      ...(outcome.kind === 'aborted' && { interruptedBy: active.interruptedBy ?? outcome.by ?? null }),
      finalReply: unconfirmed ? null : text,
      ...(unconfirmed && { unconfirmed: true, unconfirmedBody: text }),
    });
    active = pending = undefined;
  }

  let agentObservation;
  const statusObserver = typeof session.rawEvents === 'function' ? createOarObserver({
    session, observe, cli: row.cli, id: row.addr, streamId, initialTurn: number,
    emit: state => { agentObservation = state; },
    onError: error => { agentObservation = undefined; onError(error); },
  }) : undefined;
  try { statusObserver?.connect(); }
  catch (failure) { onError(failure); }

  let error;
  append({ seq: -1, receivedAt: Date.now() }, 'stream-opened',
    typeof cliVersion === 'string' && /^v?\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i.test(cliVersion) ? { cliVersion } : {});
  const unsubscribe = session.events(event => {
    if (error) return;
    try { onEvent(event); }
    catch (failure) { error ??= failure; onError(failure); }
  }, { cursor: { sessionId: session.id, afterSeq: session.records().at(-1)?.seq ?? -1 } });
  if (row.cli === 'claude' && (incarnation || accounts.observeAccounts || accounts.observeAccountDiagnostics) && session.rawEvents) {
    unsubscribeRaw = session.rawEvents(frame => {
      try { return onRaw(frame); }
      catch { onError(new Error('Could not collect Claude account evidence')); }
    }, { sessionId: session.id, afterSeq: -1 });
    if (!readingRaw) stopRaw();
  }
  function clearInactive() {
    if (!active) return;
    const { turn, turnId, sinceSeq } = active;
    append({ seq, receivedAt: Date.now() }, 'turn-unconfirmed', { turn, turnId, sinceSeq });
    active = pending = undefined;
  }
  return { session, provider: row.cli, streamId, rows, active: () => active, userPrompt: () => prompts.values().next().value, clearInactive, agentObservation: () => agentObservation,
    agyAuth: expected => agyAuthEvidence(agyAuthLogs.get(session), expected),
    unsubscribe: () => {
      statusObserver?.disconnect(); stopRaw(); unsubscribe(); unsubscribeActivity?.(); historyJournal?.close();
    },
    sampleInputHead: () => { nextHead = headAt(row.cwd); },
    noteAbort: () => {
      const turn = active;
      if (turn) turn.interruptedBy = 'loom';
      return () => { if (turn) delete turn.interruptedBy; };
    },
    error: () => error, suspend: () => { suspending = true; } };
}

export function oarSnapshot(runtime, events, ended, agent) {
  const status = runtime?.session.status().value;
  const contextUsage = runtime?.session.contextUsage?.()?.value;
  const userPrompt = (agent === undefined || agent?.state === 'blocked') && !ended && !status?.released && runtime?.userPrompt?.();
  const state = ended || status?.released ? 'finished' :
    agent === undefined ? userPrompt?.kind ?? (!status ? 'unknown' : status.kind === 'running' ? 'busy' : 'idle') :
      writableAgent(agent) ? 'idle' : agent?.closed ? 'unknown' : agent?.state === 'working' ? 'busy' : agent?.state ?? 'unknown';
  const current = runtime?.active();
  const active = status?.kind === 'running' && (agent === undefined || state === 'busy') ? {
    hcTurn: current?.turn ?? events.findLast(event => event.type === 'turn-start')?.turn ?? 0,
    streamId: runtime.streamId, sinceSeq: current?.sinceSeq ?? status.sinceSeq, turnId: current?.turnId,
    since: current?.since ?? status.lastEventAt,
  } : undefined;
  return { state, terminal: { turn: current?.turn ?? events.findLast(event => event.type === 'turn-end')?.turn ?? 0 },
    active, events, ...(userPrompt && { userPrompt }), ...(agent !== undefined && { agent }),
    runtimeStatus: status && (contextUsage ? { ...status, contextUsage } : status), streamId: runtime?.streamId };
}

export function oarEndedTurn(frame, observation) {
  const stop = observation.events.find(event => event.type === 'turn-end' &&
    event.streamId === frame.streamId && event.sinceSeq === frame.sinceSeq &&
    (!frame.turnId || event.turnId === frame.turnId));
  return stop && { at: stop.at, canceled: stop.outcome.kind === 'aborted' };
}

export function oarDelivery(message, observation, { boundOnly = false } = {}) {
  const stopping = message.phase === 'stopping';
  const action = stopping ? 'abort' : message.mode === 'steer' ? 'steer' : 'prompt';
  const attemptStream = message.received?.streamId ?? message.nativeAttempt?.streamId ?? observation.streamId;
  const sessionIdExpected = message.received?.sessionId ?? observation.row?.sessionId;
  const events = observation.events.filter(event => event.at >= (stopping ? message.stopAttemptAt : message.attemptAt) &&
    (!boundOnly || (!attemptStream || event.streamId === attemptStream) && (!sessionIdExpected || event.sessionId === sessionIdExpected)));
  const start = events.find(event => event.type === 'input-received' && event.inputId === message.id);
  const end = events.find(event => event.type === 'turn-end' && (event.inputIds?.includes(message.id) ||
    (start && start.turnId === event.turnId && start.streamId === event.streamId && start.sessionId === event.sessionId)));
  if (!start && !end) {
    const failure = events.find(event => event.type === 'input-failed' && event.inputId === message.id && event.action === action &&
      (!message.hostAttempt || event.incarnation === (stopping ? message.hostStopAttempt : message.hostAttempt)));
    if (failure) return { failed: failure.reason, at: failure.at };
    if (events.some(event => event.type === 'input-dropped' && event.inputId === message.id)) return { dropped: true };
    return;
  }
  const { at, sessionId, turnId, streamId } = start ?? end;
  return { at, sessionId, turnId, streamId, ...(boundOnly && { inputId: message.id }), ...(end && { completion: {
    at: end.at, sessionId, turnId, ...(boundOnly && { inputId: message.id }), nativeTurnId: end.nativeTurnId, nativeTurnIndex: end.turn,
    source: end.source ?? 'OAR turn-end', outcome: end.outcome,
    ...(end.unconfirmed || message.target?.provider && acpProviders.has(message.target.provider) && end.outcome.kind === 'completed' ?
      { noReply: true, unconfirmed: true, unconfirmedBody: end.unconfirmedBody ?? end.finalReply } :
      end.finalReply ? { body: end.finalReply } : { noReply: true }),
  } }) };
}

export async function oarControl(runtime, action, message, observation) {
  if (!runtime || runtime.error()) throw Object.assign(new Error('OAR session unavailable'), { kind: 'blocked' });
  const { session } = runtime;
  const snapshot = oarSnapshot(runtime, runtime.rows, false);
  const guarded = action !== 'prompt';
  if (guarded && (!snapshot.active || snapshot.active.sinceSeq !== message.active?.sinceSeq ||
      snapshot.active.streamId !== message.active.streamId)) {
    throw Object.assign(new Error('Target turn has ended'), { kind: action === 'steer' ? 'steer-unavailable' : 'status_mismatch' });
  }
  if (action === 'steer' && !session.steer) {
    throw Object.assign(new Error('Steer unavailable'), { kind: 'steer-unavailable' });
  }
  if (!guarded) {
    const writable = Object.hasOwn(observation, 'agent') ?
      writableAgent(runtime.agentObservation?.() ?? (session.rawEvents ? null : observation.agent)) :
      snapshot.state === 'idle' && observation.state === 'idle';
    if (!writable) throw Object.assign(new Error('Session busy'), { kind: 'status_mismatch' });
    runtime.clearInactive();
    runtime.sampleInputHead();
  }
  const undoAbort = action === 'abort' ? runtime.noteAbort?.() : null;
  let result;
  try {
    result = action === 'abort' ? await session.abort() :
      await session[action](deliveryId(message.text) ? message.text.toWellFormed() :
        wireText(message.id, message.text.toWellFormed()), { inputId: message.id });
  } catch (error) {
    undoAbort?.();
    throw error;
  }
  if (result.kind === 'accepted') return result;
  undoAbort?.();
  const native = result.response?.body?.native;
  const mapped = runtime.provider === 'codex' && native && codexRefusal(
    { prompt: 'turn/start', steer: 'turn/steer', abort: 'turn/interrupt' }[action], native);
  const kind = mapped || (action === 'steer' && ['unsupported', 'no_active_turn'].includes(result.code) ? 'steer-unavailable' :
    ['busy', 'no_active_turn', 'disposed'].includes(result.code) ? 'status_mismatch' :
      ['runtime_exited', 'runtime_refused', 'error'].includes(result.code) ? undefined : 'input-refused');
  throw Object.assign(new Error(`OAR ${action}: ${result.code}`), { kind });
}
