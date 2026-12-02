import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { eventPath } from '../daemon/io.mjs';
import { request } from '../daemon/rpc.mjs';
import { startupPassed, startupProbe, waitForTurn } from '../daemon/smoke-turn.mjs';
import { lookup } from '../inbox/store.mjs';
import { CODEX_MODEL } from '../lib/agent-session/lib/providers.mjs';
import { projectIndex, projectOwnsSession } from './project.mjs';

const seniorRoles = ['leader', 'auditor'];
const canaryTimeoutMs = 600_000;
const nativeExitStatuses = ['failed', 'refused', 'cancelled', 'corrupted'];

export async function runReleaseCanary(project, upgradeId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Release canary exceeded ten minutes')), canaryTimeoutMs);
  const { signal } = controller;
  const deadline = performance.now() + canaryTimeoutMs;
  const rpc = (command, args, timeout = 30_000) => {
    signal.throwIfAborted();
    return request(project, command, args, { timeout: Math.max(1, Math.min(timeout, deadline - performance.now())) });
  };
  const task = 'CANARY-' + upgradeId;
  const index = projectIndex(project);

  async function probeWorker(result) {
    let addr;
    try {
      const started = await rpc('spawn', { role: 'worker', cli: 'codex', mode: 'headless', tier: 'sandbox',
        model: CODEX_MODEL, effort: 'low', cwd: project, task, wave: task, prompt: startupProbe }, 180_000);
      addr = started.session?.addr;
      result.addr = addr;
      result.deliveryId = started.deliveryId;
      if (!addr || !started.deliveryId || started.workerTier !== 'sandbox' || started.session.cli !== 'codex' ||
          started.session.backend !== 'headless') throw new Error('Sandbox Codex launch receipt mismatch');
      const proof = await waitForTurn(eventPath(project, addr), started.deliveryId, signal, canaryTimeoutMs);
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
        await request(project, 'stop', { target: addr });
      }
    }
  }

  async function probeSenior(result) {
    const id = randomUUID();
    const token = 'OK ' + randomUUID();
    result.deliveryId = id;
    try {
      const sent = await rpc('send', { target: result.addr, mode: 'queue', expectReply: true, id,
        text: 'Read-only Loom release check. Use no tools, make no changes and reply with exactly ' + token });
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
      const pending = lookup(project, id);
      if (pending && !pending.received && !pending.completion && !nativeExitStatuses.includes(pending.phase)) {
        await request(project, 'delivery-admin', { action: 'cancel', id, reason: 'Release canary ended' });
      }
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
    return { status: checks.some(row => row.status === 'failed') ? 'failed' : 'passed', checks };
  } catch (error) {
    return { status: 'failed', error: error.message };
  } finally { clearTimeout(timer); }
}
