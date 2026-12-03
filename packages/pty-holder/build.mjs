import { writeFileSync } from 'node:fs'
import { build } from 'esbuild'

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
