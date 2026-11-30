import { hostToolDenial } from '../../../lib/host-tool-guard.mjs';
import { recordSeniorToolDenial, rotationToolDenial, seniorToolCategory } from '../../../lib/senior-tool-guard.mjs';

export default {
  id: 'loom-prompt-events',
  async setup(ctx) {
    const sessionId = process.env.LOOM_OPENCODE_PROMPT_SESSION;
    const { LOOM_SENIOR_TOOL_LOG: guardLog, LOOM_SENIOR_TOOL_PROJECT: project } = process.env;
    if (process.env.LOOM_HOST_GUARD === '1' || guardLog && project) {
      const cwd = ctx.location.directory;
      await ctx.permission.hook('evaluate', event => {
        if (sessionId && event.sessionID !== sessionId) return;
        const input = event.metadata?.input;
        const inputs = event.action === 'shell' ? event.resources.map(command => ({ command })) : [{ paths: event.resources }];
        const restriction = (input ? [input] : inputs).map(value => hostToolDenial(event.action, value)).find(Boolean) ??
          (input ? [input, ...inputs] : inputs)
          .map(value => rotationToolDenial(guardLog, project, cwd, event.action, value)).find(Boolean);
        if (restriction) {
          Object.assign(event, { effect: 'deny', message: restriction });
          return;
        }
        if (!guardLog || !project) return;
        if (event.action === 'read' && input && !seniorToolCategory('read', input, cwd, project)) return;
        const reason = inputs.find(input => seniorToolCategory(event.action, input, cwd, project));
        if (reason) Object.assign(event, { effect: 'deny', message: recordSeniorToolDenial(guardLog, project, cwd, event.action, reason) });
      });
    }
  },
};
