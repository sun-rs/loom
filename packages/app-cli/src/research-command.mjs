#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [directory, ...args] = process.argv.slice(2);
if (!directory || !args.length) {
  console.error('Usage: research-command.mjs <role RPC directory> <command> [arguments]');
  process.exit(2);
}
const id = randomUUID(), path = join(directory, id);
writeFileSync(path + '.tmp', JSON.stringify(args), { mode: 0o600, flag: 'wx' });
renameSync(path + '.tmp', path + '.request');
const startsWorker = args[0] === 'card' && args[1] === 'start';
const deadline = Date.now() + (startsWorker ? 120_000 : 70_000);
while (!existsSync(path + '.result') && Date.now() < deadline) await sleep(125);
if (!existsSync(path + '.result')) {
  console.error('Research RPC timed out. Use status to check whether the operation was accepted.');
  process.exit(1);
}
const { stdout, stderr, exitCode } = JSON.parse(readFileSync(path + '.result', 'utf8'));
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = exitCode;
