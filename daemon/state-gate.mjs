import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { projectText } from '../cli/artifacts.mjs';
import { projectOwnsSession } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { exclusions, isCredentialPath } from '../evidence/git.mjs';
import { deliveryFailed, gateVerdict, payloadDigest } from '../inbox/message.mjs';

export { gateVerdict };
export const rulingsVersion = project => payloadDigest(projectText(project, 'rulings.md') ?? '');
export const commitSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

const protectedPath = path => path.split('/').includes('.git') || isCredentialPath(path);

export const stateGateReasons = {
  terminal: 'missing reliable termination',
  receipt: 'missing or mismatched body receipt',
  format: 'invalid result format',
  revision: 'candidate SHA differs from the current request',
  base: 'candidate base has moved',
  rulings: 'missing or stale rulingsVersion receipt',
  evidence: 'missing or invalid evidence',
  conflict: 'conflict requires independent sign-off',
};

export function evidenceFile(project, reference) {
  if (typeof reference !== 'string') return;
  const [, file, line] = /^(.*?)(?::([1-9]\d*))?$/.exec(reference) ?? [];
  if (!file || /[\x00-\x1f\\]/.test(file)) return;
  const path = resolve(project, file);
  const local = relative(project, path);
  if (!local || local === '..' || local.startsWith('../') || isAbsolute(local) || protectedPath(local)) return;
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    return;
  }
  return { path, local, ...(line && { line: Number(line) }) };
}

export function stateGateGit(project, args, maxBuffer = 512 * 1024) {
  const result = spawnSync('git', ['--no-pager', ...args], {
    cwd: project, encoding: 'utf8', timeout: 5000, maxBuffer, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? result.stdout.trimEnd() : undefined;
}

export function stateGateDiff(project, packet, file) {
  if (!commitSha.test(packet.gateCandidate ?? '') || packet.gateBase != null && !commitSha.test(packet.gateBase)) {
    throw new CommandError('not-ready', 'The gate has no fixed candidate and base');
  }
  if (file !== undefined && (typeof file !== 'string' || !file || isAbsolute(file) ||
      file.split('/').some(part => part === '..' || part === '.' || !part) ||
      /[:*?\[\]\\\x00-\x1f]/.test(file) || protectedPath(file))) {
    throw new CommandError('invalid-arguments', 'Expected a project-relative file path');
  }
  const { gateBase: base, gateCandidate: candidate } = packet;
  const args = base ? ['diff', '--no-ext-diff', '--no-textconv'] :
    ['diff-tree', '--root', '--no-commit-id', '-r', '--no-ext-diff', '--no-textconv'];
  const revs = base ? [base, candidate] : [candidate];
  const options = file === undefined ? ['--stat'] : ['--patch'];
  const paths = file ? [`:(literal)${file}`] : exclusions;
  const diff = stateGateGit(project, [...args, ...options, ...revs, '--', ...paths]);
  if (diff === undefined) throw new CommandError('not-ready', 'Could not read a bounded diff for this gate');
  const lines = diff.split('\n');
  return { base, candidate, ...(file && { file }), diff: lines.slice(0, 200).join('\n'), truncated: lines.length > 200 };
}

export function terminalBlock(message) {
  const done = message?.completion;
  if (!done || done.outcome?.kind !== 'completed' || done.unconfirmed || !Number.isFinite(done.at)) return 'terminal';
  if (deliveryFailed(message) || !message.received || typeof done.body !== 'string' || !done.body ||
      done.bodyDigest !== payloadDigest(done.body)) return 'receipt';
}

export function signerBlock(project, packet, signer, rowFor) {
  if (!projectOwnsSession(project, signer) || !['super', 'auditor'].includes(signer.role)) return 'conflict';
  const { conflicts = [], assignment } = packet.gateReview ?? {};
  if (!Array.isArray(conflicts)) return 'conflict';
  if (packet.from?.addr === signer.addr || conflicts.some(item => item.addr === signer.addr)) return 'conflict';
  if (!assignment) return conflicts.length || signer.role !== 'auditor' ? 'conflict' : undefined;
  const authority = rowFor(assignment.by);
  if (authority?.role !== 'super' || !projectOwnsSession(project, authority) || assignment.to !== signer.addr ||
      ![project, packet.gateProject ?? project].includes(assignment.project) ||
      assignment.gate !== packet.gateId || assignment.round !== (packet.gateRound ?? 1) ||
      assignment.candidate !== packet.gateCandidate || assignment.rulingsVersion !== packet.rulingsVersion ||
      !evidenceFile(project, assignment.evidence)) return 'conflict';
}

export function gateReceiptBlock(project, packet, rowFor) {
  const terminal = terminalBlock(packet);
  if (terminal) return terminal;
  const done = packet.completion;
  if (!gateVerdict(done.body)) return 'format';
  const version = rulingsVersion(project);
  if (packet.rulingsVersion !== version || done.rulingsVersion !== version) return 'rulings';
  if (!commitSha.test(packet.gateCandidate ?? '')) return 'revision';
  if (!evidenceFile(project, done.evidence)) return 'evidence';
  return signerBlock(project, packet, rowFor(packet.target.addr), rowFor);
}

export function gatePacketText(project, path) {
  const file = evidenceFile(project, path);
  if (!file?.local.startsWith('.project/gates/')) throw new CommandError('not-found', 'No gate packet in this project');
  const contents = projectText(project, 'gates', file.local.slice('.project/gates/'.length));
  if (contents == null) throw new CommandError('not-found', 'No gate packet in this project');
  return contents;
}
