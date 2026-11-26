import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Unmasked input exists only as generated data for the masking regression.
const codexEmail = ['alice.tester', 'example.com'].join('@');
const claudeEmail = ['bob.tester', 'example.com'].join('@');
const fixtures = JSON.parse(
  readFileSync(new URL('./account-refresh/fixtures/b-class-responses.json', import.meta.url), 'utf8'),
);

function makeStub(dir, name, jsBody) {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${jsBody}\n`, 'utf8');
  chmodSync(file, 0o755);
  return file;
}

test('resolveCliExecutable accepts absolute executable paths and rejects relative paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-exec-'));
  try {
    const { resolveCliExecutable } = await import('./executables.mjs');
    const stub = makeStub(dir, 'codex-stub', 'process.exit(0);');
    assert.equal(resolveCliExecutable('codex', { env: { LOOM_CODEX_BIN: stub } }), stub);
    assert.throws(
      () => resolveCliExecutable('codex', { env: { LOOM_CODEX_BIN: 'codex' } }),
      /absolute/i,
    );
    assert.throws(
      () => resolveCliExecutable('agy', { env: { LOOM_AGY_BIN: './agy' } }),
      /absolute/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshAccounts calls each B-class CLI once with absolute paths, zero polling, no write RPCs, and masks emails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-refresh-'));
  const logFile = join(dir, 'invocations.jsonl');
  try {
    const { refreshAccounts } = await import('./account-refresh.mjs');

    const codexStub = makeStub(dir, 'codex', `
      const fs = require('node:fs');
      const readline = require('node:readline');
      const fx = ${JSON.stringify(fixtures.codex)};
      const log = ${JSON.stringify(logFile)};
      fs.appendFileSync(log, JSON.stringify({ cli: 'codex', argv: process.argv.slice(2) }) + '\\n');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        fs.appendFileSync(log, JSON.stringify({ cli: 'codex-rpc', method: msg.method }) + '\\n');
        if (msg.method === 'account/rateLimitResetCredit/consume') {
          process.stderr.write('FORBIDDEN WRITE METHOD CALLED');
          process.exit(99);
        }
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-stub/0.171.0' } }) + '\\n');
        } else if (msg.method === 'account/read') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ...fx.accountRead, account: { ...fx.accountRead.account, email: ${JSON.stringify(codexEmail)} } } }) + '\\n');
        } else if (msg.method === 'account/rateLimits/read') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: fx.rateLimitsRead }) + '\\n');
        }
      });
    `);

    const claudeStub = makeStub(dir, 'claude', `
      const fs = require('node:fs');
      const fx = ${JSON.stringify(fixtures.claude)};
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cli: 'claude', argv: args }) + '\\n');
      if (args[0] === 'auth' && args[1] === 'status') {
        process.stdout.write(JSON.stringify({ ...fx.authStatus, email: ${JSON.stringify(claudeEmail)} }) + '\\n');
      } else if (args.includes('/usage')) {
        process.stdout.write(JSON.stringify(fx.usageJson) + '\\n');
      } else {
        process.exit(2);
      }
    `);

    const agyStub = makeStub(dir, 'agy', `
      const fs = require('node:fs');
      const fx = ${JSON.stringify(fixtures.agy)};
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cli: 'agy', argv: args }) + '\\n');
      if (args.includes('/usage') && args.includes('--output-format')) {
        process.stdout.write(JSON.stringify(fx.usageJson) + '\\n');
      } else {
        process.exit(2);
      }
    `);

    const opencodeStub = makeStub(dir, 'opencode', `
      const fs = require('node:fs');
      const fx = ${JSON.stringify(fixtures.opencode)};
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cli: 'opencode', argv: args }) + '\\n');
      process.stdout.write(JSON.stringify(fx.noGoData) + '\\n');
    `);

    const res = await refreshAccounts({
      executables: { codex: codexStub, claude: claudeStub, agy: agyStub, opencode: opencodeStub },
      env: { HOME: dir, PATH: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      now: () => Date.parse('2026-11-26T14:30:19Z'),
      timeoutMs: 10_000,
    });

    assert.equal(res.ok, true);
    assert.equal(res.outcomes.codex.status, 'ok');
    assert.equal(res.outcomes.claude.status, 'ok');
    assert.equal(res.outcomes.agy.status, 'ok');
    assert.ok(['not-signed-in', 'unsupported'].includes(res.outcomes.opencode.status));

    // Verify zero raw emails anywhere in result
    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes(codexEmail), 'raw codex email must be masked');
    assert.ok(!serialized.includes(claudeEmail), 'raw claude email must be masked');
    assert.ok(serialized.includes('a***@example.com'));
    assert.ok(serialized.includes('b***@example.com'));

    const codexWindow = res.observations.find(o => o.cli === 'codex');
    assert.equal(codexWindow.reset_credits, 2);
    assert.equal(codexWindow.active, true);

    // Verify agy remaining_fraction -> used_percent and epoch-0 reset_time -> null
    const agyGeminiWeekly = res.observations.find(o => o.cli === 'agy' && o.limit_id === 'gemini-weekly');
    assert.ok(agyGeminiWeekly);
    assert.ok(Math.abs(agyGeminiWeekly.used_percent - 13.57) < 0.1);
    assert.equal(agyGeminiWeekly.window_minutes, 10080);
    assert.equal(agyGeminiWeekly.model, 'Gemini Models');
    assert.deepEqual(
      res.observations.filter(o => o.cli === 'agy').map(o => [o.limit_id, o.model, o.window_minutes]).sort(),
      [
        ['3p-5h', 'Claude and GPT models', 300],
        ['3p-weekly', 'Claude and GPT models', 10080],
        ['gemini-5h', 'Gemini Models', 300],
        ['gemini-weekly', 'Gemini Models', 10080],
      ],
    );

    const claudeFable = res.observations.find(o => o.cli === 'claude' && o.bucket === 'seven_day_fable');
    assert.ok(claudeFable);
    assert.equal(claudeFable.model, 'Fable');
    assert.equal(claudeFable.used_percent, 0);
    assert.equal(claudeFable.expires_at, fixtures.claude.authStatus.loginExpiresAt);

    const agyUnused = res.observations.find(o => o.cli === 'agy' && o.limit_id === '3p-weekly');
    assert.ok(agyUnused);
    assert.equal(agyUnused.used_percent, 0);
    assert.equal(agyUnused.resets_at, null, '1970-01-01T00:00:00Z unused reset_time must normalize to null');

    // Verify invocation counts & forbidden write method never called
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls.filter(c => c.cli === 'codex').length, 1);
    assert.equal(calls.filter(c => c.cli === 'codex-rpc' && c.method === 'account/rateLimits/read').length, 1);
    assert.equal(calls.filter(c => c.cli === 'codex-rpc' && c.method === 'account/rateLimitResetCredit/consume').length, 0);
    assert.equal(calls.filter(c => c.cli === 'agy').length, 1);
    assert.equal(calls.filter(c => c.cli === 'opencode').length, 1);
    assert.equal(calls.filter(c => c.cli === 'claude' && c.argv.includes('/usage')).length, 1);
    assert.equal(calls.filter(c => c.cli === 'claude' && c.argv[0] === 'auth').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshAccounts isolates partial provider failures and rejects non-zero model turns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loom-acct-partial-'));
  try {
    const { refreshAccounts } = await import('./account-refresh.mjs');

    const badCodex = makeStub(dir, 'codex', 'process.stderr.write("SYNTHETIC_STDERR_MARKER"); process.exit(1);');
    const goodAgy = makeStub(dir, 'agy', `process.stdout.write(${JSON.stringify(JSON.stringify(fixtures.agy.usageJson))} + '\\n');`);
    const badTurnClaude = makeStub(dir, 'claude', `
      const args = process.argv.slice(2);
      if (args[0] === 'auth') process.stdout.write(${JSON.stringify(JSON.stringify(fixtures.claude.authStatus))} + '\\n');
      else process.stdout.write(JSON.stringify({ ...${JSON.stringify(fixtures.claude.usageJson)}, num_turns: 1 }) + '\\n');
    `);

    const res = await refreshAccounts({
      executables: { codex: badCodex, agy: goodAgy, claude: badTurnClaude },
      env: { HOME: dir, PATH: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      now: () => Date.parse('2026-11-26T14:30:19Z'),
      timeoutMs: 10_000,
    });

    assert.equal(res.outcomes.agy.status, 'ok');
    assert.ok(res.observations.some(o => o.cli === 'agy'));
    assert.notEqual(res.outcomes.codex.status, 'ok');
    assert.ok(!JSON.stringify(res).includes('SYNTHETIC_STDERR_MARKER'), 'raw stderr must never leak');
    assert.notEqual(res.outcomes.claude.status, 'ok', 'num_turns > 0 must be rejected');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
