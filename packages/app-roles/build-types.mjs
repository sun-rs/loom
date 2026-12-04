import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitDeclarations } from '../../scripts/emit-declarations.mjs';

const packages = fileURLToPath(new URL('../', import.meta.url));
for (const entry of ['app-memory/src/index.ts', 'app-roles/src/orchestrator.ts']) {
  emitDeclarations(join(packages, 'app-roles'), [join(packages, entry)], filename => {
    const [name, ...parts] = filename.split('/');
    return join(packages, name, 'dist/types', ...parts);
  });
}
