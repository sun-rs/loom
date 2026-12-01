import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const root = process.env.AGENT_SESSION_TEST_ROOT;
const fixture = new URL('./vendor.mjs', import.meta.url).pathname;
const args = process.argv.slice(2);
const pick = flag => args[args.indexOf(flag) + 1];
const base = basename(process.argv[1]);
const state = join(root, 'panes.json');
const load = () => { try { return JSON.parse(readFileSync(state)); } catch { return []; } };
const rows = load();
const write = () => writeFileSync(state, JSON.stringify(rows));
const output = data => process.stdout.write(JSON.stringify(data));
const index = args.findIndex(value => value === '--');
const target = args.at(-1);
const find = id => rows.find(row => row.address === id || row.name === id);
const missing = () => { process.exitCode = 1; output({ error: { kind: 'not_found' } }); };

switch (args[0]) {
  case 'ls': {
    const tabs = new Map();
    for (const row of rows) {
      const id = row.labels['herdr.tab'];
      if (!tabs.has(id)) tabs.set(id, []);
      tabs.get(id).push({ terminal: row.address });
    }
    output({ spaces: [{ id: 'space-test', tabs: [{ id: 'tab-test', terminals: tabs.get('tab-test') ?? [] }] }] });
    break;
  }
  case 'run': {
    const argv = args.slice(index + 1);
    const nativeIndex = argv.findIndex((item, i) => i > 0 && item.startsWith('/'));
    const native = basename(argv[nativeIndex]).replace(/^mock-/, '');
    const cwd = pick('--cwd');
    const child = spawn(process.execPath, [fixture, native, ...argv.slice(nativeIndex + 1)], {
      cwd, detached: true, stdio: 'ignore',
    });
    child.unref();
    const labels = Object.fromEntries(args.slice(0, index).flatMap((item, i) =>
      item === '--label' ? [args[i + 1].split('=')] : []));
    const row = {
      name: pick('--name'), address: 't' + (rows.length + 20).toString(36), cwd, pid: child.pid, state: 'live',
      created_ms: Date.now(), turn: 1, status: { state: 'done' }, labels, keep: true,
      prompt: argv.find(value => value.startsWith('Reply with AGENT-SESSION-ACCEPT')),
    };
    if (native === 'kimi') row.status.app = 'kimi-code';
    if (native === 'kimi' && process.env.AGENT_SESSION_TEST_KIMI_BOOTING === '1') row.readsDuringStartup = 0;
    if (process.env.AGENT_SESSION_TEST_ECHO === '1') {
      row.turn = 0;
      row.status.state = 'idle';
    }
    rows.push(row);
    write();
    if (process.env.AGENT_SESSION_TEST_LOST === '1') missing();
    else output(row);
    break;
  }
  case 'get': {
    const row = find(target);
    if (row) output(row);
    else missing();
    break;
  }
  case 'keep': {
    const row = find(args[2]);
    row.keep = false;
    write();
    output(row);
    break;
  }
  case 'read': {
    const row = find(target);
    if (row?.readsDuringStartup !== undefined) {
      row.readsDuringStartup++;
      write();
      if (row.readsDuringStartup === 1) {
        output({ text: 'Kimi is starting' });
        break;
      }
    }
    const prompt = row?.prompt;
    const marker = /AGENT-SESSION-ACCEPT-[A-Z-]+/.exec(prompt)?.[0] ?? '';
    output({ text: process.env.AGENT_SESSION_TEST_ECHO === '1' ? prompt : marker + '\nType a message' });
    break;
  }
  case 'kill':
  case 'keys':
  case 'send': {
    const row = find(args[0] === 'kill' ? target : args[index + 1]);
    if (!row) { missing(); break; }
    const text = args[0] === 'keys' ? args.slice(index + 2, -1).map(key => key === 'space' ? ' ' : key).join('') : target;
    if (text.startsWith('Reply with AGENT-SESSION-ACCEPT')) {
      if (row.readsDuringStartup === 1) {
        process.exitCode = 1;
        output({ error: { kind: 'booting' } });
        break;
      }
      row.prompt = text;
      row.promptCommand = args[0];
      write();
    }
    const keys = args[0] === 'keys' ? args.slice(index + 2) : [];
    if (args[0] === 'kill' || /^\/(?:quit|exit)$/.test(text) || keys.join() === 'ctrl+d') {
      try { process.kill(row.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      row.state = 'finished';
      row.finishCommand = args[0];
      row.finishKeys = keys;
      write();
    }
    output(row);
    break;
  }
  default: throw new Error('Unexpected fake terminal call ' + base);
}
