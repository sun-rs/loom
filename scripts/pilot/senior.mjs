import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '../../packages/pty-holder/dist/index.js';
import { classifyAgyScreen } from '../../packages/tui-runtime-agy/src/agy/screen.ts';
import { agyModel, settings, workspace } from './config.mjs';

const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function seniorLauncher(root, runtimeDir, ledger, stop) {
  const path = join(root, 'launch-agy');
  const subpath = path => `(subpath ${JSON.stringify(path)})`;
  const literal = path => `(literal ${JSON.stringify(path)})`;
  // agy runs shell tools through a new PTY. Existing devices remain fenced.
  const existingTtys = readdirSync('/dev').filter(name => /^ttys\d+$/.test(name))
    .map(name => literal(join('/dev', name))).join(' ');
  const profile = (role, outputs) => `(version 1) (allow default)
    (deny file-write*) (allow file-write* ${subpath(runtimeDir)} ${subpath(join(workspace, '.pilot', 'rpc-' + role))} ${outputs} ${literal('/dev/tty')})
    (allow file-write* ${literal('/dev/ptmx')} (regex #"^/dev/ttys[0-9]+$"))
    ${existingTtys && `(deny file-write* ${existingTtys})`}
    (allow file-write-data ${literal('/dev/null')})
    (deny file-read* ${subpath('/Users/sun/.codex')} ${subpath('/Users/sun/.claude')})
    (deny signal (target others))
    (deny network-outbound) (allow network-outbound (remote tcp "localhost:3425"))`;
  const leaderProfile = profile('leader', [
    subpath(join(workspace, 'cards')), subpath(join(workspace, 'candidates')), literal(join(workspace, 'RESEARCH.md')),
  ].join(' '));
  const auditorProfile = profile('auditor', literal(join(workspace, 'AUDIT.md')));
  // The wrapper for the holder's hook flags leaves the approved native command
  // intact. Each holder session has its own HOME and hook configuration.
  writeFileSync(path, `#!/bin/sh
set -eu
test "$#" -ge 8
test "$1" = --settings
test "$2" = ${shell(settings)}
test "$3" = --model
test "$4" = ${shell(agyModel)}
shift 4
mode=native
case "$1" in
  --mode) test "$2" = auto; mode=auto; shift 2 ;;
  --dangerously-skip-permissions) mode=skip; shift ;;
esac
test "$#" = 4
test "$1" = --gemini-dir
test "$3" = --app-data-dir
case "$2" in ${shell(runtimeDir)}/*/gemini) ;; *) exit 64 ;; esac
data="$4"
home="${'${data%/.gemini/antigravity-cli}'}"
case "$home" in
  ${shell(join(runtimeDir, 'leader'))}) profile=${shell(leaderProfile)} ;;
  ${shell(join(runtimeDir, 'auditor'))}) profile=${shell(auditorProfile)} ;;
  *) exit 64 ;;
esac
export HOME="$home" GEMINI_HOME="$home/.gemini" TMPDIR="$home/tmp"
export PATH=${shell(process.env.PATH)}
export GEMINI_API_KEY=magpie-agy GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425
export GIT_OPTIONAL_LOCKS=0
unset GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS GEMINI_API_KEY_FILE
/bin/mkdir -p "$GEMINI_HOME/config" "$TMPDIR"
/bin/ln -s "$2/config/hooks.json" "$GEMINI_HOME/config/hooks.json"
set --
case "$mode" in
  auto) set -- --mode auto ;;
  skip) set -- --dangerously-skip-permissions ;;
esac
exec /usr/bin/sandbox-exec -p "$profile" /Users/sun/.local/bin/agy --settings ${shell(settings)} --model ${shell(agyModel)} "$@"
`, { mode: 0o700 });
  const client = new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
  const sessions = new Map();
  return {
    client, sessions,
    async usage() {
      const totals = [];
      for (const [role, sessionId] of sessions) {
        const { agent } = await client.request('getSnapshot', { sessionId, scrollbackRows: 0 });
        if (!agent?.path || !realpathSync(agent.path).startsWith(runtimeDir + '/')) continue;
        const total = { role, responses: 0, metered: 0, input: 0, cacheRead: 0, output: 0 };
        for (const line of readFileSync(agent.path, 'utf8').trim().split('\n')) {
          let record;
          try { record = JSON.parse(line); } catch { continue; }
          if (record.type !== 'PLANNER_RESPONSE' || record.source !== 'MODEL' || record.status !== 'DONE') continue;
          total.responses++;
          if (![record.input_tokens, record.cache_read_tokens, record.output_tokens]
            .every(value => Number.isSafeInteger(value) && value >= 0)) continue;
          total.metered++;
          total.input += record.input_tokens;
          total.cacheRead += record.cache_read_tokens;
          total.output += record.output_tokens;
        }
        totals.push(total);
      }
      return totals;
    },
    options(role, data) {
      mkdirSync(data, { recursive: true, mode: 0o700 });
      return { executable: [path, '--settings', settings, '--model', agyModel], agyDataDir: data,
        onAgyReady: address => { sessions.set(role, address); },
        async beforeObserve() {
          const sessionId = sessions.get(role), deadline = Date.now() + 15_000;
          while (sessionId && !stop.aborted && Date.now() < deadline) {
            const { agent } = await client.request('getSnapshot', { sessionId, scrollbackRows: 0 });
            const idle = agent?.snapshots.at(-1);
            if (idle?.state === 'idle' && agent.snapshots.some(snapshot => snapshot.state === 'done' &&
                snapshot.turn === idle.turn && snapshot.agy?.terminal?.kind === 'completed')) {
              ledger('agy.bootstrap.completed', { role, sessionId });
              return;
            }
            await delay(100);
          }
          throw new Error('Native agy bootstrap did not reach a completed, idle state');
        } };
    },
    async bootstrap(role, opening, book) {
      await client.ensureConnected();
      let ended = false;
      void opening.finally(() => { ended = true; }).catch(() => {});
      let theme = false, optedOut = false, done = false, nav = 0, trusted = false, dismissed = false, sent = false;
      let readyAt = 0, screenKind, attached;
      const seen = new Set(sessions.values());
      while (!ended && !stop.aborted) {
        const roster = await client.request('listSessions', undefined);
        const pane = roster.sessions.find(row => row.cwd === workspace && row.isAlive && !seen.has(row.sessionId));
        if (!pane) { await delay(100); continue; }
        if (attached !== pane.sessionId) {
          const attachment = await client.request('createOrAttach', { sessionId: pane.sessionId, attachOnly: true, cols: 240, rows: 30 });
          if (attachment.isNew || attachment.pid !== pane.pid || pane.pid === 26721) throw new Error('Unexpected bootstrap PTY identity');
          attached = pane.sessionId;
        }
        const { snapshot, agent } = await client.request('getSnapshot', { sessionId: pane.sessionId, scrollbackRows: 0, visibleProjection: true });
        const lines = snapshot?.visibleProjection?.lines ?? [];
        const screen = lines.join('\n'), kind = classifyAgyScreen(lines).kind;
        if (kind !== screenKind) { ledger('agy.screen', { role, kind }); screenKind = kind; }
        const key = async data => client.request('write', { sessionId: pane.sessionId, data });
        const enter = () => key(snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[13u' : '\r');
        if (!theme && screen.includes('Choose your color scheme:') && /^\s*> terminal\s/m.test(screen) && screen.includes('[Next]')) {
          theme = true; await enter();
        } else if (!done && screen.includes('Terms of Service & Data Use')) {
          if (!optedOut && /^\s*> \[x\] Yes, I agree to help improve/m.test(screen)) {
            optedOut = true; await enter();
          } else if (optedOut && />\s+Done(?:\s|$)/m.test(screen)) {
            done = true; await enter();
          } else if (optedOut && nav < 2) {
            await key((snapshot.modes.applicationCursor ? '\x1bO' : '\x1b[') + (nav++ ? 'C' : 'B'));
            await delay(250);
          }
        } else if (!trusted && lines.some(line => line.trim() === workspace) &&
          screen.includes('Do you trust the contents of this project?') && /^\s*[>❯›]\s+Yes, I trust this folder\s*$/m.test(screen)) {
          trusted = true; await enter();
        } else if (!dismissed && kind === 'announcement' && /esc to dismiss/i.test(screen)) {
          dismissed = true; await key(snapshot.modes.kittyKeyboardFlags & 8 ? '\x1b[27u' : '\x1b');
        } else if (!sent && sessions.get(role) === pane.sessionId && !agent && kind === 'composer' && screen.includes(agyModel)) {
          readyAt ||= Date.now();
          if (Date.now() - readyAt >= 1200) {
            book('agy', role, 'bootstrap');
            sent = true;
            await key('Reply with exactly PILOT_READY. Do not use tools.');
            await enter();
          }
        }
        if (['auth', 'failure'].includes(kind)) ledger('agy.refused', { role, kind });
        await delay(130);
      }
      return opening;
    },
  };
}
