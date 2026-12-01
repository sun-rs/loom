import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { RefreshFailure, rejectShape } from '../agent-accounts/daemon/account-refresh/process.mjs';

const outputLimit = 1024 * 1024;

function run(binary, args, { env, deadline, signal }, protocol) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) throw new RefreshFailure('error', 'refresh-cancelled', '刷新已取消');
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new RefreshFailure('timeout', 'cli-timeout', 'CLI 额度查询超时，已终止子进程');

    const group = process.platform !== 'win32';
    const child = spawn(binary, args, {
      env, cwd: '/', shell: false, detached: group,
      stdio: [protocol ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    let bytes = 0;
    const stdout = [];
    const stderr = [];
    const finish = (error, value, stop = true) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (stop && child.pid) {
        try {
          if (group) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          // The process may have already exited.
        }
      }
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new RefreshFailure('timeout', 'cli-timeout', 'CLI 额度查询超时，已终止子进程')), remaining);
    const cancel = () => finish(new RefreshFailure('error', 'refresh-cancelled', '刷新已取消'));
    signal?.addEventListener('abort', cancel, { once: true });
    const failed = () => finish(new RefreshFailure('error', 'cli-process-failed', 'CLI 进程执行失败'));
    const count = chunk => {
      if (settled) return false;
      bytes += chunk.length;
      if (bytes <= outputLimit) return true;
      finish(new RefreshFailure('error', 'cli-output-limit', 'CLI 输出超过大小限制，已终止读取'));
      return false;
    };
    const send = frame => child.stdin.write(JSON.stringify(frame) + '\n');
    child.once('error', failed);
    child.stdin?.on('error', failed);
    child.stdout.on('error', failed);
    child.stderr.on('error', failed);
    child.stderr.on('data', chunk => {
      if (count(chunk) && !protocol) stderr.push(chunk);
    });
    child.stdout.on('data', chunk => {
      if (!count(chunk)) return;
      if (!protocol) {
        stdout.push(chunk);
        return;
      }
      try { protocol.read(chunk, send, value => finish(null, value)); }
      catch (error) { finish(error); }
    });
    if (protocol) child.once('spawn', () => {
      if (settled) return;
      try { protocol.start(send); }
      catch (error) { finish(error); }
    });
    child.once('close', (code, signal) => {
      if (protocol || signal) failed();
      else finish(null, {
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      }, false);
    });
  });
}

export function runCommand(binary, args, options) {
  return run(binary, args, options);
}

export function parseJson(stdout) {
  try { return JSON.parse(stdout); }
  catch { rejectShape(); }
}

export async function readCodexDaemonAccount(binary, options) {
  const { account } = await readCodexFrames(binary, ['app-server', 'proxy'], { ...options, expectedHome: options.env.CODEX_HOME }, [
    { id: 0, method: 'initialize', params: { clientInfo: { name: 'loom-account-refresh', version: '1.0.0' } } },
    { method: 'initialized', params: {} },
    { id: 1, method: 'account/read', params: { refreshToken: false } },
  ]);
  return account?.result;
}

export function readCodexFrames(binary, args, options, requests) {
  const [initialize, ...more] = requests;
  const expected = more.filter(frame => frame.id !== undefined).map(frame => frame.id);
  const decoder = new StringDecoder('utf8');
  let lineBuffer = '';
  let init;
  const responses = new Map();
  return run(binary, args, options, {
    start(send) { send(initialize); },
    read(chunk, send, complete) {
      lineBuffer += decoder.write(chunk);
      let newline;
      while ((newline = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, newline).trim();
        lineBuffer = lineBuffer.slice(newline + 1);
        if (!line) continue;
        const frame = parseJson(line);
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) rejectShape();
        if (Object.hasOwn(frame, 'method')) continue;
        if (!init && frame.id === initialize.id) {
          if (frame.error) throw new RefreshFailure('error', 'cli-rpc-failed');
          init = frame;
          const home = frame.result?.codexHome;
          if (options.expectedHome && (typeof home !== 'string' || realpathSync(home) !== realpathSync(options.expectedHome))) {
            throw new RefreshFailure('error', 'account-mismatch');
          }
          more.forEach(send);
          continue;
        }
        if (!init || !expected.includes(frame.id) || responses.has(frame.id)) continue;
        responses.set(frame.id, frame);
        if (responses.size === expected.length) {
          complete({ initialize: init, account: responses.get(1), limits: responses.get(2) });
          return;
        }
      }
    },
  });
}
