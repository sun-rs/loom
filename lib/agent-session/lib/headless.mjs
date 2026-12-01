import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { headlessOptions } from './providers.mjs';
import { fail, until } from './system.mjs';

const hostScript = fileURLToPath(new URL('./oar-host.mjs', import.meta.url));

function rpc(child, kind, value, timeout) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const end = error => { cleanup(); reject(error); };
    const disconnected = () => end(fail('oar-host-exited'));
    function received(message) {
      if (message.id !== id) return;
      cleanup();
      if (message.error) reject(fail(message.error));
      else resolve(message.value);
    }
    function cleanup() {
      clearTimeout(timer);
      child.off('message', received);
      child.off('disconnect', disconnected);
    }
    const timer = setTimeout(() => end(fail('oar-host-timeout')), timeout);
    child.on('message', received).once('disconnect', disconnected);
    child.send({ id, kind, value }, error => { if (error) disconnected(); });
  });
}

export async function openHeadless(options, { oarFixture, watchTree, startupTimeout, closeTimeout }) {
  const child = fork(hostScript, [], {
    cwd: options.cwd, detached: true,
    execPath: '/usr/bin/env', execArgv: ['-u', 'HC_TERMINAL_ID', '-u', 'NODE_OPTIONS', process.execPath],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  child.on('error', () => {});
  let tree;
  let exited = false;
  child.once('exit', () => { exited = true; });
  async function close(mode) {
    await tree.remaining();
    let disposed = false;
    if (child.connected) {
      try { disposed = (await rpc(child, 'close', mode, mode === 'force' ? 500 : closeTimeout)).disposed; }
      catch { /* The scoped process snapshot below still covers native descendants. */ }
    }
    if (disposed) await until(() => exited, closeTimeout);
    const forced = mode === 'force' || !disposed || !exited || (await tree.remaining()).length > 0;
    const remainingPids = await tree.finish({ force: forced, timeout: closeTimeout });
    if (remainingPids.length) throw fail('processes-remain');
    return { mode, forced, remainingPids };
  }
  try {
    if (!child.pid) throw fail('oar-host-unavailable');
    tree = await watchTree(child.pid);
    const observed = await rpc(child, 'start', {
      cli: options.cli, binary: options.binary, options: headlessOptions(options),
      initialPrompt: options.initialPrompt, oarFixture, timeout: startupTimeout,
    }, startupTimeout);
    await tree.remaining();
    return {
      observed, address: { oarId: `oar-${randomUUID()}` }, close, remaining: tree.remaining,
      async inspect() {
        if (!child.connected) throw fail('oar-host-exited');
        await rpc(child, 'inspect', null, closeTimeout);
        return observed;
      },
    };
  } catch (error) {
    try {
      if (tree) await close('force');
      else if (child.pid && !exited) child.kill('SIGKILL');
    } catch { throw fail('startup-cleanup-failed'); }
    throw error;
  }
}
