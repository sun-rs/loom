import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import WebSocket from 'ws';
import { RefreshFailure, rejectShape } from '../agent-accounts/daemon/account-refresh/process.mjs';
import { connectUnix } from '../unix-socket.mjs';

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
  const expectedHome = options.env.CODEX_HOME;
  const requests = [
    { id: 0, method: 'initialize', params: { clientInfo: { name: 'loom-account-refresh', version: '1.0.0' } } },
    { method: 'initialized', params: {} },
    { id: 1, method: 'account/read', params: { refreshToken: false } },
  ];
  const path = expectedHome && join(expectedHome, 'app-server-control', 'app-server-control.sock');
  const frames = codexFrames(expectedHome, requests);
  const { account } = await (path && existsSync(path)
    ? readCodexSocket(realpathSync(path), options, frames)
    : readCodexFrames(binary, ['app-server', 'proxy'], { ...options, expectedHome }, requests));
  return account?.result;
}

function readCodexSocket(path, { deadline, signal }, frames) {
  return new Promise((resolve, reject) => {
    const cancelled = () => new RefreshFailure('error', 'refresh-cancelled');
    const timedOut = () => new RefreshFailure('timeout', 'cli-timeout');
    if (signal?.aborted) throw cancelled();
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw timedOut();
    const socket = new WebSocket('ws://localhost/', {
      createConnection: () => connectUnix(path), maxPayload: outputLimit, perMessageDeflate: false,
    });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      socket.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => finish(cancelled());
    const timer = setTimeout(() => finish(timedOut()), remaining);
    const failed = () => finish(new RefreshFailure('error', 'cli-process-failed'));
    const send = frame => socket.send(JSON.stringify(frame));
    signal?.addEventListener('abort', cancel, { once: true });
    socket.on('error', failed);
    socket.once('close', failed);
    socket.once('open', () => frames.start(send));
    socket.on('message', data => {
      try { frames.read(parseJson(data.toString()), send, value => finish(null, value)); }
      catch (error) { finish(error); }
    });
  });
}

function codexFrames(expectedHome, requests) {
  const [initialize, ...more] = requests;
  const expected = more.filter(frame => frame.id !== undefined).map(frame => frame.id);
  let init;
  const responses = new Map();
  return {
    start(send) { send(initialize); },
    read(frame, send, complete) {
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) rejectShape();
      if (Object.hasOwn(frame, 'method')) return;
      if (!init && frame.id === initialize.id) {
        if (frame.error) throw new RefreshFailure('error', 'cli-rpc-failed');
        const home = frame.result?.codexHome;
        if (expectedHome && (typeof home !== 'string' || realpathSync(home) !== realpathSync(expectedHome))) {
          throw new RefreshFailure('error', 'account-mismatch');
        }
        init = frame;
        more.forEach(send);
        return;
      }
      if (!init || !expected.includes(frame.id) || responses.has(frame.id)) return;
      responses.set(frame.id, frame);
      if (responses.size === expected.length) {
        complete({ initialize: init, account: responses.get(1), limits: responses.get(2) });
        return true;
      }
    },
  };
}

export function readCodexFrames(binary, args, options, requests) {
  const frames = codexFrames(options.expectedHome, requests);
  const decoder = new StringDecoder('utf8');
  let lineBuffer = '';
  return run(binary, args, options, {
    start: frames.start,
    read(chunk, send, complete) {
      lineBuffer += decoder.write(chunk);
      let newline;
      while ((newline = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, newline).trim();
        lineBuffer = lineBuffer.slice(newline + 1);
        if (!line) continue;
        if (frames.read(parseJson(line), send, complete)) return;
      }
    },
  });
}
