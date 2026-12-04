import { listCards } from './card-list.mjs';
import { addressOf, openEpisode } from './sources.mjs';

const fields = ({ id, title, taskPath, owner, assignee, state, note, lastActivityAt, closeReason }) =>
  ({ id, title, taskPath, owner, assignee, state, note, lastActivityAt, closeReason });

export function createCards({ store, delivery, reviewMs, forgottenMs, assertOpen, schedule, validText, validAddress }) {
  const get = id => {
    if (!validText(id)) throw new TypeError('需提供卡 ID');
    const card = store.get(id);
    return card?.status === 'card' ? card : null;
  };
  const current = () => store.todos('card').filter(card => card.state !== 'closed');

  function save(card) {
    store.save(card);
    schedule();
    return fields(card);
  }

  function change(id, patch) {
    assertOpen();
    const card = get(id);
    if (!card || card.state === 'closed') return card && fields(card);
    return save({ ...card, ...patch, lastActivityAt: Math.max(card.lastActivityAt, Date.now()) });
  }

  function ingest({ record, type, at }) {
    let dispatch = record;
    while (dispatch?.replyTo && !dispatch.card) [dispatch] = delivery.query({ id: dispatch.replyTo });
    const card = dispatch?.card && get(dispatch.card);
    if (!card || card.state === 'closed') return;
    card.lastActivityAt = Math.max(card.lastActivityAt, at);
    if (record === dispatch && ['input_accepted', 'turn_started', 'completed'].includes(type) &&
        record.order > (card.dispatchOrder ?? 0)) {
      Object.assign(card, { state: 'active', assignee: record.to, dispatchOrder: record.order });
    } else if (record !== dispatch && type === 'completed' && !record.expectsReply && card.state === 'active' &&
        dispatch.order === card.dispatchOrder && addressOf(record.from) === addressOf(card.assignee) &&
        addressOf(record.to) === addressOf(card.owner)) {
      Object.assign(card, { state: 'review', reviewAt: at, resultId: record.id });
    }
    store.save(card);
  }

  return { ingest, current, reviewMs, forgottenMs, api: {
    add({ id, title, taskPath, owner } = {}) {
      assertOpen();
      if (![id, title, taskPath].every(validText) || !validAddress(owner)) throw new TypeError('无效的任务卡');
      if (store.get(id)) throw new Error(`ID 已存在 ${id}`);
      const { runtime, nativeId } = owner;
      return save({ id, title, taskPath, owner: { runtime, nativeId }, status: 'card', type: 'card',
        key: JSON.stringify(['card', id]), assignee: null, state: 'open', note: null, lastActivityAt: Date.now(), closeReason: null });
    },
    note(id, note) {
      if (!validText(note) || [...note].length > 200) throw new TypeError('备注须为 1 到 200 字');
      return change(id, { note });
    },
    close(id, closeReason) {
      if (!['accepted', 'dropped'].includes(closeReason)) throw new TypeError('无效的结案理由');
      return change(id, { state: 'closed', closeReason });
    },
    show(id) { assertOpen(); const card = get(id); return card && fields(card); },
    list(options) { assertOpen(); return listCards(current(), options); },
  } };
}

export function reconcileCardSla(store, cards, now, open, finish) {
  const pending = new Set();
  let next = Infinity;
  for (const card of cards?.current() ?? []) {
    const add = (type, stage, at, delay, episode) => {
      const dueAt = at + delay;
      const object = [card.id, episode];
      pending.add(JSON.stringify([type, object]));
      if (dueAt > now) { next = Math.min(next, dueAt); return; }
      openEpisode(store, { type, object, stage, stageStartedAt: at, dueAt, defaultOwner: card.owner,
        subject: `${stage} · ${card.id} · ${card.title}`, cardId: card.id }, open);
    };
    if (card.state === 'review') add('card-review', '请验收任务卡', card.reviewAt, cards.reviewMs, card.resultId);
    add('card-forgotten', '卡被遗忘', card.lastActivityAt, cards.forgottenMs, card.lastActivityAt);
  }
  for (const todo of store.todos('open')) {
    if (todo.cardId && !pending.has(todo.key)) finish(todo, '任务卡阶段已更新');
  }
  return next;
}
