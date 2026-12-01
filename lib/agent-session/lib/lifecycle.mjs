import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fail } from './system.mjs';

export { until as confirmPlacement } from './system.mjs';

export function nativeResumeArgs(cli, id) {
  if (!id || typeof id !== 'string' || !/^[a-z\d_-]+$/i.test(id)) throw fail('invalid-session-id');
  if (cli === 'codex') return ['resume', id];
  if (cli === 'agy') return ['--conversation', id];
  if (cli === 'claude') return ['--resume', id];
  if (cli === 'opencode' || cli === 'kimi') return ['--session', id];
  throw fail('unsupported-cli');
}

export function sameTerminal(first, latest) {
  return first.address === latest.address && first.created_ms === latest.created_ms &&
    (latest.state !== 'live' || first.pid === latest.pid);
}

export async function launchTerminal(call, {
  argv, cwd, name, labels = {}, launchId = randomUUID(), launchLabel = 'agent-session.launch',
}) {
  const owns = terminal => terminal?.name === name && /^t[0-9a-z]+$/.test(terminal.address) &&
    terminal.labels?.[launchLabel] === launchId;
  try {
    const started = await call('run', '--bg', '--no-parent', '--no-notify', '--name', name, '--cwd', cwd,
      ...Object.entries({ ...labels, [launchLabel]: launchId }).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
      '--', ...argv);
    if (started.name !== name || !/^t[0-9a-z]+$/.test(started.address)) throw fail('hc-launch-unconfirmed');
    return started;
  } catch (error) {
    try {
      const terminal = await call('get', name);
      if (owns(terminal)) await closeTerminal(call, async () => {
        const latest = await call('get', terminal.address);
        if (latest && (!owns(latest) || !sameTerminal(terminal, latest))) throw fail('hc-owner-changed');
        return latest;
      });
    } catch (cleanup) { error.cause = cleanup; }
    throw error;
  }
}

export async function closeTerminal(call, status, { timeout = 5000, wait = sleep } = {}) {
  let current = await status();
  if (!current || current.state === 'finished') return current;
  if (current.keep) {
    await call('keep', current.address, '--off');
    current = await status();
    if (!current || current.state === 'finished') return current;
    if (current.keep) throw fail('hc-keep-enabled');
  }
  try { await call('kill', current.address); }
  catch (error) {
    const after = await status();
    if (after && after.state !== 'finished') throw error;
    return after;
  }
  const deadline = Date.now() + timeout;
  do {
    current = await status();
    if (!current || current.state === 'finished') return current;
    await wait(50);
  } while (Date.now() < deadline);
  throw fail('hc-close-unconfirmed', `hc did not finish pane ${current.address}`);
}

export async function openOarSession(runtime, installation, options) {
  const session = await runtime.session(installation, options);
  if (options.resume && session.id !== options.resume) {
    const error = fail('native-id-mismatch', 'OAR resumed a different native session');
    try { await closeOarSession(session); } catch (cleanup) { error.cause = cleanup; }
    throw error;
  }
  return session;
}

export async function sessionDeadline(operation, timeout, message, code) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail(code, message)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

export function closeOarSession(session, timeout = 8000) {
  return sessionDeadline(Promise.resolve().then(() => session.dispose()), timeout, 'OAR session disposal timed out', 'close-timeout');
}

export function observesSession(row, id, since) {
  return !row.isSidechain && !row.parent_tool_use_id && !row.parentToolUseId &&
    (!row.sessionId || row.sessionId === id) &&
    (since === undefined || Date.parse(row.timestamp ?? row.created_at) >= since);
}

export function resumeAvailability(cli, channel, version, requestedVersion) {
  if (!['codex', 'agy', 'opencode', 'kimi', 'claude'].includes(cli)) {
    return `无法原生续接：不支持的 CLI (${cli ?? 'unknown'})`;
  }
  const minimum = { codex: [0, 171, 0], agy: [1, 5, 17], opencode: [2, 3, 0] }[cli];
  if (minimum && requestedVersion != null) {
    const actual = version?.split('.').map(Number);
    const difference = actual && minimum.findIndex((part, index) => part !== actual[index]);
    if (!actual || difference >= 0 && actual[difference] < minimum[difference]) {
      return `无法原生续接：${cli} ${requestedVersion} 低于支持的版本 ${minimum.join('.')}`;
    }
  }
  if (cli === 'opencode' && channel === 'tui' && (!version || version.startsWith('2.3.'))) {
    return '无法原生续接：OpenCode 2.3.x TUI 模式的 --session 缺少会话归属确认，请用交接单新开';
  }
}
