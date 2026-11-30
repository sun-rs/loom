import { mkdirSync } from 'node:fs';
import * as observe from '@botiverse/oar/observe';
import { view, watchHc } from './hc.mjs';
import { bindOar, followOarRelay, readOarReply } from './oar.mjs';
import { Current } from './state.mjs';
import { nativeTranscript, readReply as readNativeReply } from './transcript.mjs';

function publicRow(row) {
  const result = view(row);
  return { ...result, state: row.event?.state ?? null, observedAt: row.event?.at ?? null };
}

function nativeReply(cli, path, options) {
  try {
    if (!nativeTranscript(cli, path)) return null;
    const reply = readNativeReply(cli, path, options);
    if (!reply) return null;
    const u = reply.usage;
    const fields = {
      input: u.input_tokens,
      output: u.output_tokens,
      reasoning: u.reasoning_output_tokens,
      cacheRead: u.cached_input_tokens ?? u.cache_read_input_tokens ?? u.cache_read_tokens,
      cacheWrite: u.cache_creation_input_tokens ?? u.cache_write_tokens,
    };
    // Claude's JSONL input_tokens is the uncached part of the input.
    if (cli === 'claude' && Number.isSafeInteger(fields.input)) {
      fields.input += (fields.cacheRead ?? 0) + (fields.cacheWrite ?? 0);
    }
    const usage = Object.fromEntries(Object.entries(fields).filter(([, value]) => Number.isSafeInteger(value)));
    return { text: reply.text, usage: Object.keys(usage).length ? usage : null };
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The host retains ownership of the supplied Session objects. */
export function createAgentState({ directory, hc = {}, oar = [], relays = [] }) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const table = new Current('state', null, directory);
  const listeners = new Set();
  const sources = new Map();
  let controller;

  const snapshot = () => [...table.terminals.values()].map(publicRow);
  const publish = (event) => {
    for (const listener of listeners) listener(event);
  };
  const publishRow = row => publish({ type: 'status', row: publicRow(row) });
  for (const entry of oar) {
    const id = entry.id ?? entry.session.id;
    const address = `oar:${id}`;
    if (sources.has(address)) throw new Error(`重复的 OAR 地址 ${address}`);
    sources.set(address, { ...entry, observer: bindOar(table, { ...entry, id, observe, change: publishRow }) });
  }

  function start() {
    const active = new AbortController();
    controller = active;
    const signal = active.signal;
    const reportError = (source, error) => {
      if (!signal.aborted) publish({ type: 'source-error', source, code: error.code ?? error.name });
    };
    for (const { observer } of sources.values()) {
      if (signal.aborted) return;
      observer.connect();
      if (signal.aborted) observer.disconnect();
    }
    if (signal.aborted) return;
    if (hc !== false) {
      void watchHc(table, { ...hc, signal, change(event) {
        const row = table.terminals.get(event.address);
        if (row && ['native', 'snapshot-row'].includes(event.type)) publishRow(row);
        if (['disconnected', 'connected', 'removed', 'stream-error'].includes(event.type)) publish({ ...event, source: 'hc' });
      } }).catch(error => reportError('hc', error));
    }
    for (const path of relays) {
      void followOarRelay(table, path, { signal, change: publishRow }).catch(error => reportError('oar', error));
    }
  }

  function subscribe(listener, { signal } = {}) {
    if (signal?.aborted) return () => {};
    const receiver = event => listener(event);
    listeners.add(receiver);
    const stop = () => {
      signal?.removeEventListener('abort', stop);
      if (!listeners.delete(receiver) || listeners.size) return;
      controller?.abort();
      controller = undefined;
      for (const { observer } of sources.values()) observer.disconnect();
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      listener({ type: 'snapshot', rows: snapshot() });
      if (listeners.size && !controller) start();
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  }

  function readReply(address, { inputId, path, ...criteria } = {}) {
    const row = table.terminals.get(address);
    const source = sources.get(address);
    if (source && typeof inputId === 'string') {
      const session = source.session;
      const records = session.records();
      const request = records.find(record => record.kind === 'request' && record.direction === 'toRuntime' &&
        record.sessionId === session.id && record.agentPath.length === 0 &&
        record.body.kind === 'prompt' && record.body.inputId === inputId);
      const response = request && records.find(record => record.kind === 'response' &&
        record.sessionId === session.id && record.agentPath.length === 0 &&
        record.requestId === request.id && record.body.kind === 'accepted');
      const reply = response && readOarReply(session, observe,
        { kind: 'accepted', requestId: request.id, seq: request.seq, response }, inputId);
      if (reply) {
        const native = !reply.usage && path && nativeReply(source.cli, path, {
          sentAt: reply.startedAt, doneAt: reply.endedAt, prompt: request.body.input, sessionId: session.id,
        });
        return { inputId, text: reply.text, usage: reply.usage ?? (native?.text === reply.text ? native.usage : null) };
      }
      if (request) return null;
    }
    const cli = row?.event?.provider ?? row?.provider ?? source?.cli;
    return path && cli ? nativeReply(cli, path, { sessionId: row?.event?.sessionId, ...criteria }) : null;
  }

  return { subscribe, snapshot, readReply };
}
