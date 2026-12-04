import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { emitDeclarations } from '../../scripts/emit-declarations.mjs'

const project = fileURLToPath(new URL('.', import.meta.url))
const entry = join(project, 'src/index.ts')
await build({
  absWorkingDir: project,
  entryPoints: [entry],
  bundle: true,
  outfile: 'dist/index.js',
  platform: 'node',
  format: 'esm',
  target: 'node24'
})
emitDeclarations(project, [entry], filename =>
  join(project, 'dist/types', filename.slice(basename(project).length + 1))
)
