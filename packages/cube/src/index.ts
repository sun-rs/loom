import { readFileSync } from 'node:fs';
import { createRuntimeRegistry, defaultRuntimes } from '@botiverse/oar';
import { openManagedTui, type ManagedTuiOptions } from '@loom/pty-holder';
import { createCodexHostedRuntime, type AppServerHost } from 'agent-codex-host';
import { claudeProfile, createTuiRuntime, type TuiResolver } from 'agent-tui-runtime';
import { agyProfile } from 'agent-tui-runtime-agy';

export { AppServerHost } from 'agent-codex-host';
export { isTuiSession } from 'agent-tui-runtime';

export type CubeOptions = {
  codex?: AppServerHost;
  tui?: (session: Parameters<TuiResolver>[0]) => Omit<ManagedTuiOptions, 'cwd' | 'resume'>;
};

export function cubeRuntimes({ codex, tui }: CubeOptions = {}) {
  return createRuntimeRegistry([
    ...defaultRuntimes.list(),
    createCodexHostedRuntime(codex),
    createTuiRuntime(tui && (async (session) => {
      const host = await openManagedTui({ ...tui(session), ...session });
      return { host, profile: host.binding.profile === 'agy' ? agyProfile : claudeProfile };
    })),
  ]);
}

export function upstreamVersions(): { oar: string; orca: string; syncedAt: string; packages: Record<string, string> } {
  return JSON.parse(readFileSync(new URL('../../../UPSTREAM.json', import.meta.url), 'utf8'));
}
