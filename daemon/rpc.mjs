import { connectUnix } from '../lib/unix-socket.mjs';
import { projectReceipt, socketPath } from '../cli/project.mjs';
import { CommandError } from '../cli/sessions.mjs';
import { clientCapability, managedIdentity, managesProject, requireClientProjectScope } from './socket-auth.mjs';
import { manualCodexAction } from '../lib/accounts/codex-manual.mjs';

export const maxLine = 1024 * 1024;
export const daemonAbsent = error => ['ENOENT', 'ECONNREFUSED'].includes(error.code);

export async function request(project, command, args = {}, { capability,
  timeout = command === 'rotate' ? 480_000 : (manualCodexAction(command) || ['spawn', 'switch', 'assign', 'send', 'resume', 'project-resume', 'worker-resume', 'accounts-switch-agy'].includes(command)) ? 180_000 :
  ['upgrade-plan', 'upgrade-apply', 'accounts-refresh'].includes(command) ? 60_000 : 30_000 } = {}) {
  const scoped = managesProject(command, args);
  if (scoped) requireClientProjectScope(project);
  if (capability === undefined) capability = clientCapability(project);
  return new Promise((resolve, reject) => {
    const socket = connectUnix(socketPath(project));
    let body = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeout);
    socket.once('connect', () => socket.write(JSON.stringify({
      command, args, capability, protocol: 1,
      ...(scoped && { projectId: projectReceipt(project).projectId, ...(managedIdentity(process.env) && { managed: true }) }),
    }) + '\n'));
    socket.on('data', chunk => { body += chunk; });
    socket.once('error', reject);
    socket.once('timeout', () => socket.destroy(new CommandError('uncertain', 'Timed out waiting for loomd')));
    socket.once('end', () => {
      try {
        const response = JSON.parse(body);
        if (response.ok) resolve(response);
        else reject(Object.assign(new CommandError(response.error.code, response.error.message),
          response.error.freshCommand && { freshCommand: response.error.freshCommand }));
      } catch (error) { reject(error); }
    });
  });
}
