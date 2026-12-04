import {
  createRuntimeRegistry, defaultRuntimes, defineRuntime, UnsupportedOptionError,
  type Runtime, type Session, type SessionOptions,
} from '@botiverse/oar';
import { claudeProfile } from './claude-profile.ts';
import type { TuiProfile } from './profile.ts';
import type { PtyHost } from './pty-host.ts';
import { createTuiSession, type TuiSession, type TuiAttemptLedger } from './session.ts';

export { claudeProfile } from './claude-profile.ts';
export { MockPtyHost } from './mock-pty-host.ts';
export { createTuiSession } from './session.ts';
export type * from './pty-host.ts';
export type * from './profile.ts';
export type { TuiSession, TuiControlOutcome, TuiCoverage, TuiCursor, TuiApprovalFact,
  TuiInputReceipt, TuiInputResolution, TuiInputStatus, TuiTurnResult } from './session.ts';
export type { TranscriptWatermark } from './transcript.ts';

export type TuiResolver = (options: Readonly<Pick<SessionOptions, 'cwd' | 'resume'>>) => Promise<{
  readonly host: PtyHost;
  readonly profile?: TuiProfile;
}>;

const configuredSlots = new Map<string, { held: boolean; cwd: string; ledger: TuiAttemptLedger }>();
const terminalOwners = new Set<string>();

type TuiRuntime = {
  readonly id: 'tui';
  readonly refusedSessionOptions: { readonly userQuestions: 'Questions are handled at the native terminal' };
  readonly installation: () => Promise<{ readonly kind: 'available'; readonly via: 'bundled' }>;
} & Runtime & {
  readonly sessionCapabilities: NonNullable<Runtime['sessionCapabilities']>;
};

export function createTuiRuntime(resolve?: TuiResolver): TuiRuntime {
  return defineRuntime({
    id: 'tui',
    refusedSessionOptions: { userQuestions: 'Questions are handled at the native terminal' },
    installation: async () => ({ kind: 'available', via: 'bundled' } as const),
    sessionCapabilities: () => ({ steer: false, images: false }),
    async session(_installation, options) {
      for (const name of Object.keys(options) as (keyof SessionOptions)[]) {
        if (options[name] !== undefined && name !== 'cwd' && name !== 'resume' && name !== 'retainedBytes') {
          throw new UnsupportedOptionError(name, 'tui cannot apply this option');
        }
      }
      if (!resolve) throw new Error('tui requires a host resolver for the authorized native session');
      const { host, profile = claudeProfile } = await resolve({ cwd: options.cwd, resume: options.resume });
      const { binding } = host;
      if (!binding.nativeId || !binding.programEpoch || !binding.coreId || profile.id !== binding.profile ||
          binding.cwd !== options.cwd || (options.resume !== undefined && options.resume !== binding.nativeId)) {
        await host.dispose?.();
        throw new Error('tui resolver returned a different native session or working directory');
      }
      const key = JSON.stringify([binding.coreId, binding.profile, binding.nativeId]);
      const terminal = JSON.stringify([binding.coreId, binding.address]);
      const slot = configuredSlots.get(key) ?? { held: false, cwd: binding.cwd, ledger: { attempts: new Map(), noReplay: new Map() } };
      if (slot.held || terminalOwners.has(terminal)) throw new Error('tui session already has an owner');
      if (slot.cwd !== binding.cwd) {
        await host.dispose?.();
        throw new Error('tui attempt ledger belongs to a different working directory');
      }
      slot.held = true;
      configuredSlots.set(key, slot);
      terminalOwners.add(terminal);
      try {
        return createTuiSession(host, profile, {
          retainedBytes: options.retainedBytes,
          ledger: slot.ledger,
          onDetach: () => {
            slot.held = false;
            terminalOwners.delete(terminal);
            if (!slot.ledger.attempts.size && !slot.ledger.noReplay.size) configuredSlots.delete(key);
          },
        });
      } catch (error) {
        slot.held = false;
        terminalOwners.delete(terminal);
        if (!slot.ledger.attempts.size && !slot.ledger.noReplay.size) configuredSlots.delete(key);
        await host.dispose?.();
        throw error;
      }
    },
  });
}

export const tuiRuntime = createTuiRuntime();

export function cubeRuntimes(resolve?: TuiResolver) {
  return createRuntimeRegistry([...defaultRuntimes.list(), resolve ? createTuiRuntime(resolve) : tuiRuntime]);
}

/** Recover the TUI evidence surface from the public OAR Session type. */
export function isTuiSession(session: Session | TuiSession): session is TuiSession {
  return 'nativeStatus' in session && 'resolveInput' in session && 'openId' in session;
}
