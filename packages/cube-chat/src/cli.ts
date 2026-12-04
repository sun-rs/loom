#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { AppServerHost, cubeRuntimes } from '@loom/cube';
import { openSession, runChat } from './chat.ts';

const usage = 'cube-chat --runtime <id> [--resume <native-id>] [--cwd <directory>]';

async function main() {
  const { values } = parseArgs({ options: {
    runtime: { type: 'string' }, resume: { type: 'string' }, cwd: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return console.log(usage);
  if (!values.runtime || values.resume === '') throw new Error(usage);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('cube-chat needs an interactive terminal');
  const cwd = realpathSync(values.cwd ?? process.cwd());
  const agent = values.runtime === 'agy-holder' ? 'agy'
    : ['tui', 'claude-holder'].includes(values.runtime) ? 'claude' : undefined;
  const runtimeDir = process.env.CUBE_HOLDER_DIR;
  if (agent && !runtimeDir) throw new Error('Set CUBE_HOLDER_DIR to the running holder runtime directory');
  const codex = values.runtime === 'codex-hosted'
    ? new AppServerHost({ scope: process.env.CUBE_CODEX_SCOPE ?? process.env.CUBE_CODEX_PROJECT ?? cwd, cwd, stateDir: process.env.CUBE_CODEX_STATE_DIR })
    : undefined;
  const runtime = cubeRuntimes({ codex, tui: agent && runtimeDir ? () => ({ agent, runtimeDir }) : undefined })
    .require(agent ? 'tui' : values.runtime);
  const resume = values.resume ?? (codex && (await codex.createThread({ name: 'Cube Chat' })).threadId);
  const session = await openSession(runtime, { cwd, resume });
  await runChat(session, values.runtime);
  console.log(stripVTControlCharacters(`Session ${session.id}`));
}

main().catch(error => {
  console.error(stripVTControlCharacters(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
