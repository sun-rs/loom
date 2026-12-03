import { stripVTControlCharacters } from 'node:util';
import type { DraftState } from '../pty-host.ts';
import { classifyAgyNotice, type AgyFailure } from './failure.ts';
import { showsWorkspaceTrust } from './orca/blocked-text-layer.ts';
import { isCompleteAgentPromptDraft } from './orca/paste.ts';
import { showsAntigravityPermissionPrompt } from './orca/permission.ts';
import { isProgramSignInWaitScreen } from './orca/program-sign-in-screen.ts';
import {
  hasAntigravityAnnouncementBanner,
  hasAntigravityComposerBox,
  isAntigravitySigningInScreen,
} from './orca/readiness.ts';

export type AgyScreen =
  | { readonly kind: 'failure'; readonly failure: AgyFailure }
  | { readonly kind: 'composer'; readonly signInWarning: boolean }
  | { readonly kind: 'permission' | 'trust' | 'signing_in' | 'auth' | 'announcement'
      | 'busy' | 'background' | 'unknown' };

const TRUST_CHOICE = /^(?:[>❯›]\s*)?(?:\d+\.\s*)?(?:yes, i trust this folder|trust and continue)$/i;
const TRUST_FOOTER = /↑\/↓|enter\s+(?:select|confirm|continue)|esc to cancel/i;
const BUSY_FOOTER = /^esc to cancel\b/i;
const BACKGROUND_ROW = /^[●○]\s+(?:\[\d{2}:\d{2}:\d{2}\].*\brunning\b|Agent\()/i;

/** Accepts a current rendered viewport from the bound process. Screen matches only veto writes. */
export function classifyAgyScreen(lines: readonly string[]): AgyScreen {
  const rows = lines.map((line) => stripVTControlCharacters(line).trim()).filter(Boolean);
  if (showsAntigravityPermissionPrompt(rows)) return { kind: 'permission' };
  const tail = rows.slice(-12);
  if (showsWorkspaceTrust(tail.join('\n').toLowerCase()) &&
      tail.some((line) => TRUST_CHOICE.test(line)) && tail.slice(-3).some((line) => TRUST_FOOTER.test(line))) {
    return { kind: 'trust' };
  }
  if (isAntigravitySigningInScreen(rows)) return { kind: 'signing_in' };
  const composer = hasAntigravityComposerBox(rows);
  if (!composer && isProgramSignInWaitScreen(tail.join('\n'))) return { kind: 'auth' };
  if (hasAntigravityAnnouncementBanner(rows)) return { kind: 'announcement' };

  for (const row of tail) {
    const failure = classifyAgyNotice(row);
    if (failure) return { kind: 'failure', failure };
  }

  if (tail.slice(-5).some((row) => BUSY_FOOTER.test(row))) return { kind: 'busy' };
  if (tail.some((row) => BACKGROUND_ROW.test(row))) return { kind: 'background' };
  if (composer) {
    return { kind: 'composer', signInWarning: rows.some((line) => /^⚠\s+Sign-in update needed$/.test(line)) };
  }
  return { kind: 'unknown' };
}

/** typedText comes from the focused composer with wrapping and suggestion styling resolved. */
export function inspectAgyDraft(
  lines: readonly string[],
  focused: boolean,
  typedText: string | null,
  pastedText?: string,
): DraftState {
  const state = classifyAgyScreen(lines);
  if (state.kind === 'unknown') return 'unknown';
  if (state.kind !== 'composer') return 'blocked';
  if (!focused || typedText === null) return 'unknown';
  if (pastedText === undefined) return typedText === '' ? 'empty' : 'blocked';
  return isCompleteAgentPromptDraft(typedText, pastedText) ? 'exact' : 'unknown';
}
