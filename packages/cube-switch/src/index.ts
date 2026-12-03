import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { ControlOutcome, PromptOptions, Session } from '@botiverse/oar';
import type { HistoricalMessage } from './handoff-budget.ts';
import { handoff, historyOf, idle, rootInputs } from './history.ts';

export type SwitchTarget = { readonly runtimeId: string; readonly profile?: string };
export type Segment = SwitchTarget & {
  readonly chatId: string;
  readonly segment: number;
  readonly nativeSessionId: string;
  readonly switchId: string | null;
  readonly inputId: string | null;
  readonly input?: string;
  readonly delivery?: 'ready' | 'pending' | 'accepted' | 'rolled_back';
  readonly omittedItems?: number;
  readonly history?: readonly HistoricalMessage[];
};

export type SwitchRequest = SwitchTarget & { switchId: string; input: string };
export type SwitchResult =
  | { kind: 'accepted'; segment: Segment; omittedItems: number }
  | { kind: 'busy' | 'open_failed' | 'rejected' | 'unknown' | 'stale'; request: SwitchRequest; reason: string };

type TuiSession = Session & {
  nativeStatus(): { state: string; snapshot?: { reason?: string } };
  promptVerified(text: string, options: PromptOptions): Promise<ControlOutcome | { kind: 'verifying'; reason: string }>;
  inputStatus(inputId: string): { state: string; receipt?: unknown } | undefined;
};
const isTui = (session: Session): session is TuiSession => 'promptVerified' in session;
// Leave room for the runtime marker and paste frame. A 1173-byte paste short-wrote at 1022 bytes in the macOS fixture.
const TUI_PASTE_TEXT_BYTES = 800;
function ready(session: Session): boolean {
  if (!idle(session)) return false;
  if (!isTui(session)) return true;
  const native = session.nativeStatus();
  return native.state === 'idle' && native.snapshot?.reason !== '本轮已结束·等待后台' &&
    !rootInputs(session).some(input => input.inputId && session.inputStatus(input.inputId)?.state === 'verifying');
}

async function send(session: Session, runtimeId: string, text: string, inputId: string) {
  const options = { inputId, origin: { kind: 'user' } } as const;
  if (isTui(session)) {
    // Managed TUI refuses the generic deliver API. Its public prompt path verifies the holder's deterministic actionId.
    const receipt = await session.promptVerified(text, options);
    if (receipt.kind === 'accepted') return { kind: 'accepted' } as const;
    const uncertain = receipt.kind === 'verifying' || ['error', 'runtime_exited'].includes(receipt.code);
    return { kind: uncertain ? 'unknown' : 'rejected', reason: receipt.reason } as const;
  }
  const result = await session.deliver(text, { ...options, when: 'when_idle' });
  if (result.landed !== 'rejected') return { kind: 'accepted' } as const;
  const body = result.result?.response.body;
  const native = body?.kind === 'rejected' ? body.native as { code?: unknown } | undefined : undefined;
  // OAR Codex can label a transport exception or malformed reply runtime_refused.
  const codex = runtimeId === 'codex' || runtimeId === 'codex-hosted';
  const uncertain = ['error', 'runtime_exited'].includes(result.code) ||
    (codex && result.code === 'runtime_refused' && typeof native?.code !== 'number');
  return { kind: uncertain ? 'unknown' : 'rejected', reason: result.reason } as const;
}

/** One caller-owned controller per journal. Supply only authorized sessions in the chat's workspace. */
export function openChatSwitch(file: string, active: SwitchTarget & { session: Session },
  open: (target: SwitchTarget) => Promise<Session>) {
  let rows: Segment[] = [];
  let version: string | undefined;
  let current = active.session;
  let previous: Session | undefined;
  let switching = false;

  function save(next: Segment[]) {
    if (version !== undefined && readFileSync(file, 'utf8') !== version) throw new Error('Chat journal changed');
    const temp = `${file}.${randomUUID()}.tmp`;
    const data = JSON.stringify(next);
    try {
      writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    rows = next;
    version = data;
  }
  const tip = () => rows.findLast(row => row.delivery !== 'rolled_back')!;
  const update = (row: Segment, patch: Partial<Segment>) => save(rows.map(item => item === row ? { ...row, ...patch } : item));
  const accepted = () => ({ kind: 'accepted' as const, segment: tip(), omittedItems: tip().omittedItems ?? 0 });
  function confirm(row: Segment) {
    update(row, { delivery: 'accepted' });
    previous = undefined;
    return accepted();
  }
  try {
    version = readFileSync(file, 'utf8');
    rows = JSON.parse(version);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    save([{ chatId: randomUUID(), segment: 0, runtimeId: active.runtimeId, profile: active.profile,
      nativeSessionId: current.id, switchId: null, inputId: null }]);
  }
  if (tip()?.runtimeId !== active.runtimeId || tip().nativeSessionId !== current.id ||
    (active.profile !== undefined && tip().profile !== active.profile)) throw new Error('Session does not match the active chat segment');

  async function switchAgent(request: SwitchRequest): Promise<SwitchResult> {
    request = { ...request };
    const reply = (kind: Exclude<SwitchResult['kind'], 'accepted'>, reason: string) => ({ kind, reason, request });
    if (switching) return reply('busy', 'Another switch is in progress');
    if (readFileSync(file, 'utf8') !== version) return reply('stale', 'Chat journal changed; reopen the active segment');
    switching = true;
    try {
      let row = tip();
      const existing = rows.find(item => item.switchId === request.switchId);
      if (existing && (existing !== row || existing.runtimeId !== request.runtimeId ||
        existing.profile !== request.profile || existing.input !== request.input)) {
        return reply('stale', 'Switch ID already belongs to another request or segment');
      }
      if (existing?.delivery === 'accepted') return accepted();
      if (row.delivery === 'pending') {
        const tui = isTui(current) ? current.inputStatus(row.inputId!) : undefined;
        const observed = rootInputs(current).some(input => input.inputId === row.inputId &&
          (input.state === 'accepted' || input.observations.length));
        if (tui?.receipt || observed) {
          const confirmed = confirm(row);
          return existing ? confirmed : reply('busy', 'Previous delivery just resolved; retry this switch');
        }
        if (tui?.state !== 'refused') return reply('unknown', 'Previous delivery awaits confirmation');
        update(row, { delivery: 'ready' });
        row = tip();
      }
      if (!existing) {
        if (row.delivery === 'ready' || !ready(current)) return reply('busy', 'Retry the current input or wait for the old session to become idle');
        let target: Session;
        try { target = await open({ runtimeId: request.runtimeId, profile: request.profile }); }
        catch (error) { return reply('open_failed', String(error)); }
        if (target === current || rows.some(item => item.runtimeId === request.runtimeId && item.nativeSessionId === target.id)) {
          return reply('open_failed', 'A switch needs a fresh native session');
        }
        if (!ready(current)) {
          await target.dispose();
          return reply('busy', 'Source became busy while opening the target');
        }
        try {
          const history = historyOf(current, row.chatId, row.segment, row);
          save([...rows.map(item => item === row ? { ...row, history } : item), {
            ...request, chatId: row.chatId, nativeSessionId: target.id, segment: rows.length, inputId: null, delivery: 'ready',
          }]);
        } catch (error) {
          await target.dispose();
          throw error;
        }
        previous = current;
        current = target;
        row = tip();
      }
      if (!ready(current)) return reply('busy', 'Target session has not reached idle');
      const tui = isTui(current);
      const maxBytes = tui ? TUI_PASTE_TEXT_BYTES : 64 * 1024;
      if (tui && Buffer.byteLength(request.input) > maxBytes) {
        return reply('rejected', 'Original input exceeds the managed TUI switch paste budget');
      }
      const history = rows.slice(0, row.segment).flatMap(item => item.history ?? []);
      const { text, omittedItems } = handoff(history, row.chatId, request.input, maxBytes);
      const inputId = randomUUID();
      update(row, { inputId, omittedItems, delivery: 'pending' });
      const result = await send(current, row.runtimeId, text, inputId).catch((error: unknown) =>
        ({ kind: 'unknown', reason: String(error) }) as const);
      if (result.kind === 'accepted') return confirm(tip());
      if (result.kind === 'rejected') update(tip(), { delivery: 'ready' });
      return reply(result.kind, result.reason);
    } finally {
      switching = false;
    }
  }

  async function rollback(switchId: string) {
    const row = tip();
    if (switching || row.switchId !== switchId || row.delivery !== 'ready' || !previous) return false;
    const abandoned = current;
    update(row, { delivery: 'rolled_back' });
    current = previous;
    previous = undefined;
    await abandoned.dispose();
    return true;
  }

  return { get chatId() { return tip().chatId; }, get session() { return current; }, get segments() { return rows.slice(); },
    switchAgent, rollback };
}
