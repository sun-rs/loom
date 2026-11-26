import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const start = Date.parse('2026-11-27T15:00:00Z');
export const minute = 60_000;

export function projectFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'loom-schedule-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'worktree');
  mkdirSync(join(project, '.project'), { recursive: true });
  return { root, project };
}

export function pendingExport(testUrl, specifier, name) {
  const moduleUrl = new URL(specifier, testUrl);
  // Missing Wave 3 files fail at each contract assertion. Existing files
  // must load normally so dependency and syntax faults remain visible.
  return async () => {
    const module = existsSync(moduleUrl) ? await import(moduleUrl) : {};
    const fn = module[name];
    assert.equal(typeof fn, 'function', 'Missing Wave 3 export ' + specifier + '#' + name);
    return fn;
  };
}

export function virtualClock(initial = start) {
  let at = initial;
  const timers = new Map();
  const delays = [];
  return {
    now: () => at,
    delays,
    pending: () => timers.size,
    setTimer(callback, delay) {
      const handle = Symbol();
      delays.push(delay);
      timers.set(handle, { at: at + delay, callback });
      return handle;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    async advance(to) {
      assert.ok(to >= at);
      for (let count = 0; ; count++) {
        const next = [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
        if (!next || next[1].at > to) break;
        assert.ok(count < 50, 'virtual timer repeatedly armed before reaching deadline');
        const [handle, timer] = next;
        timers.delete(handle);
        at = timer.at;
        await timer.callback();
      }
      at = to;
    },
  };
}
