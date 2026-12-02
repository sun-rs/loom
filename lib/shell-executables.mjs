import { basename } from 'node:path';

const assignment = /^[A-Za-z_]\w*=/;
const shell = /^(?:sh|bash|zsh|dash|ksh)$/;
const prefixes = new Set(['env', 'command', 'exec']);
const controlPrefix = /^(?:!|\{|if|then|elif|else|while|until|do)$/;
const separator = /[\n;&|()]/;
const wordBoundary = /[ \t\r\n;&|()<>]/;
const redirect = /(?:[0-9]+)?(?:<<<|<<-?|<>|>>|>\||[<>]&|&>>?|[<>])/y;

function executable(words, found, visit, redirects, scope) {
  let at = 0;
  let environment = false;
  let directory;
  while (at < words.length) {
    const { value, raw } = words[at++];
    if (assignment.test(environment ? value : raw ?? '')) continue;
    const name = basename(value);
    if (prefixes.has(name)) {
      environment = name === 'env';
      while (words[at]?.value.startsWith('-')) {
        const option = words[at++].value;
        if (option === '--') break;
        if (name === 'command' && /^-[pvV]*[vV][pvV]*$/.test(option)) {
          if (redirects?.length) visit?.({ argv: [], redirects, scope });
          return;
        }
        if (environment && /^(?:-C|--chdir)$/.test(option)) directory = words[at]?.value;
        if (environment && option.startsWith('--chdir=')) directory = option.slice(8);
        if ((name === 'exec' && /^-[cla]*a[cla]*$/.test(option)) ||
            (environment && /^(?:-u|-C|-P|--unset|--chdir)$/.test(option))) at++;
      }
      continue;
    }
    const executableIndex = at - 1;
    let inlineCommand;
    let shellOperands;
    if (shell.test(name)) {
      while (words[at]?.value.startsWith('-')) {
        const option = words[at++].value;
        if (option === '--' || option === '-') break;
        if (/^-[a-z]*c[a-z]*$/i.test(option)) {
          inlineCommand = words[at++]?.value;
          break;
        }
        if (['-o', '-O'].includes(option)) at++;
      }
      if (visit) shellOperands = words.slice(at).map(word => word.value);
    }
    found?.push(value);
    if (visit) {
      const invocation = words.slice(executableIndex);
      visit({ argv: invocation.map(word => word.value), rawArgv: invocation.map(word => word.raw),
        redirects, scope, directory, shellOperands, prefix: words.slice(0, executableIndex).map(word => word.value) });
    }
    if (inlineCommand !== undefined) scanShell(inlineCommand, found, false, visit, { parent: scope, directory });
    return;
  }
  if (redirects?.length) visit?.({ argv: [], redirects, scope });
}

// Read literal words and command boundaries without expanding variables or
// running a shell. Quoted text is data, except for nested shell expressions.
function scanShell(text, found, hereText = false, visit, root = {}) {
  let at = 0;
  const processSubstitution = () => (text[at] === '<' || text[at] === '>') && text[at + 1] === '(';

  function fragment(quote, end, scope) {
    let result = '';
    while (at < text.length) {
      const char = text[at];
      if (quote ? char === quote : char === end || wordBoundary.test(char) && !processSubstitution()) break;
      if (!quote && (char === "'" || char === '"')) {
        at++;
        result += fragment(char, undefined, scope);
        if (text[at] === char) at++;
      } else if (quote !== "'" && char === '\\' && at + 1 < text.length) {
        const next = text[at + 1];
        if (next !== '\n') result += quote === '"' && !'$"`\\'.includes(next) ? char + next : next;
        at += 2;
      } else if (quote !== "'" && (text.startsWith('$(', at) || char === '`' || !quote && processSubstitution())) {
        const start = at;
        const arithmetic = text.startsWith('$((', at);
        at += char === '`' ? 1 : arithmetic ? 3 : 2;
        commands(char === '`' ? '`' : ')', !arithmetic, { parent: scope });
        if (arithmetic && text[at] === ')') at++;
        result += text.slice(start, at);
      } else {
        result += char;
        at++;
      }
    }
    return result;
  }

  function word(end, scope) {
    const start = at;
    const value = fragment(undefined, end, scope);
    return { value, raw: text.slice(start, at) };
  }

  function skipHereDocuments(documents, scope) {
    for (const { delimiter, stripTabs, expand } of documents.splice(0)) {
      const body = at;
      while (at < text.length) {
        const lineStart = at;
        const lineEnd = text.indexOf('\n', at);
        const line = text.slice(at, lineEnd < 0 ? text.length : lineEnd);
        at = lineEnd < 0 ? text.length : lineEnd + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) {
          if (expand) scanShell(text.slice(body, lineStart), found, true, visit, scope);
          break;
        }
      }
    }
  }

  function commands(end, collect, scope) {
    const words = [], documents = [], redirects = [];
    function finish() {
      if (collect) executable(words, found, visit, redirects, scope);
      words.length = 0;
      redirects.length = 0;
    }
    while (at < text.length) {
      const char = text[at];
      if (char === end) { at++; break; }
      if (/[ \t\r]/.test(char)) { at++; continue; }
      if (char === '#') {
        const lineEnd = text.indexOf('\n', at);
        at = lineEnd < 0 ? text.length : lineEnd;
        continue;
      }
      redirect.lastIndex = at;
      const redirection = processSubstitution() ? undefined : redirect.exec(text)?.[0];
      if (redirection) {
        at += redirection.length;
        while (at < text.length && /[ \t]/.test(text[at])) at++;
        const { value, raw } = word(end, scope);
        if (raw && /<<-?$/.test(redirection)) documents.push({ delimiter: value,
          stripTabs: redirection.endsWith('-'), expand: value === raw });
        else if (visit && raw && !/<<<|[<>]&/.test(redirection)) redirects.push({ target: value, write: redirection.includes('>') });
      } else if (separator.test(char)) {
        finish();
        at++;
        if (char === '(') commands(')', collect, { parent: scope });
        if (char === '\n') skipHereDocuments(documents, scope);
      } else {
        const token = word(end, scope);
        if (!words.length && token.value === token.raw && controlPrefix.test(token.value)) continue;
        if (token.raw) words.push(token);
        else at++;
      }
    }
    finish();
  }

  if (hereText) fragment('heredoc', undefined, root);
  else commands(undefined, true, root);
}

export function shellExecutables(command) {
  const found = [];
  if (typeof command === 'string') scanShell(command, found);
  else if (Array.isArray(command) && command.every(value => typeof value === 'string')) {
    executable(command.map(value => ({ value })), found);
  }
  return found;
}

export function visitShellInvocations(command, visit) {
  if (typeof command === 'string') scanShell(command, undefined, false, visit);
  else if (Array.isArray(command) && command.every(value => typeof value === 'string')) {
    executable(command.map(value => ({ value })), undefined, visit, [], {});
  }
}

// An allowlisted shell invocation must be literal argv, with no operators,
// expansions, wrappers, redirections, or concatenated quoted fragments.
export function literalShellArgv(command) {
  if (Array.isArray(command)) return command.every(value => typeof value === 'string') ? command : undefined;
  if (typeof command !== 'string' || /[\r\n]/.test(command)) return;
  const words = /[A-Za-z0-9_./:=@+-]+|'[A-Za-z0-9_./:=@+ -]+'|"[A-Za-z0-9_./:=@+ -]+"/g;
  const args = [];
  let end = 0;
  for (const { 0: word, index } of command.matchAll(words)) {
    if (!(args.length ? /^[ \t]+$/ : /^[ \t]*$/).test(command.slice(end, index))) return;
    args.push(/^['"]/.test(word) ? word.slice(1, -1) : word);
    end = index + word.length;
  }
  if (/^[ \t]*$/.test(command.slice(end))) return args;
}
