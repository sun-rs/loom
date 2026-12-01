import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function fixture(cli, envKey) {
  return {
    withPlacement(placement) {
      assert.equal(placement, 'isolated');
      return this;
    },
    async installation({ env }) {
      assert.equal(env.HC_TERMINAL_ID, null);
      return { kind: 'available', via: 'executable', version: '1.0.0', command: env[envKey] };
    },
    async session(installation, options) {
      const { cwd, env, model, resume, launchArgs } = options;
      assert.equal(cwd, process.cwd());
      if (cli === 'codex') {
        assert.equal(model, 'gpt-6.2-sol');
        assert.ok(launchArgs.some(arg => arg === 'approval_policy="never"'));
      }
      if (cli === 'claude') {
        assert.equal(installation.command, '/Users/sun/.local/bin/claude');
        assert.equal(env.CLAUDE_CODE_ENTRYPOINT, 'loom');
        assert.deepEqual(launchArgs, ['--permission-prompts=none']);
      }
      if (cli === 'agy') {
        assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
        assert.ok(env.ANTIGRAVITY_APP_DATA_DIR.startsWith('/'));
      }
      const id = resume ?? (cli === 'opencode' ? 'ses_fakeOarOpenCode' : randomUUID());
      const saved = join(cwd, 'oar-saved.json');
      if (resume) assert.equal(JSON.parse(readFileSync(saved)), resume);
      writeFileSync(saved, JSON.stringify(id));
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], {
        detached: true, stdio: 'ignore',
      });
      child.unref();
      writeFileSync(join(cwd, 'oar-pid'), String(child.pid));
      return {
        id, placement: 'isolated',
        model: () => ({ value: model }),
        abort: async () => {},
        dispose: async () => {
          if (process.env.AGENT_SESSION_TEST_ORPHAN === '1') return;
          await new Promise(resolve => {
            child.once('exit', resolve);
            child.kill('SIGTERM');
          });
        },
      };
    },
  };
}
export const codexRuntime = fixture('codex', 'OAR_CODEX_BIN');
export const claudeRuntime = fixture('claude', 'OAR_CLAUDE_BIN');
export const antigravityRuntime = fixture('agy', 'OAR_ANTIGRAVITY_BIN');
export const opencodeRuntime = fixture('opencode', 'OAR_OPENCODE_BIN');
export const kimiRuntime = fixture('kimi', 'OAR_KIMI_BIN');
export async function promptAndWait(session, prompt) {
  const marker = /AGENT-SESSION-ACCEPT-[A-Z-]+/.exec(prompt)?.[0];
  const text = process.env.AGENT_SESSION_TEST_WRONG_REPLY === '1' ? 'different text' : marker;
  return { kind: 'ended', outcome: { kind: 'completed' }, text };
}
