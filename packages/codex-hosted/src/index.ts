import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  defineRuntime, UnsupportedOptionError,
  type ExecutableInstallation, type Runtime, type SessionOptions,
} from '@botiverse/oar';
import { codexRuntime } from '@botiverse/oar/runtimes/codex';
import { AppServerHost, validateThreadId } from './host.ts';
import { BRIDGE_SOCKET_ENV, CODEX_MODEL } from './protocol.ts';

export { AppServerHost, codexTuiArgs, type AppServerHostOptions, type HostedEndpoint, type HostedThread,
  type CreateThreadOptions } from './host.ts';
export { CODEX_MODEL, type HostHealth } from './protocol.ts';

const BRIDGE = fileURLToPath(new URL('./bridge.ts', import.meta.url));
const SESSION_OPTIONS = new Set(['cwd', 'resume', 'model', 'retainedBytes']);

type HostedRuntime = {
  readonly id: 'codex-hosted';
  readonly refusedSessionOptions: { readonly userQuestions: 'Hosted Codex owns its question settings' };
  readonly installation: () => Promise<ExecutableInstallation>;
} & Runtime & {
  readonly sessionCapabilities: NonNullable<Runtime['sessionCapabilities']>;
};

export function createCodexHostedRuntime(host?: AppServerHost): HostedRuntime {
  return defineRuntime({
    id: 'codex-hosted',
    refusedSessionOptions: { userQuestions: 'Hosted Codex owns its question settings' },
    async installation(): Promise<ExecutableInstallation> {
      if (!host) throw new Error('codex-hosted requires an AppServerHost');
      return { kind: 'available', via: 'executable', command: BRIDGE, version: (await host.ensure()).version };
    },
    sessionCapabilities: () => ({ steer: true, images: true }),
    async session(installation, options: SessionOptions) {
      if (!host) throw new Error('codex-hosted requires an AppServerHost');
      for (const [name, value] of Object.entries(options)) {
        if (value !== undefined && !SESSION_OPTIONS.has(name)) {
          throw new UnsupportedOptionError(name as keyof SessionOptions, 'The shared app-server owns its settings');
        }
      }
      if (options.model !== undefined && options.model !== CODEX_MODEL) {
        throw new UnsupportedOptionError('model', 'The hosted model is ' + CODEX_MODEL);
      }
      if (!options.resume) {
        throw new UnsupportedOptionError('resume', 'Create and pre-name the thread with AppServerHost first');
      }
      validateThreadId(options.resume);
      if (realpathSync(options.cwd) !== host.cwd) {
        throw new UnsupportedOptionError('cwd', 'The session must use the app-server working directory');
      }
      if (installation.via !== 'executable' || installation.command !== BRIDGE) {
        throw new Error('Expected the codex-hosted bridge installation');
      }
      const endpoint = await host.ensure();
      return codexRuntime.session({ ...installation, version: endpoint.version }, {
        ...options, cwd: host.cwd, model: CODEX_MODEL, nativePermissions: 'inherit',
        env: { CODEX_HOME: host.codexHome, [BRIDGE_SOCKET_ENV]: endpoint.socket },
      });
    },
  });
}

export const codexHosted = createCodexHostedRuntime();
