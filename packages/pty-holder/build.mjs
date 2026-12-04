import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { emitDeclarations } from '../../scripts/emit-declarations.mjs'

const result = await build({
  absWorkingDir: new URL('.', import.meta.url).pathname,
  tsconfig: 'tsconfig.json',
  entryPoints: ['service.ts', 'index.ts'],
  bundle: true,
  outdir: 'dist',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  metafile: true,
  external: ['node-pty'],
  banner: { js: 'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;' },
})

writeFileSync(new URL('./dist/metafile.json', import.meta.url), JSON.stringify(result.metafile))

const project = fileURLToPath(new URL('.', import.meta.url))
emitDeclarations(project, ['index.ts', 'service.ts'].map(entry => join(project, entry)),
  filename => join(project, 'dist/types', filename),
  specifier => specifier === '@loom/pty-holder-protocol' || specifier.startsWith('@loom/pty-holder-protocol/'))
