import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const outputLimit = 1024 * 1024;

export class RefreshFailure extends Error {
  constructor(status, reason, detail) {
    super(detail ?? reason ?? status);
    this.status = status;
    this.reason = reason;
    this.detail = detail;
  }
}

export function rejectShape(detail = 'CLI 输出结构与当前支持的版本不匹配，无法解析额度数据') {
  throw new RefreshFailure('unsupported', 'unsupported-version-shape', detail);
}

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

export function readCodex(binary, options, verifyAgent) {
  return readCodexFrames(binary, ['app-server', '--listen', 'stdio://'], options, verifyAgent, true);
}

export async function readCodexDaemonAccount(binary, options) {
  const { account } = await readCodexFrames(binary, ['app-server', 'proxy'], options, (_, home) => {
    if (typeof home !== 'string' || realpathSync(home) !== realpathSync(options.env.CODEX_HOME)) rejectShape();
  }, false);
  return account?.result;
}

function readCodexFrames(binary, args, options, verifyAgent, withLimits) {
  const decoder = new StringDecoder('utf8');
  let lineBuffer = '';
  let initialized = false;
  const responses = new Map();
  return run(binary, args, options, {
    start(send) {
      send({ id: 0, method: 'initialize', params: {
        clientInfo: { name: 'loom-account-refresh', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      } });
    },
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
        if (!initialized && frame.id === 0) {
          if (frame.error) throw new RefreshFailure('error', 'cli-rpc-failed', 'CLI JSON-RPC 额度查询初始化失败');
          verifyAgent(frame.result?.userAgent, frame.result?.codexHome);
          initialized = true;
          send({ method: 'initialized', params: {} });
          send({ id: 1, method: 'account/read', params: { refreshToken: false } });
          if (withLimits) send({ id: 2, method: 'account/rateLimits/read' });
          continue;
        }
        if (!initialized || ![1, 2].includes(frame.id) || responses.has(frame.id)) continue;
        responses.set(frame.id, frame);
        if (responses.has(1) && (!withLimits || responses.has(2))) {
          complete({ account: responses.get(1), limits: responses.get(2) });
          return;
        }
      }
    },
  });
}
