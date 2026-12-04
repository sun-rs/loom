import { realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isCredentialPath } from './evidence-path.mjs';

const sha = /(?<![\w-])(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{7,39})(?![\w-])/gi;
const deliveryMarker = /\[loom:[^\]\r\n]+\]/gi;
const opaqueId = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const gitReference = /(?:\b(?:git\s+(?:show|rev-parse|checkout|merge|cherry-pick)|sha(?:-?[12])?|commit(?:ted)?|head)|提交(?:号|哈希)?|基线|合入(?:到|至)?)(?:\s*(?:是|为|为：|[:：=@#（(]|\b(?:is|at|to)\b))*\s*$/i;
const noticeLine = /^\s*(?:[-*]\s+)?(?:Loom drift and fact checks|fact-miss\s+\S+\s+·\s+.+)\s*$/i;
const pathToken = /(?<![\w/~@+-])(?:\/?[\w.@+-]+(?:\/[\w.@+-]+)+\/?|[\w.-]+\.[a-z][a-z0-9]{0,9})(?![\w/@+-])/gi;
const named = /\b(tests?|metrics?)(?:\s+names?)?\s*(?::|=|\s)\s*([\x60"'][^\x60"'\r\n]+[\x60"'](?:\s*(?:,|\band\b)\s*[\x60"'][^\x60"'\r\n]+[\x60"'])*)|(?:测试(?:名(?:称)?)?|指标(?:名(?:称)?)?)\s*[:：]?\s*([\x60"'][^\x60"'\r\n]+[\x60"'])/gi;
const bareName = /\b(tests?|metrics?)(?:\s+names?)?\s*[:=]\s*([A-Za-z_][\w:-]*)|(?:测试(?:名(?:称)?)?|指标(?:名(?:称)?)?)\s*[:：]\s*([A-Za-z_][\w:-]*)/gi;
const identifier = /^(?:test[_A-Z]\w*|[a-z]\w*(?:::\w+)+)$/;
const specialFile = /^(?:Makefile|Dockerfile|README|LICENSE|AGENTS\.md|\.gitignore|\.gitattributes)$/i;
const commandPrefix = /^(?:git|loom|npm|node|cargo|pytest|make|cd|npx|pnpm|yarn|bun|go|python[23]?|"?\$LOOM_BIN"?)\s|^-/;
const pathExtensions = new Set('bash bat bz2 c cc cfg cjs cmake conf cpp css csv diff dockerfile env go gz h hpp html ini java js json jsonl jsx kt lock log md mjs patch pdf plist png proto py rb rs sh sql sqlite svg swift tar toml ts tsx txt xml yaml yml zip zsh'.split(' '));
const ratio = /^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/;
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const quotedSha = /^(?:[a-f0-9]{7,40}|[a-f0-9]{64})$/i;

function inside(root, path) {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
}

function pathStat(path, boundary) {
  if (boundary && !inside(boundary, path) || isCredentialPath(path.replace(/^\//, ''))) return;
  try {
    const canonical = realpathSync(path);
    if ((!boundary || inside(boundary, canonical)) && !isCredentialPath(canonical.replace(/^\//, ''))) {
      return statSync(canonical);
    }
  } catch { /* Missing or inaccessible. */ }
}

function pathFacts(root) {
  const checkable = token => {
    if (ratio.test(token) || isCredentialPath(token.replace(/^\//, ''))) return false;
    if (specialFile.test(basename(token)) || pathExtensions.has(extname(token).slice(1).toLowerCase())) return true;
    if (isAbsolute(token)) return /^\/[\w.@+-]/.test(token);
    return token.includes('/') && Boolean(pathStat(resolve(root, token.split('/')[0]), root)?.isDirectory());
  };
  return { checkable, found: token => Boolean(pathStat(resolve(root, token), root)) };
}

export function checkFacts(body, root, { hasObject, hasName } = {}) {
  const { checkable, found } = pathFacts(root);
  const text = (body ?? '').split(/\r?\n/).filter(line => !/^\s*>/.test(line) && !noticeLine.test(line)).join('\n')
    .replace(deliveryMarker, '').replace(/\b(?:https?|file):\/\/[^\s\x60<>)]+/gi, '');
  const facts = new Map();
  const add = (kind, value) => facts.set(JSON.stringify([kind, value]), { kind, value });
  let prose = text.replace(named, (_, kind, english, chinese, offset) => {
    const label = kind?.toLowerCase().replace(/s$/, '') ?? (/^测试/.test(text.slice(offset)) ? 'test' : 'metric');
    const commands = [];
    for (const [token, value] of (english ?? chinese).matchAll(/[\x60"']([^\x60"'\r\n]+)[\x60"']/g)) {
      if (commandPrefix.test(value) || /^(?:[.\w-]+\/)+[.\w-]+$|\.(?:mjs|js|ts|py|go|rb|rs|java|sh)$/.test(value)) commands.push(token);
      else if (value.length <= 160) add(label, value);
    }
    return commands.join(' ');
  });
  prose = prose.replace(bareName, (_, kind, english, chinese, offset) => {
    const value = english ?? chinese;
    if (!['passed', 'failed', 'ok', 'pass', 'none', 'n/a', 'green'].includes(value.toLowerCase())) {
      add(kind ? kind.toLowerCase().replace(/s$/, '') : /^测试/.test(text.slice(offset)) ? 'test' : 'metric', value);
    }
    return '';
  });
  const addPath = value => {
    const token = value.replace(/:\d+(?::\d+)?$/, '').replace(/[.,;:]+$/, '').replace(/\/$/, '');
    if (token.length <= 512 && checkable(token)) {
      add('path', token);
    }
  };
  prose = prose.replace(/\x60([^\x60\r\n]+)\x60/g, (_, value) => {
    const token = value.trim();
    if (identifier.test(token)) {
      add('test', token);
      return '';
    }
    const first = token.split(/\s/, 1)[0];
    const firstStat = first !== token && pathStat(resolve(root, first), root);
    const command = commandPrefix.test(token) || /\s--?\S/.test(token) || first !== token &&
      (/\/bin\//.test(first) || firstStat?.isFile() && (firstStat.mode & 0o111) !== 0);
    if (!command && (first === token || token.includes('/') || pathExtensions.has(extname(token).slice(1).toLowerCase()))) {
      addPath(token);
    }
    return !command && quotedSha.test(token) ? token : ' ';
  });
  prose = prose.replace(pathToken, value => {
    addPath(value);
    return ' ';
  });
  // Gate packet and artifact paths can contain UUIDs. Ignore bare IDs only after reading paths.
  prose = prose.replace(opaqueId, '');
  for (const match of prose.matchAll(sha)) {
    const value = match[0].toLowerCase();
    const start = Math.max(prose.lastIndexOf('\n', match.index) + 1, match.index - 100);
    if (gitReference.test(prose.slice(start, match.index)) || /[a-f]/.test(value) ||
        oid.test(match[0]) && !/(?:\b(?:digest|sha256|delivery|notice|id|rulingsVersion)\b|投递|通知|摘要)\s*[:：=]?\s*$/i.test(prose.slice(start, match.index))) {
      add('sha', value);
    }
  }
  const misses = [];
  let checked = 0;
  for (const fact of [...facts.values()].slice(0, 100)) {
    const { kind, value } = fact;
    const exists = kind === 'path' ? found(value) : kind === 'sha' ?
      hasObject?.(value) === true : hasName?.(value) === true;
    checked++;
    if (!exists) misses.push(fact);
  }
  return { checked, misses };
}
