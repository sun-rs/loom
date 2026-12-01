import { createLifecycle } from './lifecycle.mjs';
import { failure, pathValue } from './roster.mjs';

export async function createDefaultLifecycle({ session, state, reminders, sessionOptions, stateOptions,
  reminderOptions, ...options } = {}) {
  if (!session && !pathValue(sessionOptions?.stateDir) || !state && !pathValue(stateOptions?.directory) ||
      !reminders && (!pathValue(reminderOptions?.directory) || !reminderOptions?.delivery)) {
    throw failure('missing-assembly-path-or-delivery');
  }
  if (!session) {
    const { createSessionManager } = await import('../../agent-session/index.mjs');
    session = createSessionManager(sessionOptions);
  }
  state ??= (await import('../../agent-state/index.mjs')).createAgentState(stateOptions);
  const ownsReminders = !reminders;
  reminders ??= (await import('../../agent-reminders/index.mjs')).createAgentReminders({
    ...reminderOptions, state: { subscribe: () => () => {} }, repeatMs: [], escalation: {}, monitor: undefined,
  });
  try {
    const lifecycle = createLifecycle({ ...options, session, state, reminders });
    return { lifecycle, session, state, reminders,
      dispose() { try { lifecycle.dispose(); } finally { if (ownsReminders) reminders.close(); } } };
  } catch (error) {
    if (ownsReminders) reminders.close();
    throw error;
  }
}
