import {
  sameFence, type DraftState, type PtyBinding, type PtyEffect, type PtyHost,
  type PtyObservation, type PtySnapshot, type PtyState,
} from './pty-host.ts';

export class MockPtyHost implements PtyHost {
  readonly binding: PtyBinding;
  readonly conditionalInterrupt = true;
  snapshot: PtySnapshot;
  draft = '';
  popup = false;
  online = true;
  transcript: string | null;
  readonly writes: { kind: 'paste' | 'submit' | 'interrupt'; text?: string }[] = [];
  afterPaste?: () => PtyEffect | void | Promise<PtyEffect | void>;
  afterSubmit?: () => PtyEffect | void | Promise<PtyEffect | void>;
  beforeStatus?: () => void | Promise<void>;
  afterInterrupt?: () => PtyEffect | void | Promise<PtyEffect | void>;
  private readonly observers = new Set<(event: PtyObservation) => void>();

  constructor(binding: PtyBinding, transcript: string | null, initial: Partial<PtySnapshot> = {}) {
    this.binding = binding;
    this.transcript = transcript;
    this.snapshot = { binding, connection: 1, seq: 0, turn: 0, state: 'idle', observedAt: Date.now(), ...initial };
  }

  subscribe(observer: (event: PtyObservation) => void): () => void {
    this.observers.add(observer);
    if (this.online) observer({ kind: 'snapshot', snapshot: this.snapshot });
    else observer({ kind: 'gap', reason: 'disconnected' });
    return () => this.observers.delete(observer);
  }

  observe(event: PtyObservation): void {
    for (const observer of this.observers) observer(event);
  }

  advance(state: PtyState, change: Partial<PtySnapshot> = {}): void {
    this.snapshot = { ...this.snapshot, state, seq: this.snapshot.seq + 1, observedAt: Date.now(), ...change };
    if (this.online) this.observe({ kind: 'event', snapshot: this.snapshot });
  }

  disconnect(): void {
    this.online = false;
    this.observe({ kind: 'gap', reason: 'disconnected' });
  }

  reconnect(change: Partial<PtySnapshot> = {}): void {
    this.online = true;
    this.snapshot = { ...this.snapshot, connection: this.snapshot.connection + 1, seq: 0, ...change };
    this.observe({ kind: 'snapshot', snapshot: this.snapshot });
  }

  async status(): Promise<PtySnapshot> {
    await this.beforeStatus?.();
    if (!this.online) throw new Error('mock_disconnected');
    return this.snapshot;
  }

  async inspectDraft(expected: PtySnapshot, pastedText?: string): Promise<DraftState> {
    if (!this.online || !sameFence(this.snapshot, expected)) return 'unknown';
    if (this.popup) return 'blocked';
    if (pastedText !== undefined && this.draft === pastedText) return 'exact';
    return this.draft === '' ? 'empty' : 'unknown';
  }

  async paste(expected: PtySnapshot, text: string): Promise<PtyEffect> {
    if (!this.online || !sameFence(this.snapshot, expected) || this.popup || this.draft) {
      return { kind: 'refused', reason: 'paste_fence_changed' };
    }
    this.writes.push({ kind: 'paste', text });
    this.draft = text;
    return await this.afterPaste?.() ?? { kind: 'accepted' };
  }

  async submit(expected: PtySnapshot): Promise<PtyEffect> {
    if (!this.online || !sameFence(this.snapshot, expected) || this.popup || !this.draft) {
      return { kind: 'refused', reason: 'submit_fence_changed' };
    }
    this.writes.push({ kind: 'submit', text: this.draft });
    this.draft = '';
    return await this.afterSubmit?.() ?? { kind: 'accepted' };
  }

  async interrupt(expected: PtySnapshot): Promise<PtyEffect> {
    if (!this.online || !sameFence(this.snapshot, expected) || this.snapshot.state !== 'working') {
      return { kind: 'refused', reason: 'interrupt_fence_changed' };
    }
    this.writes.push({ kind: 'interrupt' });
    return await this.afterInterrupt?.() ?? { kind: 'accepted' };
  }

  async nativeSessionFile(): Promise<string | null> {
    return this.transcript;
  }
}
