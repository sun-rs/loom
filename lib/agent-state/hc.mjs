import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { apps, hcEnvelope, hcSnapshotEvent, isTurn, oscEvent, terminalAddress } from './state.mjs';

const exec = promisify(execFile);
const hc = 'hc';
const providerFor = app => typeof app === 'string' ? (Object.hasOwn(apps, app) ? apps[app] : app) : null;
const matches = (row, label) => !label || row.labels?.[label.name] === label.value;

export async function readHcTerminal(address, { signal, binary = hc } = {}) {
  if (!terminalAddress.test(address)) throw new Error('无效的终端地址');
  const { stdout } = await exec(binary, ['get', '--json', address], { timeout: 5000, signal });
  const row = JSON.parse(stdout);
  if (row.address !== address || !isTurn(row.created_ms)) throw new Error('无效的 hc get 快照');
  return row;
}

export function reconcileHc(table, snapshot, at, { label, accept = () => true, change = () => {} } = {}) {
  if (!isTurn(snapshot?.seq) || !Array.isArray(snapshot.terminals)) throw new Error('缺少 hc 订阅快照');
  const live = snapshot.terminals.filter(row => row.state === 'live' && terminalAddress.test(row.address) && matches(row, label) && accept(row));
  const addresses = new Set(live.map(row => row.address));
  for (const row of table.terminals.values()) {
    if (row.source === 'hc' && !addresses.has(row.address)) {
      table.retire(row.address, at);
      change({ type: 'removed', address: row.address, at });
    }
  }
  for (const row of live) updateTerminal(table, row, at, snapshot.seq, change);
}

function updateTerminal(table, row, at, seq, change) {
  const { address, created_ms: created, turn } = row;
  let previous = table.terminals.get(address);
  if (created != null && previous?.created != null && previous.created !== created) {
    table.retire(address, at);
    previous = undefined;
  }
  const provider = providerFor(row.status?.app ?? row.labels?.['loom-tui-provider']);
  table.register({ address, created, pid: row.pid, loomAddr: row.labels?.['loom.session'], source: 'hc', provider });
  const event = hcSnapshotEvent(row, at, seq);
  if (event) {
    table.apply(event, { reconcile: true });
  } else {
    table.clearStatus(address, { turn: Math.max(previous?.event?.turn ?? previous?.turn ?? 0, turn ?? 0), seq });
  }
  change({ type: 'snapshot-row', at, ...view(table.terminals.get(address), turn) });
}

export function view(row, turn) {
  return { address: row.address, source: row.source, cli: row.event?.provider ?? row.provider,
    state: row.event?.state ?? 'unknown', kind: row.event?.kind ?? null, turn: row.event?.turn ?? row.turn ?? turn ?? null,
    ...(row.turnFrame && { turnFrame: row.turnFrame }),
    since: row.event?.since ?? null, seq: row.event?.seq ?? row.seq ?? null,
    ...(row.event?.sessionId && { sessionId: row.event.sessionId }),
    ...(row.event?.streamId && { streamId: row.event.streamId }),
    ...(row.event?.closed && { closed: true }),
    ...(row.event?.failure && { failure: row.event.failure }),
    ...(row.event?.requestId && { requestId: row.event.requestId }),
    ...(row.event?.outcome && { outcome: row.event.outcome }),
    ...(row.event?.records && { records: row.event.records }) };
}

const topology = new Set(['added', 'created', 'started', 'started_terminal', 'terminal', 'terminal_opened',
  'labels', 'label', 'foreground', 'restarted', 'revived']);
const removed = new Set(['finished', 'exited', 'removed', 'closed']);

export async function watchHc(table, { label, accept = () => true, signal, change = () => {}, binary = hc } = {}) {
  const args = ['events', '--json', ...(label ? ['--label', `${label.name}=${label.value}`] : [])];
  let retryMs = 100;
  while (!signal?.aborted) {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'], signal });
    const ended = new Promise(resolve => {
      let error;
      child.once('error', value => { error = value; });
      child.once('close', (code, killedBy) => resolve({ code, killedBy, error: error?.code }));
    });
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let cursor = null;
    try {
      for await (const line of input) {
        const at = Date.now();
        const frame = JSON.parse(line);
        if (cursor == null) {
          reconcileHc(table, frame, at, { label, accept, change });
          cursor = frame.seq;
          retryMs = 100;
          change({ type: 'connected', at, pid: child.pid, seq: cursor });
          continue;
        }
        const wire = hcEnvelope(frame);
        if (!wire || !isTurn(wire.seq) || wire.seq <= cursor) continue;
        // The cursor is global and filtered out events legitimately leave gaps.
        cursor = wire.seq;
        const { terminal: address, type, data } = wire;
        if (!terminalAddress.test(address ?? '')) continue;
        const prior = table.terminals.get(address);
        if (removed.has(type)) {
          if (prior?.source === 'hc') {
            table.retire(address, at);
            change({ type: 'removed', at, address });
          }
          continue;
        }
        if (topology.has(type) || (!prior && ['status', 'turn'].includes(type))) {
          const row = await readHcTerminal(address, { binary, signal }).catch(() => null);
          if (signal?.aborted) break;
          if (row?.state === 'live' && matches(row, label) && accept(row) && (!prior || prior.created !== row.created_ms ||
              (row.status?.app && prior.provider !== providerFor(row.status.app)))) {
            // terminal.get can be ahead of this queued event. Resubscribe to obtain an atomic cursor.
            break;
          }
          if (prior && row && (!matches(row, label) || !accept(row))) {
            table.retire(address, at);
            change({ type: 'removed', at, address });
          }
          continue;
        }
        if (!prior) continue;
        const event = oscEvent(frame, at);
        if (type === 'status' && !event) {
          const provider = data?.reported !== false && providerFor(data?.status?.app);
          if (provider && prior.provider && provider !== prior.provider) break;
          if (wire.seq <= (prior.event?.seq ?? prior.seq ?? -1)) continue;
          table.clearStatus(address, { seq: wire.seq });
          change({ type: 'native', at, ...view(table.terminals.get(address)) });
          continue;
        }
        if (!event) continue;
        if (event.provider && prior.provider && event.provider !== prior.provider) break;
        const next = table.apply(event);
        if (next) change({ type: 'native', at, signal: event.signal, ...view(next) });
      }
    } catch (error) {
      if (!signal?.aborted) change({ type: 'stream-error', at: Date.now(), error: error.code ?? error.name });
    } finally {
      input.close();
      child.kill();
      const result = await ended;
      if (!signal?.aborted) change({ type: 'disconnected', at: Date.now(), ...result });
    }
    if (signal?.aborted) break;
    await delay(retryMs, undefined, { signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
    retryMs = Math.min(2000, retryMs * 2);
  }
}
