import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [, self, ...rest] = process.argv;
const wrapped = basename(self) === 'vendor.mjs';
const [cli, ...args] = wrapped ? rest : [basename(self).replace(/^mock-/, ''), ...rest];
const cwd = process.cwd();
const saved = join(cwd, 'saved.json');
const pick = (...flags) => flags.map(flag => args.includes(flag) && args[args.indexOf(flag) + 1]).find(Boolean);

if (!wrapped) {
  if (args[0] === '--help') process.stdout.write('  --full   full interface\n');
  else if (args[0] === 'session') {
    try { process.stdout.write(readFileSync(saved)); } catch { process.stdout.write('[]'); }
  } else throw new Error('Unexpected fake provider query');
} else {
  const resumed = pick('resume', '--resume', '--conversation', '--session');
  const sessionId = resumed ?? pick('--session-id') ?? (cli === 'opencode' ? 'ses_fakeOpenCode01' : randomUUID());
  if (resumed && JSON.parse(readFileSync(saved))[0].id !== resumed) process.exit(11);
  if (cli === 'opencode' && !args.includes('--full')) process.exit(12);
  writeFileSync(saved, JSON.stringify([{ id: sessionId, directory: cwd, workDir: cwd }]));
  if (['codex', 'agy'].includes(cli)) {
    const sink = /'([^']+\/identity\.json)'/.exec(args.join(' '))?.[1];
    if (!sink) process.exit(13);
    const row = {
      session_id: sessionId, cwd, hook_event_name: 'SessionStart', agent_state: 'idle', task_count: 0,
    };
    if (cli === 'agy') row.account_email = process.env.AGENT_SESSION_TEST_AGY_EMAIL;
    const projected = spawnSync(process.execPath, [process.env.AGENT_SESSION_TEST_PROJECTION, cli, sink],
      { input: JSON.stringify(row), encoding: 'utf8' });
    if (projected.status !== 0) process.exit(14);
  }
  if (cli === 'claude') {
    const directory = join(process.env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, sessionId + '.jsonl'), JSON.stringify({ sessionId, cwd, type: 'user' }) + '\n');
  }
  if (process.env.AGENT_SESSION_TEST_EXIT_DELAY) {
    process.on('SIGTERM', () => setTimeout(() => process.exit(0), Number(process.env.AGENT_SESSION_TEST_EXIT_DELAY)));
  }
  setInterval(() => {}, 10000);
}
