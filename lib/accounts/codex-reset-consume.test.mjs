import test from 'node:test';
import assert from 'node:assert/strict';
import { formatResetOutcomeText, previewCodexResetConsume, consumeCodexResetCard } from './codex-reset-consume.mjs';
import { maskResetUser, noteResetUsed, readResetsUsed, listResetsUsed } from './codex-resets-used.mjs';
import { hasWindowsUsed, computeResetAdvisoryTime, evaluateExpiringResetAdvisory } from './codex-reset-advisory.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('reset outcome words mirror magpie', () => {
  assert.equal(formatResetOutcomeText({ code: 'reset', windows: 1 }), '1 window started again');
  assert.equal(formatResetOutcomeText({ code: 'nothing_to_reset' }), 'nothing to reset — no window has been used, and the reset is kept');
  assert.equal(formatResetOutcomeText({ code: 'no_credit' }), 'no reset left on the account');
});

test('consume requires confirm and dry-runs without network', async () => {
  let calls = 0;
  const input = { user: 'a@example.test', cards: [{ id: 'c1', until: '2030-01-01T00:00:00Z' }], windows: [{ usedPercent: 80 }] };
  const preview = await previewCodexResetConsume(input);
  assert.equal(preview.dryRun, true);
  await assert.rejects(() => consumeCodexResetCard(input, { fetch: () => { calls++; }, confirm: false }), /RESET_CONFIRM_REQUIRED/);
  assert.equal(calls, 0);
});

test('audit masks users and keeps newest records', async () => {
  assert.equal(maskResetUser('alice@example.com'), 'a***@example.com');
  const dir = await (await import('node:fs/promises')).mkdtemp('./.loom-reset-');
  await noteResetUsed({ user: 'alice@example.com', why: 'hand', windows: 2, at: '2026-01-01T00:00:00Z' }, { dir });
  const rows = await readResetsUsed({ dir });
  assert.equal(rows[0].user, 'a***@example.com');
  assert.equal((await listResetsUsed({ dir, user: 'alice@example.com' })).length, 1);
});

test('advisory is pure and detects used windows and expiry', () => {
  assert.equal(hasWindowsUsed([{ used: 0 }, { used: 1 }]), true);
  const now = new Date('2026-01-01T00:00:00Z');
  const expires = new Date('2026-01-01T01:00:00Z');
  assert.equal(computeResetAdvisoryTime(expires, now, 30), '2026-01-01T00:30:00.000Z');
  assert.equal(evaluateExpiringResetAdvisory({ now, expiresAt: expires, windows: [{ used: 2 }], cardId: 'c1' }).shouldAdvise, false);
  assert.equal(evaluateExpiringResetAdvisory({ now: new Date('2026-01-01T00:40:00Z'), expiresAt: expires, windows: [{ used: 2 }], cardId: 'c1' }).shouldAdvise, true);
});

test('automatic production boundaries never import or call consume', async () => {
  for (const root of ['daemon', 'lib']) {
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(path);
        else if (entry.name.endsWith('.mjs') && !path.endsWith('codex-reset-consume.mjs') && !path.endsWith('.test.mjs')) {
          const text = await readFile(path, 'utf8');
          assert.doesNotMatch(text, /codex-reset-consume\.mjs/);
          assert.doesNotMatch(text, /consumeCodexResetCard\s*\(/);
        }
      }
    }
  }
});
