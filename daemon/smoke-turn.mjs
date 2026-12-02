import { existsSync, watch } from 'node:fs';
import { dirname } from 'node:path';
import { jsonRows, readText } from './io.mjs';

export const startupProbe = 'This is a Loom release smoke test. Reply with exactly OK and use no tools.';

export function waitForChange(directory, read, { signal, label, ms = 120_000 }) {
  signal.throwIfAborted();
  return new Promise((done, reject) => {
    function finish(error, value) {
      watcher.close();
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else done(value);
    }
    function check() {
      try { const value = read(); if (value) finish(null, value); }
      catch (error) { finish(error); }
    }
    const abort = () => finish(signal.reason);
    const watcher = watch(directory, check);
    watcher.once('error', finish);
    const timer = setTimeout(() => finish(new Error(`${label} timed out`)), ms);
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

export function journal(path) {
  return jsonRows(readText(path));
}

function turnEvidence(events, id) {
  const input = events.find(row => row.type === 'input-received' && row.inputId === id);
  const end = events.find(row => row.type === 'turn-end' && (row.inputIds?.includes(id) ||
    input && row.turnId === input.turnId && row.streamId === input.streamId));
  if (end) return { end, events: events.filter(row => row.turnId === end.turnId && row.streamId === end.streamId) };
  const exit = events.find(row => row.type === 'exited');
  if (exit) throw new Error(`Native session exited ${exit.exitCode ?? 'without an exit code'} before replying`);
}

export async function waitForTurn(path, id, signal, ms) {
  const options = { signal, label: id, ms };
  if (!existsSync(path)) await waitForChange(dirname(path), () => existsSync(path), options);
  // On macOS an appending writer may only notify a watcher on the journal.
  return waitForChange(path, () => turnEvidence(journal(path), id), options);
}

export function startupPassed({ end, events }) {
  return end.outcome?.kind === 'completed' && end.finalReply?.trim() === 'OK' &&
    !events.some(event => event.type === 'tool_call_started');
}
