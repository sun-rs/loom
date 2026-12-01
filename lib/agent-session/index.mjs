import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTui } from './lib/tui.mjs';
import { openHeadless } from './lib/headless.mjs';
import { watchTree } from './lib/process-tree.mjs';
import { probeAgyFileStorage } from './lib/agy-preflight.mjs';
import { absolute, canonical, fail } from './lib/system.mjs';
import { accountName, CLAUDE, CLIS, DEFAULT_BINARIES, effortFor, modelFor, nativeId, normalizedAgyAccount } from './lib/providers.mjs';

export { CLIS, CODEX_MODEL, AGY_ACCOUNT } from './lib/providers.mjs';
const location = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;
const isLocation = value => typeof value === 'string' && location.test(value);

export function createSessionManager(config = {}) {
  const { observeAccount, oarFixture, startupTimeout = 90000, closeTimeout = 6000 } = config;
  const binaries = { ...DEFAULT_BINARIES, ...config.binaries };
  if (binaries.claude !== CLAUDE) throw fail('ccp-required', 'Claude requires the approved entry');
  if (observeAccount !== undefined && typeof observeAccount !== 'function') throw fail('invalid-account-observer');
  if ([startupTimeout, closeTimeout].some(time => !Number.isSafeInteger(time) || time < 1)) throw fail('invalid-timeout');
  const stateDir = absolute(config.stateDir ?? tmpdir(), 'stateDir');
  const handles = new Map();
  const active = new Set();
  const locks = new Set();
  let agyDataDir, probedAgy;

  async function agyStore() {
    const path = absolute(config.agyDataDir, 'agyDataDir');
    if (!(await stat(path).catch(() => null))?.isDirectory()) throw fail('agy-data-dir-unavailable');
    const real = await canonical(path, 'agyDataDir');
    if (agyDataDir && agyDataDir !== real) throw fail('agy-data-dir-changed');
    return agyDataDir ??= real;
  }

  async function preflightAgy() {
    await agyStore();
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    return probedAgy ??= probeAgyFileStorage({
      binary: absolute(binaries.agy, 'agy executable'), stateDir, run: config.agyProbeRun,
    }).catch(error => { probedAgy = undefined; throw error; });
  }

  async function readAccount(input, native) {
    const reported = accountName(native.account);
    if (reported) return { account: reported, source: 'native-session' };
    if (observeAccount) {
      const binding = Object.freeze({ cli: input.cli, cwd: input.cwd, channel: input.channel,
        sessionId: native.sessionId ?? null, ...(input.agyDataDir && { agyDataDir: input.agyDataDir }) });
      try {
        const account = accountName(await observeAccount(binding));
        if (account) return { account, source: 'observer' };
      } catch { /* Identity remains unknown when the observer is unavailable. */ }
    }
    return { account: null, source: null };
  }

  async function launch(spec, resuming = false) {
    const { cli, channel = 'tui', space, tab, sessionId, initialPrompt } = spec;
    if (!CLIS.includes(cli)) throw fail('unsupported-cli');
    const model = modelFor(cli, spec.model);
    const effort = effortFor(cli, spec.effort ?? config.effort);
    if (!['tui', 'headless'].includes(channel)) throw fail('unsupported-channel');
    if (channel === 'tui' && (!isLocation(space) || tab !== undefined && !isLocation(tab))) throw fail('invalid-hc-placement');
    if (resuming ? !nativeId(cli, sessionId) : sessionId !== undefined) throw fail('invalid-session-id');
    if (initialPrompt !== undefined && (typeof initialPrompt !== 'string' || !initialPrompt.trim() ||
        initialPrompt.length > 2000 || /[\0\r\n]/.test(initialPrompt))) throw fail('invalid-initial-prompt');
    if (cli === 'agy' && initialPrompt?.trimStart().startsWith('/')) throw fail('invalid-initial-prompt');
    const expectedAccount = spec.expectedAccount ?? spec.account ?? null;
    if (expectedAccount !== null && !accountName(expectedAccount)) throw fail('invalid-account');
    const cwd = await canonical(spec.cwd, 'cwd');
    if (!(await stat(cwd)).isDirectory()) throw fail('invalid-cwd');
    const input = { cli, model, effort, cwd, channel, space, tab, sessionId, initialPrompt,
      binary: absolute(binaries[cli], 'native executable'),
      ...(cli === 'agy' && { agyDataDir: await agyStore() }) };
    if (cli === 'agy') await preflightAgy();

    const launchId = randomUUID();
    const key = sessionId && `${cli}:${sessionId}`;
    if (key && (locks.has(key) || active.has(key))) throw fail('session-already-open');
    if (key) locks.add(key);
    let directory, host, reserved;
    try {
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      const controls = { launchId, watchTree, startupTimeout, closeTimeout, oarFixture };
      if (channel === 'tui') {
        directory = await mkdtemp(join(stateDir, 'session-'));
        const herdrBinary = binaries.herdr === null ? null : absolute(binaries.herdr, 'Herdr application');
        host = await openTui(input, { ...controls, directory, hcBinary: absolute(binaries.hc, 'terminal executable'), herdrBinary });
      } else {
        host = await openHeadless(input, controls);
      }
      const observedId = host.observed.sessionId;
      const observedKey = `${cli}:${observedId}`;
      if (await canonical(host.observed.cwd, 'observed cwd') !== cwd) throw fail('native-cwd-mismatch');
      if (!nativeId(cli, observedId) || sessionId && sessionId !== observedId || active.has(observedKey)) {
        throw fail('native-id-mismatch');
      }
      active.add(observedKey);
      reserved = observedKey;
      const { account, source } = await readAccount(input, host.observed);
      const record = Object.freeze({
        cli, model: host.observed.model ?? model ?? 'default', ...(effort && { effort }), cwd, channel, sessionId: observedId, account, accountSource: source,
        expectedAccount, launchId, ...host.address, ...(channel === 'tui' && { space, ...(tab && { tab }) }),
        ...(input.agyDataDir && { agyDataDir: input.agyDataDir }),
      });
      handles.set(launchId, { host, record, input, directory, key: observedKey });
      return record;
    } catch (error) {
      if (host) {
        try { await host.close('force'); } catch { throw fail('startup-cleanup-failed'); }
      }
      if (reserved) active.delete(reserved);
      if (directory && error.code !== 'startup-cleanup-failed') await rm(directory, { recursive: true, force: true });
      throw error;
    } finally {
      if (key) locks.delete(key);
    }
  }

  function owned(record) {
    const handle = handles.get(record?.launchId);
    if (!handle || handle.record.cli !== record.cli || handle.record.sessionId !== record.sessionId ||
        handle.record.hcAddress !== record.hcAddress || handle.record.oarId !== record.oarId) throw fail('unknown-session');
    return handle;
  }

  async function close(record, { mode = 'graceful' } = {}) {
    if (!['graceful', 'force'].includes(mode)) throw fail('invalid-close-mode');
    const handle = owned(record);
    if (handle.closed) return handle.closed;
    handle.closing ??= (async () => {
      const result = await handle.host.close(mode);
      if (handle.directory) await rm(handle.directory, { recursive: true, force: true });
      active.delete(handle.key);
      handle.closed = Object.freeze({ ...result, closed: true, remainingPids: Object.freeze(result.remainingPids) });
      return handle.closed;
    })().finally(() => { handle.closing = undefined; });
    return handle.closing;
  }

  async function resume(record, overrides = {}) {
    const prior = handles.get(record?.launchId);
    if (prior && !owned(record).closed) throw fail('session-already-open');
    if (!record || typeof record !== 'object') throw fail('invalid-session-id');
    const { cli, sessionId, cwd, model, effort, account, expectedAccount, channel, space, tab, agyDataDir } = prior?.record ?? record;
    if (cli === 'agy' && agyDataDir && await agyStore() !== agyDataDir) throw fail('agy-data-dir-changed');
    return launch({ cli, sessionId, cwd, model: model === 'default' && cli !== 'codex' ? undefined : model,
      effort: overrides.effort ?? effort, expectedAccount: expectedAccount ?? account, channel: overrides.channel ?? channel, space: overrides.space ?? space,
      tab: overrides.tab ?? tab, initialPrompt: overrides.initialPrompt }, true);
  }

  async function verifyIdentity(record, expected = {}) {
    const handle = owned(record);
    if (handle.closed || handle.closing) throw fail('session-closed');
    const native = await handle.host.inspect();
    const proof = await readAccount(handle.input, native);
    const fields = {
      sessionId: [expected.sessionId ?? handle.record.sessionId, native.sessionId],
      cwd: [await canonical(expected.cwd ?? handle.record.cwd, 'expected cwd'), await canonical(native.cwd, 'observed cwd')],
      account: [expected.account ?? handle.record.expectedAccount ?? handle.record.account, proof.account],
    };
    const checks = Object.fromEntries(Object.entries(fields).map(([field, [wanted, observed]]) => {
      let status = 'unknown';
      if (wanted != null && observed != null) {
        const match = field === 'account' && handle.input.cli === 'agy' ?
          normalizedAgyAccount(wanted) === normalizedAgyAccount(observed) : wanted === observed;
        status = match ? 'match' : 'mismatch';
      }
      return [field, { expected: wanted ?? null, observed: observed ?? null, status }];
    }));
    return {
      ok: checks.sessionId.status === 'match' && checks.cwd.status === 'match',
      checks, accountSource: proof.source,
      differences: Object.keys(checks).filter(field => checks[field].status === 'mismatch'),
    };
  }

  async function checkClosed(record) {
    const handle = owned(record);
    if (!handle.closed) throw fail('session-not-closed');
    const remainingPids = await handle.host.remaining();
    return { ok: remainingPids.length === 0, remainingPids };
  }

  return { open: spec => launch(spec), resume, close, verifyIdentity, preflightAgy,
    checkClosed, readyForClose: async record => owned(record).host.readyForClose?.() };
}

const standard = createSessionManager({ agyDataDir: process.env.AGENT_SESSION_AGY_DATA_DIR });
export const { open, resume, close, verifyIdentity } = standard;
