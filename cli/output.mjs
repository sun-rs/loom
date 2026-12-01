import { displayWidth, parseInvocation, renderList, renderOutput, wrapText } from '../lib/agent-cli-render/src/index.mjs';
import { loomManifest } from '../lib/agent-cli-render/src/loom-manifest.mjs';

export { loomManifest, parseInvocation };

const terminal = stream => ({ isTTY: stream.isTTY, columns: stream.columns, env: process.env });
const lineWidth = body => Math.max(1, ...body.split('\n').map(displayWidth));

function write(invocation, result, terminals = {}, out = process.stdout) {
  const { stdout, stderr, exitCode } = renderOutput(loomManifest, invocation, result, {
    stdout: terminal(process.stdout), stderr: terminal(process.stderr), ...terminals,
  });
  if (stdout.length) out.write(stdout);
  if (stderr.length) process.stderr.write(stderr);
  return exitCode;
}

export function commandOutput(invocation) {
  const human = { ...invocation, kind: 'command', mode: 'human', exitCode: undefined };
  return {
    help: () => write(invocation),
    human(body) {
      // Keep the domain renderer's line boundaries for plain text in pipes.
      const terminals = typeof body === 'string' && !process.stdout.isTTY ? { stdout: { width: lineWidth(body) } } : {};
      return write(human, { human: body }, terminals);
    },
    notice(message, { singleLine = false } = {}) {
      if (invocation.mode !== 'json') {
        const stdout = terminal(process.stderr);
        if (singleLine) stdout.width = lineWidth(message);
        write(human, { human: message }, { stdout }, process.stderr);
      }
    },
    document(body) {
      return write(human, { human: body }, { stdout: { width: lineWidth(body) } });
    },
    page(body, command, all) {
      if (all) return write(human, { human: body });
      const stdout = terminal(process.stdout);
      const width = stdout.isTTY && stdout.columns > 0 ? stdout.columns : 80;
      const lines = typeof body === 'string' ? wrapText(body.replace(/\n$/, ''), width) :
        renderList(body, stdout).trimEnd().split('\n');
      const shown = lines.length > 20 ? [...lines.slice(0, 19), '更多：loom ' + command + ' --all'] : lines;
      return write(human, { human: shown.join('\n') });
    },
    json(value, exitCode = 0) {
      const jsonDocument = JSON.stringify(value) + '\n';
      return write({ kind: 'command', mode: 'json' }, { jsonDocument, exitCode });
    },
    warn(message) {
      if (invocation.mode !== 'json') write(human, { warnings: [message] });
    },
    error(error, exitCode) {
      return write(invocation.kind === 'error' ? { ...invocation, error, exitCode } : human, { error, exitCode });
    },
  };
}
