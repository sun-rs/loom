import { join } from 'node:path';
import { runtimeDirectory } from '../cli/project.mjs';
import { createAgentDelivery } from '../lib/agent-delivery/index.mjs';
import { wireText } from '../inbox/message.mjs';

export function projectDelivery(project, sessions, { onEvent, longQueueMs, confirmMs } = {}) {
  const agent = sessions.agentState;
  let active;
  let permitted = () => false;
  const subscribers = new Set();
  const state = {
    snapshot: () => sessions.deliverySnapshot().map(sessions.deliveryStatus).filter(Boolean),
    subscribe(listener) {
      const aliases = new Map();
      const published = new Map();
      const remove = event => {
        const { address } = event;
        listener({ ...event, address: aliases.get(address) ?? address });
        aliases.delete(address);
        published.delete(address);
      };
      const publish = row => {
        const mapped = sessions.deliveryStatus(row);
        if (mapped) {
          const key = JSON.stringify([mapped.streamId, mapped.sessionId, mapped.seq, mapped.turn, mapped.state, mapped.kind, mapped.closed]);
          if (published.get(row.address) === key) return;
          published.set(row.address, key);
          aliases.set(row.address, mapped.address);
          listener({ type: 'status', row: mapped });
        } else if (aliases.has(row.address)) remove({ type: 'removed', address: row.address });
      };
      const refresh = () => {
        sessions.deliverySnapshot().filter(row => row.source !== 'hc' || agent.hcOnline()).forEach(publish);
        for (const [address, target] of aliases) {
          // A stopped provider can vanish from the snapshot without publishing a final frame.
          if (sessions.deliveryRow(target)?.endedAt != null) remove({ type: 'removed', address });
        }
      };
      subscribers.add(refresh);
      const unsubscribe = agent.subscribe(event => {
        if (event.type === 'snapshot') {
          refresh();
          if (agent.hcOnline()) listener({ type: 'connected', source: 'hc' });
        } else if (event.type === 'status') publish(event.row);
        else if (event.type === 'removed') remove(event);
        else {
          if (event.type === 'disconnected') published.clear();
          listener(event);
        }
      });
      return () => {
        subscribers.delete(refresh);
        unsubscribe();
      };
    },
    readReply: sessions.deliveryReply,
  };
  const runtimes = new Map();
  runtimes.get = sessions.deliverySession;

  return {
    state,
    get active() { return Boolean(active); },
    activate() {
      active ??= createAgentDelivery({
        directory: join(runtimeDirectory(project), 'agent-delivery'), state, sessions: runtimes,
        recoverHcTarget: sessions.recoverHcTarget,
        resolveHcTarget: sessions.deliveryHcTarget, resolveTranscript: (_row, attempt) =>
          sessions.deliveryTranscript(attempt.target, attempt),
        canSend: record => permitted(record), onEvent,
        ...(longQueueMs > 0 && { longQueueMs }),
        ...(confirmMs > 0 && { confirmMs }),
      });
    },
    setDispatchGate(allow) {
      permitted = allow;
      for (const refresh of subscribers) refresh();
      active?.wake();
    },
    prepare: sessions.prepareDelivery,
    linkReceipt: sessions.linkDeliveryReceipt,
    send(message, text) {
      const row = sessions.deliveryRow(message.target.addr);
      if (!row) throw new Error('投递目标没有作业绑定');
      return active.send({
        id: message.id, target: sessions.deliveryAddress(row), sender: message.from?.addr ?? 'loom',
        text: wireText(message.id, text), steer: message.mode === 'steer' && message.urgent === true,
        urgent: message.urgent === true,
        ...(message.deliveryActions?.at(-1)?.syncJournal && { disposition: message.deliveryActions.length }),
        combine: message.mode === 'queue' && !message.startup && !message.gatePacket &&
          !message.batchId && !message.nextCard && !message.memoryAccess && !message.upgradeHold && !message.workerResume,
      });
    },
    retarget(id, target) {
      const row = sessions.deliveryRow(target.addr);
      return Boolean(row && active?.retarget(id, sessions.deliveryAddress(row)));
    },
    sendRaw: input => active.send({ ...input, combine: false }),
    applyDisposition(id, { isolatedPayload, ...event }, sequence) {
      return active?.applyDisposition(id, event, sequence, isolatedPayload && wireText(id, isolatedPayload));
    },
    query: filter => active?.query(filter) ?? [],
    receipt: (id, target, inputId) => active?.receipt(id, target.backend === 'headless' ? `oar:${target.addr}` : target.addr,
      target.sessionId, inputId),
    review: (id, inputId) => active?.review(id, inputId),
    close() {
      permitted = () => false;
      return active?.close();
    },
  };
}
