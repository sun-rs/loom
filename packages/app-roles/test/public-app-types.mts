import { createLoomApp, type LoomAppOptions, type RoleBinding, type RoleSlot } from '@loom/app-roles/orchestrator';
import { runCli, type ReadPorts } from '@loom/app-cli/cli';

export function openApp(options: LoomAppOptions, slot: RoleSlot) {
  const app = createLoomApp(options);
  const shown: RoleBinding[] = app.roles.show();
  const admitted: boolean = app.roles.authorize(undefined, 'dispatch', { project: options.project, runId: slot.runId });
  const showCard = app.cards(undefined);
  const taskStatus = async (id: string) => (await showCard('show', { id, run: slot.runId })).taskStatus;
  const send = async (id: string, target: string, body: string) =>
    (await app.mail(undefined)('send', { id, target, body })).status;
  const reads: ReadPorts = app.readPorts;
  // @ts-expect-error the SLA is selected by the App, not by the requester
  app.decisions.request({ kind: 'authorization', question: 'Approve?', delayMs: 0 });
  const startResearch = (runId: string, taskId: string) => app.roles.start({ id: 'research', role: 'worker', runId }, { taskId });
  return { app, shown, admitted, taskStatus, send, startResearch, status: runCli(['status'], reads) };
}
