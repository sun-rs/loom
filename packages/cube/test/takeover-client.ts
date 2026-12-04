import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openHist } from '@loom/cube-hist';
import { createCubeState } from '@loom/cube-state';
import { AppServerHost } from 'agent-codex-host';
import { isTuiSession } from 'agent-tui-runtime';
import { cubeRuntimes } from '../src/index.ts';

const [cwd, agent, phase, inputId, resume, mode, input] = process.argv.slice(2);
assert.ok(agent === 'claude' || agent === 'agy');
const fixture = fileURLToPath(new URL('./fake-tui.ts', import.meta.url));
const codex = new AppServerHost({ scope: 'takeover', cwd, codexHome: join(cwd, 'codex'), stateDir: cwd });
const hist = mode === 'screen-history' ? openHist(join(cwd, 'history.sqlite')) : undefined;
const state = hist && phase === 'abort' ? createCubeState(hist) : undefined;
const runtime = cubeRuntimes({ codex, history: hist, tui: () => ({
  runtimeDir: join(cwd, 'h'), agent, executable: [process.execPath, fixture, agent],
  hooks: !mode.startsWith('screen'), claudeHome: join(cwd, 'claude'), agyDataDir: join(cwd, 'agy'),
}) }).require('tui');
const installation = await runtime.installation?.();
assert.ok(installation?.kind === 'available');
const session = await runtime.session(installation, { cwd, resume: resume || undefined });
assert.ok(isTuiSession(session));

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 8000;
  while (!check() && Date.now() < deadline) await delay(20);
  assert.ok(check(), label);
}

try {
  await until(() => session.nativeStatus().state === (phase === 'abort' ? 'working' : 'idle'), 'initial holder state');
  const binding = session.nativeStatus().snapshot?.binding;
  const path = await session.nativeSessionFile?.();
  assert.ok(binding && path);
  const report = { clientPid: process.pid, binding, path };
  const text = phase === 'leave-working' ? 'wait for escape' : 'confirm delivery once';
  if (phase === 'unacknowledged' || phase === 'leave-working') {
    // The transport is abandoned once the native root is present, without saving application confirmation.
    const prompt = session.prompt(text, { inputId });
    void prompt.catch(() => {});
    await until(() => readFileSync(path, 'utf8').includes('input=' + inputId + ' '), 'native input before client exit');
    if (phase === 'leave-working') await until(() => session.nativeStatus().state === 'working', 'turn left working');
    await new Promise<void>(resolve => process.stdout.write(JSON.stringify(report), () => resolve()));
    process.exit(0);
  } else if (phase === 'abort') {
    assert.equal(session.inputStatus(inputId), undefined);
    const result = await session.abort();
    if (result.kind === 'accepted') {
      await until(() => session.nativeStatus().state === 'idle', 'native Stop after Esc');
      if (agent === 'agy') {
        const snapshot = session.nativeStatus().snapshot as import('agent-tui-runtime-agy').AgySnapshot;
        assert.equal(snapshot.agy?.terminal?.kind, 'aborted');
      } else {
        const history = await session.history();
        assert.ok('entries' in history && history.complete);
        const end = history.entries.at(-1);
        if (mode === 'screen-early') assert.equal(end?.kind, 'input');
        else {
          assert.ok(end?.kind === 'end' && end.parentId === history.entries.findLast(entry => entry.kind === 'input')?.id);
          assert.equal(end.outcome.kind, 'aborted');
        }
      }
      if (state && hist) {
        const key = { runtime: runtime.id, nativeId: session.id };
        await until(() => hist.sessions().some(head => head.segments === 2 && state.get(key)?.cursor === head.lastCursor), 'second segment caught up');
        const replay = createCubeState(hist);
        await replay.ready;
        const current = state.get(key)!;
        assert.deepEqual(replay.get(key), current);
        assert.deepEqual([current.status, current.currentTurn, current.lastTurnOutcome?.kind], ['idle', undefined, 'unknown']);
      }
    }
    console.log(JSON.stringify({ ...report, abortKind: result.kind, abortReason: result.kind === 'rejected' ? result.reason : undefined }));
  } else if (phase === 'receipt-only') {
    assert.ok(input);
    const result = await session.promptVerified(input, { inputId });
    const native = (result.response.body as { native?: { write?: unknown } }).native;
    console.log(JSON.stringify({ ...report, outcome: result.kind, write: native?.write }));
  } else {
    const result = await session.prompt(text, { inputId });
    const native = result.response.body.kind === 'accepted'
      ? result.response.body.native as { write?: { actionId: string } } | undefined : undefined;
    await until(() => session.nativeStatus().state === 'idle', 'retried turn returns to idle');
    const next = await session.prompt('next distinct input');
    if (next.kind === 'accepted') {
      assert.ok(next.request.body.kind === 'prompt' && next.request.body.inputId);
      assert.equal((await session.awaitTurnEnd(next.seq, next.request.body.inputId, 5000)).kind, 'ended');
    }
    console.log(JSON.stringify({ ...report, outcome: result.kind, actionId: native?.write?.actionId, nextOutcome: next.kind }));
  }
} finally {
  await session.dispose();
  hist?.close();
}
