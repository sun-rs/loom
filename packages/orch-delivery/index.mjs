// @ts-check
import { isTuiSession } from 'agent-tui-runtime';
import { createChannels, inputEvidence } from './channel.mjs';
import { addressOf } from './contract.ts';

/** @param {import('@loom/cube-hist').HistReader} history
 * @param {import('./contract.ts').LiveSession} binding
 * @param {number} timeout
 * @returns {import('@loom/orch-core').StructuredMailTransport} */
export function cubeMailTransport(history, binding, timeout = 5_000) {
  const { key, session } = binding;
  const channels = createChannels(history);
  const tui = isTuiSession(session) ? session : undefined;
  return {
    sessionId: addressOf(key),
    baseline: () => ({ openId: key.openId, cursor: channels.cursor(key), durable: !tui && session.capabilities.queue.durable }),
    available: () => channels.available(binding),
    send: attempt => channels.transmit(binding, attempt, timeout),
    inspect(attempt) {
      const evidence = channels.inspect(key, attempt, key.openId);
      const live = inputEvidence(tui?.inputStatus(attempt.inputId), attempt, {
        at: Date.now(), inputId: attempt.inputId, openId: attempt.baseline.openId,
      });
      const { completion } = evidence;
      return { ...evidence, accepted: evidence.accepted ?? live?.accepted, started: evidence.started ?? live?.started,
        observed: evidence.observed ?? live?.observed, refusal: evidence.refusal ?? live?.refusal,
        completion: completion && { ...completion, finalAnswer: channels.readFinal(key, completion) } };
    },
    async watch(wake, signal) {
      for await (const entry of history.subscribe({ key, fromCursor: channels.cursor(key), signal })) {
        if (entry.type === 'gap' || entry.source === 'oar-record') wake();
      }
    },
  };
}
