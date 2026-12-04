import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitDeclarations } from '../../scripts/emit-declarations.mjs';

const packages = fileURLToPath(new URL('../', import.meta.url));
const entries = ['orch', 'orch-memory', 'orch-session'];
emitDeclarations(join(packages, 'orch'), entries.map(name => join(packages, name, 'src/index.ts')), filename => {
  const [name, ...parts] = filename.split('/');
  return join(packages, name, 'dist/types', ...parts);
});
