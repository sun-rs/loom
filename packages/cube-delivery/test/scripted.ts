import { randomUUID } from 'node:crypto';
import type { AdapterSession, InputOptions, RequestRecord, ResponseBody, RuntimeEventBody } from '@botiverse/oar';
import { createSessionKernel, sealSession } from '@botiverse/oar/kernel';

type Write = { kind: 'prompt' | 'queue' | 'tui'; input: string; inputId: string };
type Script = {
  durable?: boolean; before?: (write: Write, request: RequestRecord) => ResponseBody | undefined;
  write?: (write: Write) => ResponseBody | void; complete?: boolean;
};

export function scriptedSession(id: string, script: Script = {}) {
  const kernel = createSessionKernel(id);
  const openId = randomUUID();
  const writes: Write[] = [];
  const calls: Write[] = [];
  const frame = (events: RuntimeEventBody[], spanId?: string) => kernel.frame({ type: 'scripted', native: {}, events }, { spanId });
  const start = (inputId?: string, spanId = inputId) => frame([{ kind: 'turn_active', inputId }], spanId);
  const finish = (inputId?: string, spanId = inputId) => frame([{ kind: 'turn_ended', inputId, outcome: { kind: 'completed' } }], spanId);
  const echo = (inputId: string, input: string, turnId = inputId) =>
    frame([{ kind: 'user_message', inputId, input, evidence: 'turn_item', turnId }], turnId);
  function run(inputId: string, input: string) {
    start(inputId);
    echo(inputId, input);
    frame([{ kind: 'text_delta', text: `答复 ${input}` }], inputId);
    finish(inputId);
  }
  async function submit(kind: 'prompt' | 'queue' | 'tui', input: string, options: InputOptions = {}) {
    const write: Write = { kind, input, inputId: options.inputId! };
    const result = await kernel.control({ kind: kind === 'queue' ? 'queue' : 'prompt', input, ...options }, request => {
      calls.push(write);
      const refusal = script.before?.(write, request);
      if (refusal) return refusal;
      writes.push(write);
      return script.write?.(write) ?? { kind: 'accepted' };
    });
    if (result.response.body.kind === 'accepted' && script.complete && kind !== 'queue') run(write.inputId, input);
    return result;
  }
  const adapter: AdapterSession = {
    id, capabilities: { queue: { durable: script.durable ?? false }, attribution: 'attributed', images: false },
    prompt: (input, options) => submit('prompt', input, options),
    queue: (input, options) => submit('queue', input, options),
    abort: () => { throw new Error('unexpected abort'); },
    rawEvents: kernel.rawEvents,
    records: kernel.records,
    graph: kernel.graph,
    dispose: async () => {},
  };
  const session = sealSession(adapter);
  const promptVerified = sealSession({ ...adapter, prompt: (input, options) => submit('tui', input, options) }).prompt;
  return { session, kernel, openId, writes, calls, start, finish, echo, run, frame, promptVerified };
}
