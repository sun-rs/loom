import { registerHooks } from 'node:module';

const deliveryTests = new URL('../lib/agent-delivery/test/', import.meta.url).href;
const agentState = new URL('../lib/agent-state/index.mjs', import.meta.url).href;

// Match the standalone package import while keeping its tests byte-for-byte.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'agent-state' && context.parentURL?.startsWith(deliveryTests)) {
      return nextResolve(agentState, context);
    }
    return nextResolve(specifier, context);
  },
});
