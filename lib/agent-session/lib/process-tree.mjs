import { command, fail, until } from './system.mjs';

async function processRows() {
  const result = await command('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,uid=,stat=,lstart=,comm=']);
  if (result.code !== 0 || !result.stdout.trim()) throw fail('process-snapshot-unavailable');
  const rows = new Map();
  for (const line of result.stdout.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line);
    if (!row) continue;
    const [, pid, ppid, pgid, uid, state, start, executable] = row;
    if (Number(uid) === process.getuid() && pid !== String(process.pid) && !state.startsWith('Z')) {
      rows.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), start, executable });
    }
  }
  return rows;
}

export async function watchTree(rootPid) {
  const first = await processRows();
  const root = first.get(rootPid);
  if (!root) throw fail('process-root-unavailable');
  const owned = new Map([[rootPid, root]]);
  let pending;
  const same = (old, current) => old?.start === current.start && old?.executable === current.executable;
  function inspect(rows) {
    const live = new Map();
    for (const row of rows.values()) {
      const previous = owned.get(row.pid);
      if (same(previous, row) ||
          // The launch PID can still be between /usr/bin/env and native exec.
          (row.pid === rootPid && previous?.start === row.start && previous.ppid === row.ppid && previous.pgid === row.pgid)) {
        live.set(row.pid, row);
      }
    }
    let size;
    do {
      size = live.size;
      const groups = new Set([...live.values()].filter(row => row.pid === row.pgid).map(row => row.pgid));
      for (const row of rows.values()) {
        if (live.has(row.ppid) || groups.has(row.pgid)) live.set(row.pid, row);
      }
    } while (live.size !== size);
    for (const row of live.values()) owned.set(row.pid, row);
    return [...live.values()];
  }
  const snapshot = () => pending ??= processRows().then(inspect).finally(() => { pending = undefined; });
  inspect(first);
  const timer = setInterval(() => snapshot().catch(() => {}), 250);
  timer.unref();

  return {
    async remaining() { return (await snapshot()).map(row => row.pid); },
    async finish({ force, timeout }) {
      try {
        if (force) {
          // Signal only members re-observed under this launch's identities.
          const empty = await until(async () => {
            const live = await snapshot();
            for (const row of live.reverse()) {
              try { process.kill(row.pid, 'SIGKILL'); }
              catch (error) { if (error.code !== 'ESRCH') throw fail('process-signal-failed'); }
            }
            return live.length === 0;
          }, timeout);
          if (empty) return [];
        }
        return await this.remaining();
      } finally { clearInterval(timer); }
    },
  };
}
