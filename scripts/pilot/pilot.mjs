#!/opt/homebrew/bin/node
import { startResearch } from '../../packages/app-roles/src/research.mjs';
import { deepSeekMemory } from './memory-provider.mjs';
import * as config from './config.mjs';

await startResearch({
  ...config,
  mode: process.argv[2],
  live: process.argv[3] === '--live',
  defaultProjectConfig: new URL('./project.json', import.meta.url),
  createMemoryProvider: deepSeekMemory,
  proxy: new URL('./codex-proxy.mjs', import.meta.url),
  launchCommand: new URL('./pilot.mjs', import.meta.url),
});
