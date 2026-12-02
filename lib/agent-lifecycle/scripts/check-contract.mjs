import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePorts } from '../test/fakes.mjs';

const parent = process.argv[2] ?? fileURLToPath(new URL('../../', import.meta.url));
const fakes = fakePorts();
const contracts = {
  session: { factory: 'createSessionManager', methods: { open: [1, 1], resume: [2, 1], close: [2, 1], verifyIdentity: [2, 1] } },
  state: { factory: 'createAgentState', methods: { subscribe: [2, 1], snapshot: [0, 0] } },
  reminders: { factory: 'createAgentReminders', methods: { add: [1, 0], done: [2, 2], list: [1, 1], onDeliveryEvent: [1, 1] } },
};

const digest = value => createHash('sha256').update(value).digest('hex');

function parameters(source, offset) {
  const result = [];
  let depth = 0;
  let required = true;
  let started = false;
  for (const char of source.slice(offset)) {
    if (depth === 0 && (char === ',' || char === ')')) {
      if (started) result.push(required);
      if (char === ')') return result;
      started = false;
      required = true;
      continue;
    }
    if (!/\s/.test(char)) started = true;
    if (depth === 0 && char === '=') required = false;
    if ('{[('.includes(char)) depth++;
    if ('}])'.includes(char)) depth--;
  }
  assert.fail('unterminated signature');
}

for (const [port, { factory, methods }] of Object.entries(contracts)) {
  const name = `agent-${port}`;
  const path = join(parent, name);
  const metadata = await readFile(join(path, 'package.json'), 'utf8');
  const entry = JSON.parse(metadata).exports;
  assert.match(entry, /^\.\/[\w.-]+\.mjs$/);
  const source = await readFile(join(path, entry), 'utf8');
  const factoryBody = new RegExp(`^export function ${factory}\\([\\s\\S]*?^\\}$`, 'm').exec(source)?.[0];
  assert.ok(factoryBody, `${name} exports ${factory}`);
  const portBody = /^  return \{([\s\S]*?)\};\n\}$/.exec(factoryBody.slice(factoryBody.lastIndexOf('\n  return ') + 1))?.[1] ?? '';
  for (const [method, [total, required]] of Object.entries(methods)) {
    assert.match(portBody, new RegExp(`(?:^|,)\\s*${method}(?=\\s*[,:(]|\\s*$)`));
    const declaration = new RegExp(`(?:function ${method}|const ${method} = )\\(`).exec(factoryBody);
    const signature = declaration ? parameters(factoryBody, declaration.index + declaration[0].length) :
      new RegExp(`${method}: \\w+ =>`).test(portBody) ? [true] : null;
    assert.ok(signature, `${name}.${method} declaration`);
    assert.equal(signature.length, total, `${name}.${method} parameter count`);
    const optional = signature.indexOf(false);
    assert.equal(optional < 0 ? total : optional, required, `${name}.${method} required parameters`);
    assert.equal(fakes[port][method].length, required, `fake ${name}.${method} arity`);
  }
  if (port === 'session') {
    assert.match(source, /export const \{ open, resume, close, verifyIdentity \} = standard/);
    assert.match(source, /async function launch\(spec, resuming = false\)/);
  }
  if (port === 'state') assert.match(source, /listener\(\{ type: 'snapshot', rows: snapshot\(\) \}\)/);
  if (port === 'reminders') {
    assert.match(source, /onEvent\(event\)/);
    for (const event of ['due', 'reminded', 'escalated', 'closed']) assert.ok(source.includes(`'${event}'`));
  }
  let manifest = null;
  try { manifest = digest(await readFile(join(path, 'MANIFEST.sha256'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  console.log(JSON.stringify({ name, manifest, packageJson: digest(metadata), [basename(entry)]: digest(source) }));
}
