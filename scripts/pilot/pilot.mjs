#!/opt/homebrew/bin/node
import { chmodSync, constants, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { startResearch } from '../../packages/app-roles/src/research.mjs';
import { deepSeekMemory } from './memory-provider.mjs';
import * as config from './config.mjs';

await startResearch({
  ...config,
  mode: process.argv[2],
  live: process.argv[3] === '--live',
  defaultProjectConfig: new URL('./project.json', import.meta.url),
  createMemoryProvider: deepSeekMemory,
  prepareWorker(runtime) {
    const auth = join(runtime, 'auth.json');
    copyFileSync(join(config.defaultCodexHome, 'auth.json'), auth, constants.COPYFILE_EXCL);
    chmodSync(auth, 0o600);
  },
  proxy: new URL('./codex-proxy.mjs', import.meta.url),
  launchCommand: new URL('./pilot.mjs', import.meta.url),
});
