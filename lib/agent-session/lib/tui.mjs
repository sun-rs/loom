import { join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { accountName, bootstrapMarker, CODEX_MODEL, nativeId, quit, tuiSpec } from './providers.mjs';
import { command, fail, json, readPrefix, until } from './system.mjs';
import { closeTerminal, confirmPlacement, launchTerminal, sameTerminal } from './lifecycle.mjs';

const addressPattern = /^t[0-9a-z]+$/;
const normalStatus = new Set(['idle', 'ready', 'done', 'resting']);
const kimiComposer = /type a message|ask anything|send a message|^[ \t]*(?:[│┃][ \t]*)?[>❯›][ \t]*[│┃]?[ \t]*$/im;
const pathMatches = async (requested, observed) => typeof observed === 'string' &&
  await realpath(observed).catch(() => null) === requested;

async function runHc(binary, verb, args, timeout) {
  const result = await command('/usr/bin/env', ['-u', 'HC_TERMINAL_ID', binary, verb, '--json', ...args], { timeout });
  const data = json(result.stdout);
  if (!result.code && data && !data.error) return data;
  if ((json(result.stderr)?.error ?? data?.error)?.kind === 'not_found' && verb === 'get') return null;
  throw fail(`hc-${verb}-failed`);
}

async function openCodeTuiEntry(options) {
  const result = await command(options.binary, ['--help'], { cwd: options.cwd });
  if (result.code) throw fail('opencode-help-failed');
  if (/(?:^|\s)--full(?:\s|,|$)/m.test(result.stdout)) return ['--full'];
  if (/(?:^|\s)--tui(?:\s|,|$)/m.test(result.stdout)) return ['--tui'];
  if (/^\s+(?:opencode\s+)?tui\b/im.test(result.stdout)) return ['tui'];
  if (/^\s*--standalone\s/m.test(result.stdout)) return ['--standalone'];
  return [];
}

async function nativeSessions({ cli, binary, cwd }) {
  const args = cli === 'kimi' ? ['session', 'list', '--cwd', cwd, '--json'] : ['session', 'list', '--format', 'json'];
  let result = await command(binary, args, { cwd, ...(cli === 'kimi' && { timeout: 15000 }) });
  let rows = json(result.stdout);
  if (cli === 'opencode' && (result.code || !Array.isArray(rows))) {
    result = await command(binary, ['--standalone', 'api', 'GET', '/session'], { cwd });
    const reply = json(result.stdout);
    rows = reply?.data ?? reply;
  }
  rows = rows?.sessions ?? rows;
  if (result.code || !Array.isArray(rows)) throw fail('native-session-list-unavailable');
  const matches = [];
  for (const row of rows) {
    const sessionId = nativeId(cli, row.id ?? row.sessionId);
    if (sessionId && await pathMatches(cwd, row.workDir ?? row.work_dir ?? row.directory ?? row.cwd)) {
      matches.push({ sessionId, cwd, account: null });
    }
  }
  return matches;
}

async function claudeTranscript(cwd, id, openedAt) {
  const config = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || homedir(), '.claude');
  const project = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
  const prefix = await readPrefix(join(config, 'projects', project, `${id}.jsonl`), 256 * 1024, { since: openedAt - 1000 });
  for (const line of prefix.split('\n')) {
    const row = json(line);
    if (row?.sessionId === id && !row.isSidechain && row.cwd) return { sessionId: id, cwd: row.cwd, account: null };
  }
  return null;
}

export async function openTui(options, { hcBinary, herdrBinary, directory, launchId, watchTree, startupTimeout, closeTimeout }) {
  const { cli, cwd, sessionId, space, tab, initialPrompt } = options;
  const acceptanceMarker = bootstrapMarker(initialPrompt);
  const acceptanceReply = acceptanceMarker &&
    new RegExp(`^\\s*[•●⏺◆┃│▏▌╎|*]*\\s*${acceptanceMarker}\\s*[┃│|]?\\s*$`, 'm');
  // HC sends may wait through its one-minute draft window.
  const sendTimeout = Math.max(5000, Math.min(startupTimeout, 65000));
  const call = (verb, ...args) => runHc(hcBinary, verb, args, verb === 'send' ? sendTimeout : 5000);
  const name = `agent-session-${launchId.slice(0, 18)}`;
  const labels = { 'agent-session.launch': launchId, 'herdr.space': space, ...(tab && { 'herdr.tab': tab }) };
  const belongs = row => row?.name === name && row.labels?.['agent-session.launch'] === launchId &&
    addressPattern.test(row.address);
  if (herdrBinary) {
    const listing = await command(herdrBinary, ['ls']);
    const place = json(listing.stdout)?.spaces?.find(candidate => candidate.id === space && !candidate.machine);
    if (listing.code || !place || tab && !place.tabs.some(candidate => candidate.id === tab)) throw fail('hc-placement-unavailable');
  }

  const listed = cli === 'kimi' || cli === 'opencode';
  const before = listed && !sessionId ? new Set((await nativeSessions(options)).map(row => row.sessionId)) : null;
  const { argv, plannedId } = tuiSpec(options, directory, cli === 'opencode' ? await openCodeTuiEntry(options) : []);
  const openedAt = Date.now();
  let bound, tree, discovered, statusRequested = false, kimiPromptSent = false;
  const screen = async () => (await call('read', '--lines', '0', bound.address))?.text ?? '';
  async function pane() {
    const row = await call('get', bound.address);
    if (!row) return null;
    if (!belongs(row) || !sameTerminal(bound, row)) {
      throw fail('hc-owner-changed');
    }
    return row;
  }
  async function bind(row) {
    if (!belongs(row) || !Number.isSafeInteger(row.created_ms)) {
      throw fail('hc-launch-unconfirmed');
    }
    bound = row;
    if (row.state === 'live') tree = await watchTree(row.pid);
    if (!await pathMatches(cwd, row.cwd)) throw fail('native-cwd-mismatch');
  }
  async function close(mode) {
    let forced = mode === 'force';
    await tree?.remaining();
    let row = await pane();
    if (row?.state === 'live' && row.keep) {
      await call('keep', bound.address, '--off');
      row = await pane();
      if (row?.keep) throw fail('hc-keep-enabled');
    }
    if (row?.state === 'live' && mode === 'graceful') {
      try {
        if (cli !== 'kimi' && normalStatus.has(row.status?.state)) {
          const keys = cli === 'codex' ? ['ctrl+d'] : [...quit[cli], 'enter'];
          await call('keys', '--', bound.address, ...keys);
        } else await call('send', '--', bound.address, quit[cli]);
      } catch (error) {
        if (error.code === 'hc-owner-changed') throw error;
      }
      await until(async () => (await pane())?.state !== 'live' && !(await tree?.remaining())?.length, closeTimeout);
      row = await pane();
    }
    if (row?.state === 'live') {
      forced = true;
      try { await closeTerminal(call, pane, { timeout: closeTimeout }); }
      catch (error) {
        if ((await pane())?.state === 'live' && !tree) throw error;
      }
    }
    let remainingPids = tree ? await tree.finish({ force: forced, timeout: closeTimeout }) : [];
    if (remainingPids.length && !forced) {
      forced = true;
      remainingPids = await tree.finish({ force: true, timeout: closeTimeout });
    }
    if (!await until(async () => (await pane())?.state !== 'live', closeTimeout) || remainingPids.length) {
      throw fail('processes-remain');
    }
    return { mode, forced, remainingPids };
  }

  async function inspectNative(row) {
    const hook = json(await readPrefix(join(directory, 'identity.json'), 8192, { whole: true }));
    if (nativeId(cli, hook?.sessionId)) return hook;
    if (cli === 'claude') return await claudeTranscript(cwd, plannedId, openedAt);
    if (listed) {
      const candidates = (await nativeSessions(options)).filter(candidate => sessionId ?
        candidate.sessionId === sessionId : !before.has(candidate.sessionId));
      if (candidates.length > 1) throw fail('native-session-ambiguous');
      return candidates[0];
    }
    if (cli === 'codex' && !initialPrompt && !statusRequested && normalStatus.has(row.status?.state)) {
      statusRequested = true;
      await call('send', '--', bound.address, '/status');
    }
    if (cli === 'codex' && statusRequested) {
      const text = await screen();
      const id = /^.*(?:Session|Session ID):\s+([a-f0-9-]{36})\b/im.exec(text)?.[1];
      if (nativeId(cli, id)) return {
        sessionId: id, cwd, model: /\bModel:\s+([^\s│]+)/i.exec(text)?.[1],
        account: accountName(/(?:Account|Email):\s+([^\s│]+)/i.exec(text)?.[1]),
      };
    }
    return null;
  }

  try {
    const created = await launchTerminal(call, { argv, cwd, name, labels, launchId });
    await bind(await call('get', created.address));
    if (!tree) throw fail('hc-exited-during-start');
    if (herdrBinary) {
      const placed = await confirmPlacement(async () => {
        const result = await command(herdrBinary, ['ls']);
        return !result.code && json(result.stdout)?.spaces?.find(item => item.id === space)?.tabs?.some(
          item => (!tab || item.id === tab) && item.terminals.some(terminal => terminal.terminal === bound.address));
      }, startupTimeout);
      if (!placed) throw fail('hc-placement-unconfirmed');
    }
    discovered = await until(async () => {
      const row = await pane();
      if (row?.state !== 'live') throw fail('hc-exited-during-start');
      if (cli === 'opencode' && row.status?.app === 'opencode-mini') throw fail('opencode-full-tui-unconfirmed');
      if (row.keep) {
        await call('keep', row.address, '--off');
        if ((await pane())?.keep) throw fail('hc-keep-enabled');
      }
      if (cli === 'kimi' && initialPrompt) {
        if (!kimiPromptSent) {
          if (!normalStatus.has(row.status?.state) || !kimiComposer.test(await screen())) return null;
          await call('send', '--', bound.address, initialPrompt);
          kimiPromptSent = true;
          return null;
        }
        if (acceptanceReply && (!normalStatus.has(row.status?.state) || !acceptanceReply.test(await screen()))) return null;
      }
      const native = await inspectNative(row);
      if (!native) return null;
      if (sessionId && sessionId !== native.sessionId) throw fail('native-id-mismatch');
      if (native.cwd && !await pathMatches(cwd, native.cwd)) throw fail('native-cwd-mismatch');
      if (cli === 'codex' && native.model && native.model !== CODEX_MODEL) throw fail('codex-model-forbidden');
      return { ...native, cwd: native.cwd ?? row.cwd };
    }, startupTimeout);
    if (!discovered) throw fail('native-identity-timeout');
    await tree.remaining();
    return {
      observed: discovered, address: { hcAddress: bound.address }, close,
      async remaining() {
        if ((await pane())?.state === 'live') throw fail('hc-session-still-running');
        return tree.remaining();
      },
      async inspect() {
        const row = await pane();
        if (row?.state !== 'live') throw fail('hc-session-ended');
        if (cli === 'opencode' && row.status?.app === 'opencode-mini') throw fail('opencode-full-tui-unconfirmed');
        const observed = await inspectNative(row) ?? discovered;
        return { ...observed, cwd: observed.cwd ?? row.cwd };
      },
      async readyForClose() {
        if (!initialPrompt) return;
        const confirmed = await until(async () => {
          const row = await pane();
          if (row?.state !== 'live') throw fail('hc-session-ended');
          if (!normalStatus.has(row.status?.state)) return false;
          if (acceptanceReply) return acceptanceReply.test(await screen());
          return row.turn > 0 || cli === 'agy' && (await inspectNative(row))?.agent_state === 'idle';
        }, startupTimeout);
        if (!confirmed) throw fail('bootstrap-turn-unconfirmed');
      },
    };
  } catch (error) {
    try {
      // Reconcile a lost launch response by both the generated name and ownership labels.
      const row = bound ?? await call('get', name);
      if (belongs(row)) {
        if (!bound) await bind(row);
        await close('force');
      }
    } catch { throw fail('startup-cleanup-failed'); }
    throw error;
  }
}
