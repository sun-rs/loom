import { registerHooks } from 'node:module';
import { serveTestFixtureControl } from '../daemon/test-fixtures.mjs';

serveTestFixtureControl(process.env.LOOM_TEST_FIXTURE_CONTROL);

const deliveryTests = new URL('../lib/agent-delivery/test/', import.meta.url).href;
const agentState = new URL('../lib/agent-state/index.mjs', import.meta.url).href;
const fixtureProcess = new URL('../fixtures/test-process.mjs', import.meta.url).href;

// Use the root runner's fixtures while keeping the standalone tests portable.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(deliveryTests)) {
      if (specifier === 'agent-state') return nextResolve(agentState, context);
      if (specifier === 'node:child_process') return nextResolve(fixtureProcess, context);
    }
    return nextResolve(specifier, context);
  },
});
