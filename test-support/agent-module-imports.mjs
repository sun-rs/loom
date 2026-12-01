import { registerHooks } from 'node:module';

const deliveryTests = new URL('../lib/agent-delivery/test/', import.meta.url).href;
const agentState = new URL('../lib/agent-state/index.mjs', import.meta.url).href;

// Resolve the standalone package import when running from the project root.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'agent-state' && context.parentURL?.startsWith(deliveryTests)) {
      return nextResolve(agentState, context);
    }
    return nextResolve(specifier, context);
  },
});
