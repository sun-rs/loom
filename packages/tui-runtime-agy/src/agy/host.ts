import { setTimeout as delay } from 'node:timers/promises';
import { sameFence, type PtyHost, type PtySnapshot } from '../pty-host.ts';
import { agySubmitSettleMs } from './orca/paste.ts';
import { agySnapshotFailure, type AgySnapshot } from './profile.ts';
import { inspectAgyDraft } from './screen.ts';

export interface AgyComposerView {
  readonly snapshot: AgySnapshot;
  readonly lines: readonly string[];
  readonly focused: boolean;
  /** Unwrapped typed text, or null if the host cannot distinguish it from suggestions. */
  readonly typedText: string | null;
}

/** Adds the agy compositor, ingest and popup guards to the shared two-step writer's host port. */
export function withAgyPtyHost(
  host: PtyHost,
  readComposer: (expected: PtySnapshot) => Promise<AgyComposerView | null>,
  platform: NodeJS.Platform,
  settle: (milliseconds: number) => Promise<void> = delay,
): PtyHost {
  if (host.binding.profile !== 'agy') throw new Error('agy requires an authorized agy binding');

  return {
    binding: host.binding,
    conditionalInterrupt: host.conditionalInterrupt,
    status: () => host.status(),
    subscribe: (observer) => host.subscribe(observer),
    async inspectDraft(expected, pastedText) {
      // agy can expand a collapsed multiline paste after transport ingest in a separate repaint.
      // The delay is just the ingest floor. The draft still needs an exact, focused screen read.
      if (pastedText !== undefined) await settle(agySubmitSettleMs(platform, pastedText));
      const view = await readComposer(expected);
      if (!view || !sameFence(expected, view.snapshot) || view.snapshot.state !== 'idle') return 'unknown';
      const { agy } = view.snapshot;
      if (agy?.fullyIdle === false || agy?.continuationActive === true || agy?.backgroundBusy === true ||
          agySnapshotFailure(view.snapshot)) return 'blocked';
      return inspectAgyDraft(view.lines, view.focused, view.typedText, pastedText);
    },
    paste: (expected, text) => host.paste(expected, text),
    submit: (expected) => host.submit(expected),
    releaseWrite: () => host.releaseWrite?.(),
    interrupt: (expected) => host.interrupt(expected),
    nativeSessionFile: () => host.nativeSessionFile(),
    dispose: () => host.dispose?.(),
  };
}
