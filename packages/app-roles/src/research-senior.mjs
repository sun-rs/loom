import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DaemonClient, getDaemonSocketPath, getDaemonTokenPath } from '../../pty-holder/dist/index.js';
import { classifyAgyScreen } from '../../tui-runtime-agy/src/agy/screen.ts';

const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";

export function seniorSandbox(runtimeDir, workspace, role, inbox) {
  return { denyRead: [getDaemonTokenPath(runtimeDir)], writePaths: [join(runtimeDir, role), inbox,
    ...(role === 'leader' ? [join(workspace, 'cards'), join(workspace, 'candidates')] : [join(workspace, 'audit-cards')])],
    files: [join(workspace, role === 'leader' ? 'RESEARCH.md' : 'AUDIT.md')] };
}

export function seniorLauncher(root, runtimeDir, ledger, stop, { agyModel, settings, workspace, agyExecutable = '/Users/sun/.local/bin/agy' }) {
  const path = join(root, 'launch-agy');
  // The wrapper for the holder's hook flags leaves the approved native command
  // intact. Repoint the role's hook config to the current holder session.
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
  ${shell(join(runtimeDir, 'leader'))}|${shell(join(runtimeDir, 'auditor'))}) ;;
  *) exit 64 ;;
esac
export HOME="$home" GEMINI_HOME="$home/.gemini" TMPDIR="$home/tmp"
export PATH=${shell(process.env.PATH)}
export GEMINI_API_KEY=magpie-agy GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:3425
export GIT_OPTIONAL_LOCKS=0
unset GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS GEMINI_API_KEY_FILE
/bin/mkdir -p "$GEMINI_HOME/config" "$TMPDIR"
/bin/ln -sfn "$2/config/hooks.json" "$GEMINI_HOME/config/hooks.json"
set --
case "$mode" in
  auto) set -- --mode auto ;;
  skip) set -- --dangerously-skip-permissions ;;
esac
exec ${shell(agyExecutable)} --settings ${shell(settings)} --model ${shell(agyModel)} "$@"
`, { mode: 0o700 });
  const client = new DaemonClient({ socketPath: getDaemonSocketPath(runtimeDir), tokenPath: getDaemonTokenPath(runtimeDir) });
  const sessions = new Map();
  return {
    client, sessions,
    sandbox(role, inbox) {
      return { ...seniorSandbox(runtimeDir, workspace, role, inbox), settings, port: 3425 };
    },
    options(role, data) {
      mkdirSync(data, { recursive: true, mode: 0o700 });
      return { executable: [path, '--settings', settings, '--model', agyModel], agyDataDir: data,
        hookEndpointDir: join(runtimeDir, role, 'hooks'),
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
