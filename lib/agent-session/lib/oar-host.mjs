import { realpath } from 'node:fs/promises';
import { bootstrapMarker, runtimeName, CLAUDE, CODEX_MODEL, nativeId, modelFor } from './providers.mjs';
import { command, fail, json, readPrefix, safeCode } from './system.mjs';
import { closeOarSession, openOarSession } from './lifecycle.mjs';

let session, closing;
const reply = (id, value, error) => process.connected && process.send({ id, value, error });

async function start({ cli, binary, options, initialPrompt, oarFixture, timeout }) {
  const runtimeId = runtimeName[cli];
  if (!oarFixture) {
    let manifest;
    try { manifest = new URL('../package.json', import.meta.resolve('@botiverse/oar')); }
    catch { throw fail('oar-unavailable'); }
    if (json(await readPrefix(manifest, 32768, { whole: true }))?.version !== '0.130.1') throw fail('oar-version-mismatch');
  }
  // Test injection happens at the same boundary as the installed OAR runtime.
  const runtimeModule = await import(oarFixture ?? `@botiverse/oar/runtimes/${runtimeId}`);
  const runtime = runtimeModule[`${runtimeId}Runtime`].withPlacement('isolated');
  let installation;
  if (cli === 'claude' && !oarFixture) {
    const probe = await command('/usr/bin/env', [
      '-u', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT=loom', 'DISABLE_AUTOUPDATER=1', CLAUDE, '--version',
    ], { cwd: options.cwd });
    const version = /\b\d+\.\d+\.\d+\b/.exec(probe.stdout)?.[0];
    if (probe.code !== 0 || !version || binary !== CLAUDE) throw fail('ccp-unavailable');
    installation = { kind: 'available', command: CLAUDE, version, via: 'executable' };
  } else {
    installation = await runtime.installation({ env: options.env });
    if (installation.kind !== 'available' ||
        installation.command !== binary && await realpath(installation.command) !== await realpath(binary)) {
      throw fail('oar-installation-mismatch');
    }
    installation = { ...installation, command: binary };
  }
  session = await openOarSession(runtime, installation, options);
  if (session.placement && session.placement !== 'isolated') throw fail('oar-placement-mismatch');
  const sessionId = nativeId(cli, session.id);
  if (!sessionId || (options.resume && sessionId !== options.resume)) throw fail('native-id-mismatch');
  const model = session.model?.().value ?? options.model;
  if (cli === 'codex' && model !== CODEX_MODEL) throw fail('codex-model-forbidden');
  if (initialPrompt) {
    const observe = await import(oarFixture ?? '@botiverse/oar/observe');
    const turn = await observe.promptAndWait(session, initialPrompt, { timeoutMs: Math.floor(timeout * 0.7) });
    if (turn.kind !== 'ended' || turn.outcome.kind !== 'completed') throw fail('bootstrap-turn-failed');
    const marker = bootstrapMarker(initialPrompt);
    if (marker && turn.text?.trim() !== marker) throw fail('bootstrap-turn-unconfirmed');
  }
  return { sessionId, cwd: await realpath(process.cwd()), model: modelFor(cli, model) };
}

async function stop(mode) {
  if (!session) return;
  if (mode === 'graceful') await session.abort().catch(() => {});
  await closeOarSession(session);
}

process.on('message', async ({ id, kind, value }) => {
  try {
    if (kind === 'start') {
      reply(id, await start(value));
    } else if (kind === 'close') {
      closing ??= stop(value);
      await closing;
      reply(id, { disposed: true });
      process.disconnect?.();
    } else if (kind === 'inspect' && session) {
      const status = session.status?.().value;
      if (status?.kind === 'exited' || status?.kind === 'disposed') throw fail('oar-session-ended');
      reply(id, { observed: true });
    }
  } catch (error) {
    reply(id, null, safeCode(error));
    if (kind === 'close') closing = undefined;
  }
});
process.on('disconnect', async () => {
  try { await (closing ?? stop('force')); } finally { process.exit(0); }
});
