import { Buffer } from 'node:buffer';
import { styleText, TextDecoder } from 'node:util';
import { renderHelp, renderUsageError } from './help.mjs';
import { document, layout, renderList } from './render.mjs';
import { wrapText } from './width.mjs';

export { loadManifest, validateManifest } from './manifest.mjs';
export { parseInvocation } from './invocation.mjs';
export { renderHelp, renderSkillIndex } from './help.mjs';
export { renderList } from './render.mjs';
export { displayWidth, wrapText } from './width.mjs';

function json(document) {
  if (typeof document !== 'string' && !Buffer.isBuffer(document)) {
    throw new TypeError('JSON mode requires the existing serialized JSON document');
  }
  const text = Buffer.isBuffer(document) ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(document) : document;
  JSON.parse(text);
  return document;
}

function textBody(content, terminal) {
  if (content === undefined || content === '') return '';
  if (typeof content === 'string') {
    return document(wrapText(content.replace(/\r?\n$/, ''), layout(terminal).width));
  }
  return renderList(content, terminal);
}

export function renderOutput(manifest, invocation, result = {}, terminals = {}) {
  const error = invocation.kind === 'error' ? invocation.error : result.error;
  const exitCode = invocation.exitCode ?? result.exitCode ?? (error ? 1 : 0);
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255 || error && !exitCode) {
    throw new RangeError('Invalid exit code for command result');
  }

  if (invocation.mode === 'json') return { stdout: json(result.jsonDocument), stderr: '', exitCode };
  if (error) return { stdout: '', stderr: renderUsageError(manifest, invocation, error, terminals.stderr), exitCode };
  const stdout = invocation.kind === 'help'
    ? renderHelp(manifest, invocation.entry.path, invocation.view, terminals.stdout)
    : textBody(result.human, terminals.stdout);
  const warnings = (result.warnings ?? []).map(message => textBody('Warning: ' + message, terminals.stderr)).join('');
  return { stdout, stderr: warnings && layout(terminals.stderr).color
    ? styleText('yellow', warnings, { validateStream: false }) : warnings, exitCode };
}
