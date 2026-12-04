import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DaemonClient, OrcaPtyHost } from '../../../../pty-holder/dist/index.js';
import { MockPtyHost } from '../../../../tui-runtime/src/mock-pty-host.ts';
import { command, waitFor } from './roles.mjs';

const missing = { outcome: 'unknown', requested: null, written: null, reason: 'receipt_missing' };

export function scriptedTerminal(t, { observe, turn, core }) {
  const hosts = new Map(), counts = new Map();
  const host = native => hosts.get(native.binding.nativeId);
  t.mock.method(DaemonClient.prototype, 'ensureConnected', async () => {});
  t.mock.method(DaemonClient.prototype, 'request', async (method, args) => {
    const id = args.sessionId;
    if (method === 'getSnapshot') {
      const native = hosts.get(id);
      return { agent: { binding: native.binding, path: native.transcript } };
    }
    assert.equal(method, 'createOrAttach');
    assert.equal(args.shellOverride, '/usr/bin/false');
    const role = basename(args.terminalShellArgs.at(-1)), count = (counts.get(role) ?? 0) + 1;
    counts.set(role, count);
    const dir = join(args.cwd, '.pilot', 'fixture-' + role + '-' + count);
    mkdirSync(dir);
    const path = join(dir, 'transcript.jsonl');
    writeFileSync(path, '');
    const native = new MockPtyHost({ nativeId: id, address: id, cwd: args.cwd, profile: 'agy',
      coreId: 'fixture-holder', programEpoch: 'fixture-open', pid: 42, createdMs: 1 }, path);
    native.role = role;
    native.afterSubmit = () => {
      const text = native.writes.at(-1).text;
      setImmediate(() => play(native, text).catch(error => observe.errors.push(error)));
    };
    hosts.set(id, native);
  });
  t.mock.method(OrcaPtyHost.prototype, 'status', function () { return host(this).status(); });
  t.mock.method(OrcaPtyHost.prototype, 'subscribe', function (observe) { return host(this).subscribe(observe); });
  t.mock.method(OrcaPtyHost.prototype, 'nativeSessionFile', function () { return host(this).nativeSessionFile(); });
  t.mock.method(OrcaPtyHost.prototype, 'getSendReceipt', async function (_, actionId) {
    const native = host(this);
    if (native.role === 'leader' && !observe.approval) {
      observe.approval = {};
      native.advance('blocked', { approval: { summary: 'Fixture harmless command', requestId: 'fixture-approval' } });
      const dir = join(native.binding.cwd, '.pilot', 'rpc-auditor');
      const decisions = await command(dir, 'status', '--section', 'decisions', '--json');
      observe.approval.decision = decisions.items[0];
      const goal = core().getMessageById('pilot-user-goal');
      void waitFor(() => !core().getStructuredMailSend(goal.to_handle, goal.id), 'Approval never released the mail reservation')
        .then(() => {
          const { read, delivered_at } = core().getMessageById(goal.id);
          Object.assign(observe.approval, { bytes: native.writes.reduce((sum, write) => sum + Buffer.byteLength(write.text ?? ''), 0),
            read, deliveredAt: delivered_at });
          native.advance('idle', { approval: undefined });
        }).catch(error => observe.errors.push(error));
    }
    return { actionId, paste: missing, submit: missing };
  });
  t.mock.method(OrcaPtyHost.prototype, 'send', async function (id, actionId, text, expected) {
    const native = host(this);
    if (text.includes('"messageId":"fixture-draft"')) {
      assert.equal(observe.draft, undefined, 'The draft is injected once');
      observe.draft = { before: native.writes.filter(write => write.kind === 'submit').length };
      native.afterPaste = () => { native.popup = true; };
      const result = await native.send(id, actionId, text, expected);
      Object.assign(observe.draft, { paste: result.paste, submit: result.submit, draft: native.draft });
      return { ...result, submit: { ...result.submit, reason: 'submit_preflight_failed_draft_unconfirmed' } };
    }
    return native.send(id, actionId, text, expected);
  });

  async function play(native, input) {
    const step = native.snapshot.turn * 2, created_at = () => new Date().toISOString();
    const write = row => appendFileSync(native.transcript, JSON.stringify({ ...row, created_at: created_at() }) + '\n');
    write({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: input, step_index: step });
    native.advance('working');
    const reply = await turn(native.role, input);
    write({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: reply, step_index: step + 1,
      input_tokens: 30, cache_read_tokens: 10, output_tokens: 7 });
    native.advance('done', { turn: native.snapshot.turn + 1, agy: { fullyIdle: true, backgroundBusy: false,
      terminal: { nativeId: native.binding.nativeId, inputStep: step, finalStep: step + 1, kind: 'completed', terminationReason: 'NO_TOOL_CALL' } } });
    native.advance('idle', { agy: undefined });
  }

  return {
    hosts,
    adapter: {
      async serve() { return { async shutdown() {} }; },
      seniorLauncher() {
        return { client: { disconnect() {} }, sandbox: () => undefined,
          options: role => ({ executable: ['/usr/bin/false'], agyDataDir: '/' + role }), bootstrap: (_role, opening) => opening };
      },
    },
  };
}
