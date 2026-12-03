import type { Runtime, Session, SessionOptions } from '@botiverse/oar';
import {
  appRequestKind, initialSessionView, initialTaskState, reduceSessionView, reduceTaskState, userQuestionOf,
} from '@botiverse/oar/observe';
import { isTuiSession } from '@loom/cube';
import { Editor, matchesKey, ProcessTerminal, ScrollView, Text, TuiAltScreen, VStack, type Terminal } from '../vendor/pi-tui/dist/index.js';
import { clean, dim, questionText, Transcript } from './view.ts';

export async function openSession(runtime: Runtime, options: SessionOptions) {
  const installation = await runtime.installation?.();
  if (installation?.kind !== 'available') throw new Error(`${runtime.id} has no available installation`);
  const refusal = runtime.sessionCapabilities?.(installation).refusedSessionOptions?.userQuestions
    ?? runtime.refusedSessionOptions?.userQuestions;
  return runtime.session(installation, { ...options, userQuestions: refusal ? undefined : 'host' });
}

export async function runChat(session: Session, runtimeId: string, terminal: Terminal = new ProcessTerminal()) {
  const tui = new TuiAltScreen(terminal, true);
  const transcript = new Transcript();
  const footer = new Text('', 1);
  let view = initialSessionView(session.id);
  let tasks = initialTaskState(session.id);
  const requests = () => view.pendingRequests.filter(request => appRequestKind(request.type, request.body) !== 'service');
  const hasSecret = () => !!session.answerQuestion && requests().some(request =>
    userQuestionOf(request.type, request.body)?.questions.some(item => item.secret));
  class Composer extends Editor {
    render(width: number) {
      const lines = super.render(width);
      return hasSecret() ? [lines[0], ' •••', lines.at(-1)!] : lines;
    }
  }
  const editor = new Composer(tui, { borderColor: dim, selectList: {
    selectedPrefix: dim, selectedText: dim, description: dim, scrollInfo: dim, noMatch: dim,
  } });
  tui.setLayoutRoot(new VStack([{ component: new ScrollView(transcript, { follow: 'end', primary: true }),
    grow: 1, basis: 0 }, footer, { component: editor, shrink: 0 }]));
  tui.setFocus(editor);

  const holder = isTuiSession(session) ? session : undefined;
  const queue: string[] = [];
  let sending = false;
  let closed = false;
  let message = '';
  const quit = Promise.withResolvers<void>();
  const draw = () => {
    const pending = requests();
    const native = holder?.nativeStatus();
    const background = native?.detail === '本轮已结束·等待后台' || [...tasks.tasks.values()]
      .some(task => task.background && ['pending', 'running', 'paused'].includes(task.status));
    let state = 'idle';
    if (view.exited || native?.state === 'closed') state = 'exited';
    else if (pending.length || native?.state === 'blocked') state = 'blocked';
    else if (native?.state === 'unknown' || native?.state === 'error') state = native.state;
    else if (sending || view.status.kind === 'running' || native?.state === 'working') state = 'working';
    else if (background) state = 'waiting for background';
    const count = queue.length + view.pendingInputs.length;
    transcript.update(view.messages);
    footer.setText(clean([`${runtimeId} · ${session.id} · ${state}${count ? ` · ${count} queued` : ''}`,
      ...pending.map(request => questionText(request, !!session.answerQuestion)),
      message || 'Enter send  ·  Ctrl+J newline  ·  Esc interrupt  ·  Ctrl+C exit'].join('\n')));
    tui.requestRender();
  };
  const report = (text: string) => { message = text; draw(); };
  const control = (action: () => Promise<{ kind: string; reason?: string }>) => {
    void Promise.try(action).then(result => {
      if (result.kind === 'rejected') report(result.reason ?? 'Request rejected');
    }, error => report(String(error)));
  };
  const drain = async () => {
    if (closed || !holder || sending || !queue.length || view.status.kind !== 'idle' || holder.nativeStatus().state !== 'idle') return;
    sending = true;
    const result = await Promise.try(() => holder.prompt(queue.shift()!))
      .catch(error => ({ kind: 'rejected', reason: String(error) }));
    sending = false;
    if (result.kind === 'rejected') report(result.reason ?? 'Prompt rejected');
    else { draw(); void drain(); }
  };
  editor.onSubmit = text => {
    if (!text.trim()) return;
    message = '';
    const command = /^\/(answer|decline)(?:\s+(\S+))?(?:\s+([\s\S]+))?$/.exec(text);
    if (command) {
      const [, action, id, json] = command;
      if (!session.answerQuestion || !requests().some(request =>
        request.requestId === id && userQuestionOf(request.type, request.body))) return report('No answerable request with that ID');
      control(async () => {
        if (action === 'decline') return session.answerQuestion!(id, { kind: 'declined' });
        const invalid = () => new Error('Use a JSON object mapping question IDs to text or arrays of option labels');
        let parsed: unknown;
        try { parsed = JSON.parse(json ?? 'null'); } catch { throw invalid(); }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid();
        const entries = Object.entries(parsed);
        const answers = Object.fromEntries(entries.map(([key, value]) => {
          if (typeof value === 'string') return [key, { text: value }];
          if (Array.isArray(value) && value.every(label => typeof label === 'string')) return [key, { selected: value as string[] }];
          throw invalid();
        }));
        return session.answerQuestion!(id, { kind: 'answered', answers });
      });
    } else if (hasSecret()) report('Use /answer or /decline for the pending secret question');
    else if (holder) { queue.push(text); void drain(); }
    else control(async () => {
      const result = await session.deliver(text);
      return result.landed === 'rejected' ? { kind: 'rejected', reason: result.reason } : result.result;
    });
    draw();
  };
  tui.addInputListener(data => {
    if (matchesKey(data, 'ctrl+c')) { quit.resolve(); return { consume: true }; }
    if (matchesKey(data, 'escape')) { control(() => session.abort()); return { consume: true }; }
  });

  let redrawPending = false;
  const unsubscribe = session.rawEvents(record => {
    view = reduceSessionView(view, record);
    tasks = reduceTaskState(tasks, record);
    if (redrawPending) return;
    redrawPending = true;
    queueMicrotask(() => {
      redrawPending = false;
      if (!closed) { draw(); void drain(); }
    });
  }, { sessionId: session.id, afterSeq: -1 });
  process.once('SIGINT', quit.resolve);
  process.once('SIGTERM', quit.resolve);
  try {
    draw();
    tui.start();
    await quit.promise;
  } finally {
    closed = true;
    process.off('SIGINT', quit.resolve);
    process.off('SIGTERM', quit.resolve);
    unsubscribe();
    tui.stop();
    await session.dispose();
  }
}
