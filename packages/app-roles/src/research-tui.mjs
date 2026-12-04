import { spawn } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';

const [home, command] = process.argv.slice(2);
const path = join(home, 'thread.json');
const env = { HOME: home, CODEX_HOME: home, CODEX_SQLITE_HOME: home, TMPDIR: home,
  PATH: process.env.PATH, TERM: process.env.TERM, RUST_LOG: 'off' };
let child, loaded, closed = false;
function close() {
  closed = true;
  changes.close();
  child?.kill();
}
function attach() {
  if (closed) return;
  if (!existsSync(path)) return close();
  const args = readFileSync(path, 'utf8');
  if (args === loaded) return;
  if (child) { child.kill(); return; }
  loaded = args;
  child = spawn(command, JSON.parse(args), { env, stdio: 'inherit' });
  child.once('error', error => { console.error(error.message); process.exit(1); });
  child.once('exit', () => { child = undefined; attach(); });
}
const changes = watch(home, (_event, name) => { if (name === 'thread.json') attach(); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, close);
attach();
