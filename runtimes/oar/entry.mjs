// The standalone entry shares spawnHeadless's noninteractive Worker policy.
export { spawnHeadless } from './index.mjs';

if (import.meta.main) await import('./events.test.mjs');
