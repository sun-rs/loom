import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../../../../app-cli/src/research-command.mjs', import.meta.url));
export const seed = { title: 'Retain receipt checksums', body: 'Keep the checksum with every accepted evidence receipt.' };
export const evidenceText = 'Fixture sample contains three distinct rows.';
export const files = {
  EVIDENCE: ['facts.txt'],
  SYNTHESIS: ['RESEARCH.md', 'A.md', 'B.md', 'C.md'],
  AUDIT: ['verification.txt'],
};

export async function command(directory, ...args) {
  const { stdout } = await exec(process.execPath, [cli, directory, ...args], { timeout: 3500 });
  return JSON.parse(stdout);
}

export async function waitFor(read, label, timeout = 2500) {
  const deadline = performance.now() + timeout;
  do {
    const result = read();
    if (result) return result;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(label);
}

const envelope = (prompt, kind) => JSON.parse(prompt.match(new RegExp(`^\\[Orca ${kind} (\\{.*\\})\\]$`, 'm'))?.[1] ?? 'null');
export const taskEnvelope = prompt => envelope(prompt, 'task');

export function researchRoles({ workspace, target, base, observe }) {
  let gate, seedId;
  const report = join(workspace, 'RESEARCH.md');
  const output = id => join(workspace, 'evidence', id);
  return async function turn(role, prompt) {
    const inbox = prompt.match(/桥接命令是 \S+ (\S+)，/)?.[1] ?? join(workspace, '.pilot', 'rpc-' + role);
    const rpc = (...args) => command(inbox, ...args);
    const mail = envelope(prompt, 'mail')?.messageId;
    assert.ok(mail, prompt);
    async function start(id, pack) {
      const path = join(workspace, role === 'leader' ? 'cards' : 'audit-cards', id + '.json');
      const spec = JSON.stringify({ goal: `Check fixture ${id}`, permissions: 'Read fixture and write declared artifacts',
        commit: 'None', tests: 'Compare fixture rows', red: 'Report mismatch', green: 'Rows match',
        acceptance: 'Review the three-line receipt', prerequisites: '先执行首检', lineBudget: 0,
        artifacts: files[id].map(file => join(output(id), file)), ...(pack && { auditPack: pack }) });
      writeFileSync(path, spec);
      await rpc('card', 'start', id, '--cwd', target, '--base', base, '--path', path, '--write-path', output(id), '--spec', spec, '--json');
    }
    async function accept(id) {
      assert.equal(prompt.split('\n').find(line => line === `DONE ${id}`), `DONE ${id}`);
      assert.match(prompt, /^Leftovers & deviations: none$/m);
      const card = await rpc('card', 'show', id, '--json');
      assert.equal(card.receipt.split('\n')[0], `DONE ${id}`);
      await rpc('card', 'accept', id, '--json');
    }
    if (mail === 'pilot-user-goal') {
      assert.equal(role, 'leader');
      await start('EVIDENCE');
    } else if (prompt.includes('\nDONE EVIDENCE\n')) {
      assert.equal(role, 'leader');
      await accept('EVIDENCE');
      await start('SYNTHESIS');
    } else if (prompt.includes('\nDONE SYNTHESIS\n')) {
      assert.equal(role, 'leader');
      await accept('SYNTHESIS');
      copyFileSync(join(output('SYNTHESIS'), 'RESEARCH.md'), report);
      for (const name of ['A.md', 'B.md', 'C.md']) copyFileSync(join(output('SYNTHESIS'), name), join(workspace, 'candidates', name));
      gate = (await rpc('gate', 'pack')).id;
      assert.equal((await rpc('gate', 'pack')).id, gate);
    } else if (role === 'auditor' && prompt.includes('[loom-skill:gate-judgment]')) {
      assert.equal(role, 'auditor');
      assert.match(prompt, /\[loom-skill:gate-judgment\]/);
      const packed = prompt.split('\n').find(line => line.startsWith('{"gate":'));
      const payload = JSON.parse(packed);
      assert.equal(payload.gate, mail);
      assert.equal(payload.pack.length, 4);
      await start('AUDIT', payload.pack);
    } else if (prompt.includes('\nDONE AUDIT\n')) {
      assert.equal(role, 'auditor');
      await accept('AUDIT');
      writeFileSync(join(workspace, 'AUDIT.md'), 'Pass. The audit Worker independently verified the fixture.\n');
      assert.equal((await rpc('gate', 'pass', gate)).status, 'pass');
    } else if (mail === 'pilot-gate-result:' + gate) {
      assert.equal(role, 'leader');
      assert.match(prompt, /\npass /);
      seedId = (await rpc('mem', 'write', seed.title, seed.body, report)).item.id;
      assert.equal((await rpc('role', 'rotate', 'self')).status, 'scheduled');
    } else if (mail.startsWith('pilot-leader-recall:')) {
      assert.equal(role, 'leader');
      const indexedId = prompt.match(/\[Retain receipt checksums\]\(([^)]+)\)/)?.[1];
      assert.ok(indexedId, prompt);
      const { item } = await rpc('mem', 'show', indexedId);
      assert.deepEqual([item.id, item.body], [seedId, seed.body]);
      const usage = await rpc('status', '--section', 'usage', '--json');
      observe.recall = { id: mail, seedId, usage };
    } else {
      assert.fail(`Unexpected ${role} delivery ${mail}`);
    }
    return `Processed ${mail} for ${role}.`;
  };
}
