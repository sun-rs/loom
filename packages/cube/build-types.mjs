import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitDeclarations } from '../../scripts/emit-declarations.mjs';

const packages = fileURLToPath(new URL('../', import.meta.url));
const entries = ['cube', 'cube-hist', 'cube-state', 'cube-memory', 'codex-hosted', 'tui-runtime'];
emitDeclarations(join(packages, 'cube'), entries.map(name => join(packages, name, 'src/index.ts')), filename => {
  const [name, ...parts] = filename.split('/');
  return join(packages, name, 'dist/types', ...parts);
});
