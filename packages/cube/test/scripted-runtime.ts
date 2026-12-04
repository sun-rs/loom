import { defaultRuntimes, type Runtime } from '@botiverse/oar';

export function replaceDefaultRuntime(runtime: Runtime) {
  const previousList = defaultRuntimes.list;
  defaultRuntimes.list = () => [runtime];
  return () => { defaultRuntimes.list = previousList; };
}
