import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { eventPath, readText, writeState } from './io.mjs';
import { startupPassed, startupProbe, waitForTurn } from './smoke-turn.mjs';
import { hostUUID } from './host-control.mjs';
import { activeRelease, upgradeState } from './release.mjs';
import { lookup, readInbox } from '../inbox/store.mjs';
import { CODEX_MODEL } from '../lib/agent-session/lib/providers.mjs';
import { projectIndex, projectOwnsSession, runtimeDirectory } from '../cli/project.mjs';

const seniorRoles = ['leader', 'auditor'];
export const releaseCanaryTimeoutMs = 600_000;
const nativeExitStatuses = ['failed', 'refused', 'cancelled', 'corrupted'];

const taskFor = id => 'CANARY-' + id;
const seniorPrompt = id => 'Read-only Loom release check ' + id + '.';

async function cancelPending(call, message) {
  if (message && !message.received && !message.completion && !nativeExitStatuses.includes(message.phase)) {
    try { await call('delivery-admin', { action: 'cancel', id: message.id, reason: 'Release canary ended' }); }
    catch (error) { if (error.code !== 'state-conflict') throw error; }
  }
}

async function runReleaseCanary(project, upgrade, call, ownerSignal) {
  const remaining = upgrade.finishedAt + releaseCanaryTimeoutMs - Date.now();
  const timeout = new Error('Release canary exceeded ten minutes');
  if (remaining <= 0) return { status: 'failed', error: timeout.message };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timeout), remaining);
  const signal = AbortSignal.any([ownerSignal, controller.signal]);
  const rpc = async (command, args) => {
    signal.throwIfAborted();
    const result = await call(command, args);
    signal.throwIfAborted();
    return result;
  };
  const task = taskFor(upgrade.id);
  const index = projectIndex(project);

  async function probeWorker(result) {
    let addr;
    try {
      let started;
      for (;;) {
        try {
          started = await rpc('spawn', { role: 'worker', cli: 'codex', mode: 'headless', tier: 'sandbox',
            model: CODEX_MODEL, effort: 'low', cwd: project, task, wave: task, prompt: startupProbe });
          break;
        } catch (error) {
          if (error.code !== 'worker-capacity') throw error;
          await delay(500, undefined, { signal });
        }
      }
      addr = started.session?.addr;
      result.addr = addr;
      result.deliveryId = started.deliveryId;
      if (!addr || !started.deliveryId || started.workerTier !== 'sandbox' || started.session.cli !== 'codex' ||
          started.session.backend !== 'headless') throw new Error('Sandbox Codex launch receipt mismatch');
      const proof = await waitForTurn(eventPath(project, addr), started.deliveryId, signal, releaseCanaryTimeoutMs);
      if (!startupPassed(proof)) throw new Error('Sandbox Codex did not complete the turn with exactly OK');
      for (;;) {
        const { activity } = await rpc('activity-history', { target: addr, view: 'query', kind: 'messages', limit: 20 });
        const answer = activity.items.find(item => item.summary === 'assistant' && item.preview.trim() === 'OK');
        if (answer) {
          result.historySeq = answer.loomSeq;
          return;
        }
        await delay(500, undefined, { signal });
      }
    } finally {
      // A launch can reach the daemon even if its reply is lost.
      addr ??= index.query({ task, endedAt: null })[0]?.addr;
      if (addr && index.query({ addr, endedAt: null }).length) {
        try { await call('stop', { target: addr }); }
        catch (error) { if (index.query({ addr, endedAt: null }).length) throw error; }
      }
    }
  }

  async function probeSenior(result) {
    const id = randomUUID();
    const token = 'OK ' + randomUUID();
    result.deliveryId = id;
    try {
      const sent = await rpc('send', { target: result.addr, mode: 'queue', expectReply: true, id,
        text: seniorPrompt(upgrade.id) + ' Use no tools, make no changes and reply with exactly ' + token });
      if (sent.deliveryId !== id || sent.addr !== result.addr || sent.redirectedTo) throw new Error('Senior delivery receipt mismatch');
      for (;;) {
        signal.throwIfAborted();
        const message = lookup(project, id);
        if (message && nativeExitStatuses.includes(message.phase)) throw new Error(`Senior delivery ${message.phase}`);
        if (message?.completion) {
          if (message.target.addr !== result.addr || !message.received || message.completion.unconfirmed ||
              message.completion.body?.trim() !== token) throw new Error('Senior reply did not match the delivery challenge');
          return;
        }
        await delay(500, undefined, { signal });
      }
    } finally {
      await cancelPending(call, lookup(project, id));
    }
  }

  const run = async (result, probe) => {
    try { await probe(result); result.status = 'passed'; }
    catch (error) {
      result.status = 'failed';
      result.error = error.name === 'AbortError' && signal.aborted ? signal.reason.message : error.message;
      controller.abort(error);
    }
    return result;
  };
  try {
    const { roles } = await rpc('board');
    const live = new Set(index.query({ endedAt: null }).filter(row => projectOwnsSession(project, row)).map(row => row.addr));
    const seniors = seniorRoles.flatMap(role => {
      const active = roles.filter(row => row.role === role && live.has(row.addr) && !row.awaitingHandover);
      return active.length ? active.map(({ addr, cli }) => run({ role, addr, cli }, probeSenior)) :
        [{ role, status: 'skipped', reason: 'No on-duty session' }];
    });
    const checks = await Promise.all([run({ role: 'worker', cli: 'codex', tier: 'sandbox' }, probeWorker), ...seniors]);
    const failed = checks.find(row => row.status === 'failed');
    return failed ? { status: 'failed', checks, error: failed.error } : { status: 'passed', checks };
  } catch (error) {
    return { status: 'failed', error: error.message };
  } finally { clearTimeout(timer); }
}

const canaryPath = (project, id) => join(runtimeDirectory(project), `release-canary-${id}.json`);

function saveCanary(project, row) {
  writeState(canaryPath(project, row.upgrade.id), JSON.stringify(row));
  return row;
}

export function readReleaseCanary(project, id) {
  if (!hostUUID.test(id ?? '')) return;
  const row = JSON.parse(readText(canaryPath(project, id), 'null'));
  if (!row?.rollback) return row ?? undefined;
  const rollback = upgradeState(project);
  if (rollback?.id === row.rollback.id && rollback.canaryUpgradeId === id && rollback.phase === 'committed') {
    return { ...row, rollback: { ...row.rollback, status: 'rolled-back', finishedAt: rollback.finishedAt } };
  }
  return row;
}

export function stageReleaseCanary(project, upgrade) {
  if (upgrade && !upgrade.restart && !upgrade.rollback && hostUUID.test(upgrade.id) && !readReleaseCanary(project, upgrade.id)) {
    return saveCanary(project, { upgrade, status: upgrade.noCanary ? 'skipped' : 'pending',
      ...(upgrade.noCanary && { reason: '--no-canary' }) });
  }
}

export function finalizeCanaryRollback(project, { id, canaryUpgradeId, phase, finishedAt }) {
  const row = readReleaseCanary(project, canaryUpgradeId);
  if (phase === 'committed' && row?.rollback?.id === id) {
    saveCanary(project, { ...row, rollback: { ...row.rollback, status: 'rolled-back', finishedAt } });
  }
}

export function canaryAlertUpgradeId(subject) {
  const id = typeof subject === 'string' && /^Release canary ([^ ]+) failed for /.exec(subject)?.[1];
  return hostUUID.test(id || '') ? id : undefined;
}

export function findCanaryAlert(todos, id) {
  return todos.find(todo => (todo.kind ?? todo.type) === 'release-canary' &&
    (canaryAlertUpgradeId(todo.subject) ?? canaryAlertUpgradeId(todo.text)) === id);
}

export async function deliverCanaryAlert(project, id, call, owns) {
  const row = readReleaseCanary(project, id);
  if (row?.status !== 'failed' || row.rollback?.status !== 'rolled-back' || row.todoId || !owns()) return;
  const reason = (row.error ?? 'Probe failed').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 300).trimEnd();
  const subject = `Release canary ${id} failed for ${row.upgrade.target.root}. Check rollback and investigate: ${reason}`;
  try {
    const { todos } = await call('todo', { action: 'list', owner: 'super', all: true });
    // Older daemons preserve the canary ID in the subject and allocate their own todo ID.
    const existing = findCanaryAlert(todos, id);
    if (!owns()) return;
    const todo = existing ?? (await call('todo', { action: 'add', owner: 'super', kind: 'release-canary', due: '1s', subject })).todo;
    if (typeof todo?.id !== 'string' || !todo.id.trim()) throw new Error('Super todo receipt is missing its ID');
    if (owns()) {
      const latest = readReleaseCanary(project, id);
      const alert = { ...latest.alert, status: 'sent' };
      delete alert.lastError;
      saveCanary(project, { ...latest, todoId: todo.id, alert });
    }
  } catch (error) {
    const latest = readReleaseCanary(project, id);
    if (owns() && !latest.todoId) {
      saveCanary(project, { ...latest, alert: { ...latest.alert, status: 'pending', lastError: error.message } });
    }
    throw error;
  }
}

const pendingRollback = () => ({ id: randomUUID(), status: 'pending' });
const pendingAlert = { status: 'pending' };

export function createReleaseCanary(project, { call, rollback, canNotifyRollback = () => true, report = console.error }) {
  const controller = new AbortController();
  let job, rollbackOwner, running, rollbackRetryAt = 0, alertRetryAt = 0;
  const save = fields => { job = saveCanary(project, { ...job, ...fields }); };
  const owns = () => !controller.signal.aborted && activeRelease(project)?.upgradeId === (rollbackOwner ?? job.upgrade.id);
  const fail = result => save({ rollback: pendingRollback(), alert: { ...job.alert, ...pendingAlert }, ...result });

  async function advanceRollback(id) {
    const latest = upgradeState(project);
    const attempt = job.rollback;
    if (attempt.status === 'rolled-back' || latest?.id === attempt.id && ['switching', 'committed'].includes(latest.phase)) return;
    if (latest?.id === attempt.id && latest.phase === 'failed' && !latest.recoveryPending) save({ rollback: pendingRollback() });
    if (job.interrupted) {
      const cleanup = async () => {
        for (const row of projectIndex(project).query({ task: taskFor(id), endedAt: null })) {
          await call('stop', { target: row.addr });
        }
        for (const message of readInbox(project).messages.filter(row => row.text?.startsWith(seniorPrompt(id)))) {
          await cancelPending(call, message);
        }
      };
      await cleanup().catch(error => report(`Release canary ${id} cleanup: ${error.message}`));
    }
    if (owns()) await rollback(id, job.rollback.id);
  }

  async function advance() {
    if (job.status === 'pending') {
      save({ status: 'running' });
      const result = await runReleaseCanary(project, job.upgrade, call, controller.signal);
      if (!owns()) return;
      if (result.status === 'failed') fail(result);
      else save(result);
    }
    if (job.status !== 'failed' || !owns()) return;
    const { id } = job.upgrade;
    if (!rollbackOwner && Date.now() >= rollbackRetryAt) {
      if (!job.rollback || !job.alert && !job.todoId) save({ rollback: job.rollback ?? pendingRollback(),
        ...(!job.todoId && { alert: job.alert ?? pendingAlert }) });
      await advanceRollback(id).catch(error => {
        rollbackRetryAt = Date.now() + 1000;
        report(`Release canary ${id} rollback: ${error.message}`);
      });
    }
    if (owns() && !job.todoId && Date.now() >= alertRetryAt) {
      job = readReleaseCanary(project, id);
      // A reminder call may hang. Wait until no rollback attempts remain.
      if (job.rollback?.status !== 'rolled-back') return;
      try {
        if (!rollbackOwner || await canNotifyRollback(rollbackOwner)) await deliverCanaryAlert(project, id, call, owns);
        else alertRetryAt = Date.now() + 1000;
      } catch (error) {
        alertRetryAt = Date.now() + 1000;
        report(`Release canary ${id} alert: ${error.message}`);
      }
      job = readReleaseCanary(project, id);
    }
  }

  return {
    activate(upgrade, activeId, canaryUpgradeId) {
      const rolledBack = canaryUpgradeId ?? (upgrade?.id === activeId && upgrade?.phase === 'committed' && upgrade.canaryUpgradeId);
      if (rolledBack) {
        job = readReleaseCanary(project, rolledBack);
        if (job?.rollback?.id !== activeId) job = undefined;
        rollbackOwner = activeId;
        return;
      }
      const committed = upgrade?.id === activeId && upgrade?.phase === 'committed' && !upgrade.restart && !upgrade.rollback;
      job = readReleaseCanary(project, activeId) ?? (committed && stageReleaseCanary(project, upgrade));
      if (!job) return;
      if (committed && job.upgrade.phase !== 'committed') save({ upgrade });
      if (job.status === 'running') fail({ status: 'failed', interrupted: true, error: 'Daemon stopped while the release canary was running' });
    },
    tick() {
      if (running || !job || !['pending', 'failed'].includes(job.status) || !owns() ||
          (rollbackOwner || job.rollback?.status === 'rolled-back') && job.todoId) return running;
      running = advance().catch(error => {
        if (owns()) report(`Release canary ${job.upgrade.id}: ${error.message}`);
      }).finally(() => { running = undefined; });
      return running;
    },
    close() { controller.abort(new Error('Daemon is stopping')); },
  };
}
