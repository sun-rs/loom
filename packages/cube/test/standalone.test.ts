import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AppServerHost, cubeRuntimes, openHist } from '@loom/cube';

test('a standalone Cube consumer can open a session, prompt, and read Hist', { timeout: 15_000 }, async t => {
  const cwd = realpathSync(mkdtempSync('/tmp/cube-consumer-'));
  const history = openHist(join(cwd, 'hist.sqlite'));
  const command = process.env.CUBE_TEST_MOCK_SERVER ??
    fileURLToPath(new URL('../../codex-hosted/test/mock-app-server.ts', import.meta.url));
  const codex = new AppServerHost({ cwd, scope: 'standalone', codexHome: join(cwd, 'codex'), stateDir: cwd,
    command, env: { MOCK_AUTO_COMPLETE: 'yes' } });
  t.after(async () => { history.close(); await codex.recycle(); rmSync(cwd, { recursive: true, force: true }); });

  const runtime = cubeRuntimes({ codex, history }).require('codex-hosted');
  const installed = await runtime.installation?.();
  assert.equal(installed?.kind, 'available');
  const { threadId } = await codex.createThread({ name: 'Standalone Cube' });
  const session = await runtime.session(installed, { cwd, resume: threadId });
  try {
    const finished = Promise.withResolvers<void>();
    const stop = session.events(event => { if (event.kind === 'turn_ended') finished.resolve(); });
    try {
      assert.equal((await session.prompt('hello from Cube', { inputId: randomUUID() })).kind, 'accepted');
      await finished.promise;
      const rows = [...history.read({ key: { runtime: runtime.id, nativeId: session.id } })];
      assert.ok(rows.some(row => row.source === 'oar-record' && JSON.stringify(row.body).includes('hello from Cube')));
    } finally { stop(); }
  } finally { await session.dispose(); }
});
