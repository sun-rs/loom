import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import agy from '../adapters/agy/index.mjs';
import claude from '../adapters/claude/index.mjs';
import codex from '../adapters/codex/index.mjs';
import opencode from '../adapters/opencode/index.mjs';
import { isTurn, writableAgent } from '../lib/agent-state/state.mjs';
import { readReply as readNativeReply } from '../lib/agent-state/transcript.mjs';
import { wireText } from './message.mjs';
import { readRequestBook } from '../tui/request-book.mjs';

const exec = promisify(execFile);
const adapters = new Map([agy, claude, codex, opencode].map(adapter => [adapter.id, adapter]));
export const addressPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const refusals = new Set(['blocked', 'status_mismatch', 'finished', 'not_found', 'human-active', 'frame-changed', 'draft_wait']);

export const hc = (command, ...args) => hcAt(process.env.LOOM_HC_BIN ?? 'hc', command, ...args);

export async function hcAt(executable, command, ...args) {
  try {
    const { stdout } = await exec(executable, [command, '--json', ...args], {
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (error) {
    let kind;
    try { kind = JSON.parse(error.stderr).error.kind; } catch { /* No structured refusal. */ }
    const detail = kind ?? error.code ?? 'unknown result';
    throw Object.assign(new Error(`hc ${command} ${args[0]}: ${detail}`), { kind });
  }
}

export function inputPlan(provider, requested) {
  const adapter = adapters.get(provider);
  const capabilities = adapter.capabilities;
  const mode = requested === 'steer' ? 'queue' : requested;
  if (mode === 'interrupt' && !(capabilities.interrupt && capabilities.resumeSamePane)) throw new Error('interrupt is unsupported');
  const plan = adapter.input.plan(mode);
  // The wrapper implements the text step and Enter as a single guarded transaction.
  const submit = plan.steps.findIndex(step => step.type === 'text');
  const text = plan.steps[submit];
  const enter = plan.steps[submit + 1];
  if (!text || !(text.submit || (enter?.type === 'key' && enter.key === 'enter'))) {
    throw new Error(`unsupported ${provider} submit plan`);
  }
  const stop = plan.steps.slice(0, submit).flatMap(step => step.type === 'keys' ? step.keys : step.type === 'key' ? [step.key] : []);
  return { mode: plan.mode, stop };
}

function sameTurn(frame, current) {
  if (frame?.pty) return Boolean(current?.pty && frame.sessionId === current.sessionId &&
    frame.since === current.since && frame.turnId === current.turnId);
  if (!frame || !current || current.hcTurn !== frame.hcTurn) return false;
  if (frame.turnId && current.turnId) return current.turnId === frame.turnId && current.sessionId === frame.sessionId;
  return current.since === frame.since;
}

function book(observation) {
  return observation.book ??= observation.tui?.bookPath ? readRequestBook(observation.tui.bookPath) : new Map();
}

function boundReply(message, snapshot, readReply, receiptOnly) {
  const row = snapshot.agent;
  if (message.attemptAt == null || !snapshot.sessionId) return;
  if (receiptOnly) {
    const expected = message.nativeAttempt?.sessionId ?? message.target.sessionId;
    if (!snapshot.transcriptPath || snapshot.provider !== message.target.provider || expected && expected !== snapshot.sessionId) return;
  } else if (!row || row.closed) return;
  const sentAt = message.attemptAt;
  const doneAt = Math.max(Date.now(), row?.observedAt ?? 0);
  const criteria = {
    sentAt, doneAt, sessionId: snapshot.sessionId, includeInput: true,
    prompt: wireText(message.id, (message.agentInput ?? message.wireBody ?? message.text).toWellFormed()),
  };
  const reply = receiptOnly ? readNativeReply(snapshot.provider, snapshot.transcriptPath, criteria) :
    readReply(row.address, { path: snapshot.transcriptPath, ...criteria });
  if (!Number.isFinite(reply?.inputAt) || reply.inputAt < sentAt || reply.inputAt > doneAt) return;
  const frame = row?.turnFrame;
  const advanced = writableAgent(row) && frame && isTurn(message.writeTurn) &&
    frame.turn > message.writeTurn && frame.seq > (message.writeSeq ?? -1) &&
    frame.at >= sentAt && frame.at <= doneAt;
  if (!receiptOnly && !reply.text && !advanced) return;
  const turnId = String(reply.nativeTurn ?? message.id);
  return { at: reply.inputAt, sessionId: snapshot.sessionId, turnId, inputId: message.id, payloadVerified: true,
    ...(reply.text && { completion: { at: reply.endedAt, sessionId: snapshot.sessionId, turnId, inputId: message.id,
      source: 'native transcript', body: reply.text, outcome: { kind: 'completed' } } }),
    ...(reply.abortedAt != null && { completion: { at: reply.abortedAt, sessionId: snapshot.sessionId, turnId, inputId: message.id,
      source: 'native transcript', noReply: true, outcome: { kind: 'aborted' } } }) };
}

export function tui(call, control, agent) {
  async function inspect(binding) {
    const terminal = await call('get', binding.addr);
    if (terminal.address !== binding.addr || terminal.created_ms !== binding.createdAt ||
      (binding.pid && terminal.pid !== binding.pid) || realpathSync(terminal.cwd) !== binding.cwd) {
      throw new Error(`pane identity changed: ${binding.addr}`);
    }
    const row = agent.lookup(binding, terminal) ?? null;
    const state = terminal.state === 'finished' ? 'finished' : row?.closed ? 'unknown' :
      writableAgent(row) ? 'idle' : row?.state === 'working' ? 'busy' : row?.state ?? 'unknown';
    const active = state === 'busy' && isTurn(row.turn) && Number.isFinite(row.workingSince ?? row.since) ?
      { hcTurn: row.turn, since: row.workingSince ?? row.since, sessionId: binding.sessionId } : undefined;
    return { events: [], terminal, provider: binding.provider, sessionId: binding.sessionId, transcriptPath: binding.transcriptPath,
      tui: binding.tui, agent: row, state, active };
  }

  return {
    inspect, sameTurn, plan: inputPlan,
    interruptOutcome(message, snapshot) {
      const receipt = book(snapshot).get(`abort:${message.id}`)?.receipt;
      if (receipt?.kind === 'confirmed') return { canceled: true };
    },
    nativeDelivery: (message, snapshot, { receiptOnly = false } = {}) => boundReply(message, snapshot, agent.readReply, receiptOnly),
    async interrupt(message, snapshot) {
      if (!snapshot?.tui?.socket) {
        throw Object.assign(new Error('TUI does not support guarded interruption'), { kind: 'input-refused' });
      }
      if (!sameTurn(message.active, snapshot.active)) {
        throw Object.assign(new Error('TUI turn changed before interruption'), { kind: 'blocked' });
      }
      const frame = await control(snapshot.tui, 'state', undefined, snapshot.terminal.address);
      if (frame.native?.sessionId !== snapshot.sessionId || frame.phase !== 'busy' ||
          frame.native.activeSince == null || !sameTurn(message.active, (await inspect(message.target)).active)) {
        throw Object.assign(new Error('TUI turn changed before interruption'), { kind: 'status_mismatch' });
      }
      const result = await control(snapshot.tui, 'interrupt', {
        id: message.id, generation: frame.host.generation, turnAt: frame.native.activeSince,
        sessionId: frame.native.sessionId, turnId: frame.native.activeTurn,
      }, snapshot.terminal.address);
      if (result.kind !== 'confirmed') {
        throw Object.assign(new Error(`TUI interrupt ${result.code ?? result.kind}`), {
          kind: result.kind === 'refused' ? 'blocked' : 'unconfirmed',
        });
      }
      return { confirmed: true };
    },
  };
}
