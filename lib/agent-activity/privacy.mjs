const mask = '[REDACTED]';
const tokenPart = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\[^\r\n]|[^\s"'\\,;|&()<>]/;
const value = '(?:' + tokenPart.source + ')+';
const secretName = /[\w.-]*(?:token|secret|password|passwd|credential|api[_-]?key|private[_-]?key|access[_-]?key|authorization|cookie)[\w.-]*/;
const assignment = new RegExp(/(?<![\w.-])([A-Za-z_][\w.-]*=)/.source + value, 'g');
const named = new RegExp(/(?<![\w.-])(["']?)/.source + secretName.source + /\1[ \t]*:[ \t]*/.source + value, 'gi');
const flags = new RegExp(/(?<![\w.-])--/.source + secretName.source + /(?:[ \t]*=[ \t]*|[ \t]+)/
  .source + value, 'gi');
const shortFlags = new RegExp(/(?<!\S)-(?:u|H|p)[ \t]*/.source + value, 'g');

export function redact(text) {
  if (typeof text !== 'string') return null;
  return text
    .replace(/\\u00([2-7][\da-f])/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi, mask)
    .replace(/(:\/\/)[^\s/@]+@/g, '$1' + mask + '@')
    .replace(/\b((?:proxy[-_])?authorization|(?:set[-_])?cookie)\s*["']?\s*:[^\r\n]*/gi, '$1: ' + mask)
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;|)]+/gi, mask)
    .replace(flags, mask)
    .replace(shortFlags, mask)
    .replace(named, mask)
    .replace(assignment, '$1' + mask)
    .replace(/\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]+|(?:gh[pousr]_|github_pat_|xox[baprs]-|AIza|hf_|npm_|pypi-|kmi-)[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, mask)
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, mask);
}

export function historyText(text, raw = false) {
  if (raw || typeof text !== 'string') return text;
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi, mask)
    .replace(/\b(?:Bearer|Basic)(?:\s|\\[trn])+[A-Za-z0-9._~+/-]+=*/gi, mask)
    .replace(/(?<![\w-])eyJ[\w-]+(?:\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]+|\.[\w-]+\.[\w-]*)/g, mask)
    .replace(/(?<![\w-])(?:(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AIza|hf_|npm_|pypi-|kmi-)[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}(?![\w-]))/g, mask);
}

export function sourceFile(file, basename) {
  return basename ? file.split(/[\\/]/).filter(Boolean).at(-1) ?? 'transcript' : file;
}

export function clip(value, limit) {
  if (value === null || value.length <= limit) return value;
  const characters = [...value.slice(0, limit * 2)];
  return characters.length <= limit ? value : characters.slice(0, limit - 1).join('') + '…';
}

export function testEvidence(output, lines, chars) {
  if (output === null) return { tail: null, truncated: false, totals: null };
  const rows = output.replace(/\r?\n$/, '').split('\n');
  const totals = testTotals(output);
  const characters = [...rows.slice(-lines).join('\n')];
  return { tail: characters.slice(-chars).join(''), truncated: rows.length > lines || characters.length > chars, totals };
}

export function testTotals(output) {
  const text = output.replace(/\r(?=\n|$)/g, '');
  const tap = [...text.matchAll(/^# tests (\d+)[ \t]*\n(?:# suites \d+[ \t]*\n)?# pass (\d+)[ \t]*\n# fail (\d+)[ \t]*$/gm)].at(-1);
  const spec = [...text.matchAll(/^ℹ tests (\d+)[ \t]*\n(?:ℹ suites \d+[ \t]*\n)?ℹ pass (\d+)[ \t]*\nℹ fail (\d+)[ \t]*$/gm)].at(-1);
  const asTotal = (passed, count) => Number.isSafeInteger(passed) && Number.isSafeInteger(count) &&
    passed <= count ? { passed, total: count } : null;
  const node = tap ?? spec;
  if (node && Number(node[2]) + Number(node[3]) <= Number(node[1])) {
    return asTotal(Number(node[2]), Number(node[1]));
  }
  const vitest = /^[ \t]*Tests[ \t]+(\d+) passed[ \t]+\((\d+)\)[ \t]*$/m.exec(text);
  if (vitest) return asTotal(Number(vitest[1]), Number(vitest[2]));
  const jest = /^Tests:[ \t]+(?:\d+ failed, )?(\d+) passed, (\d+) total[ \t]*$/m.exec(text);
  return jest ? asTotal(Number(jest[1]), Number(jest[2])) : null;
}
