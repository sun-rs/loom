import { readFileSync } from 'node:fs';
import { createRuntimeRegistry, defaultRuntimes, type Runtime } from '@botiverse/oar';
import type { HistWriter } from '@loom/cube-hist';
import { openManagedTui, type ManagedTuiOptions } from '@loom/pty-holder';
import { createCodexHostedRuntime, type AppServerHost } from 'agent-codex-host';
import { claudeProfile, createTuiRuntime, type TuiResolver } from 'agent-tui-runtime';
import { agyProfile } from 'agent-tui-runtime-agy';

export { AppServerHost } from 'agent-codex-host';
export { isTuiSession } from 'agent-tui-runtime';

export type CubeOptions = {
  codex?: AppServerHost;
  tui?: (session: Parameters<TuiResolver>[0]) => Omit<ManagedTuiOptions, 'cwd' | 'resume'>;
  history?: HistWriter;
};

const recordRuntime = (runtime: Runtime, history: HistWriter): Runtime => ({
  ...runtime,
  withPlacement: placement => recordRuntime(runtime.withPlacement(placement), history),
  async session(...args) {
    const session = await runtime.session(...args);
    try {
      const detach = await history.attach(session, { runtime: runtime.id, nativeId: session.id });
      return { ...session, async dispose() { await session.dispose(); detach(); } };
    } catch (error) {
      await session.dispose().catch(() => {});
      throw error;
    }
  },
});

export function cubeRuntimes({ codex, tui, history }: CubeOptions = {}) {
  const runtimes = [
    ...defaultRuntimes.list(),
    createCodexHostedRuntime(codex),
    createTuiRuntime(tui && (async (session) => {
      const host = await openManagedTui({ ...tui(session), ...session });
      return { host, profile: host.binding.profile === 'agy' ? agyProfile : claudeProfile };
    })),
  ];
  return createRuntimeRegistry(history ? runtimes.map(runtime => recordRuntime(runtime, history)) : runtimes);
}

export function upstreamVersions(): { oar: string; orca: string; syncedAt: string; packages: Record<string, string> } {
  return JSON.parse(readFileSync(new URL('../../../UPSTREAM.json', import.meta.url), 'utf8'));
}
