import { createLoomApp, type LoomAppOptions, type RoleBinding, type RoleSlot } from '@loom/app-roles/orchestrator';

export function openApp(options: LoomAppOptions, slot: RoleSlot) {
  const app = createLoomApp(options);
  const shown: RoleBinding[] = app.roles.show();
  const admitted: boolean = app.roles.authorize(undefined, 'dispatch', { project: options.project, runId: slot.runId });
  return { app, shown, admitted };
}
