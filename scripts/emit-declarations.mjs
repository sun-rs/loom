import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';

export function emitDeclarations(project, entries, outputFor, bundledImports = () => false) {
  const ts = createRequire(resolve(project, 'package.json'))('typescript');
  const host = { getCanonicalFileName: file => file, getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => ts.sys.newLine };
  function verify(diagnostics) {
    if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
  }

  const config = ts.getParsedCommandLineOfConfigFile(resolve(project, 'tsconfig.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: diagnostic => verify([diagnostic]),
  });
  verify(config.errors);
  const options = { ...config.options, rootDir: dirname(project),
    noEmit: false, declaration: true, emitDeclarationOnly: true, noEmitOnError: true };
  const program = ts.createProgram(entries, options);
  const declarations = new Map();
  const result = program.emit(undefined, (filename, source, _bom, _onError, sourceFiles) => {
    const [input] = sourceFiles;
    declarations.set(input.fileName, { output: outputFor(relative(options.rootDir, filename)), source });
  });
  verify(result.diagnostics);

  // The runtime sources use Node's .ts imports or esbuild's extensionless imports.
  // Emit NodeNext specifiers for the declaration tree and keep external package imports by name.
  const written = new Set();
  function write(input) {
    if (written.has(input)) return;
    written.add(input);
    const { output, source } = declarations.get(input);
    let contents = source;
    for (const { fileName, pos, end } of ts.preProcessFile(source).importedFiles.reverse()) {
      if (!fileName.startsWith('.') && !bundledImports(fileName)) continue;
      const target = ts.resolveModuleName(fileName, input, options, ts.sys).resolvedModule?.resolvedFileName;
      const emitted = declarations.get(target);
      if (emitted) write(target);
      const declaration = emitted?.output ?? target;
      if (!declaration || !/\.d\.[cm]?ts$/.test(declaration)) {
        throw new Error(`Cannot resolve declaration import ${fileName} from ${input}`);
      }
      const path = relative(dirname(output), declaration).split(sep).join('/')
        .replace(/\.d\.([cm]?)ts$/, '.$1js');
      const specifier = path.startsWith('../') ? path : `./${path}`;
      contents = contents.slice(0, pos + 1) + specifier + contents.slice(end + 1);
    }
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, contents);
  }
  for (const entry of entries) write(entry);
}
