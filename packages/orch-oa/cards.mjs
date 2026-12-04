import { revokeTaskScheduling } from '@loom/orch-core';
import { listCards } from './card-list.mjs';
import { addressOf, openEpisode, sessionAddress } from './sources.mjs';

const time = value => value ? Date.parse(value.includes('T') ? value : value.replace(' ', 'T') + 'Z') : 0;

export function createCards({ core, reviewMs, forgottenMs, assertOpen, schedule, validText, validAddress }) {
  const { db } = core;
  db.exec(`CREATE TABLE IF NOT EXISTS oa_task_cards (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    task_path TEXT NOT NULL, owner TEXT NOT NULL, note TEXT, edited_at INTEGER NOT NULL,
    close_reason TEXT CHECK(close_reason IN ('accepted', 'dropped'))
  )`);
  core.transaction(() => {
    for (const { id, task_id } of db.prepare("SELECT id, task_id FROM oa_task_cards WHERE close_reason = 'dropped'").all()) {
      if (['pending', 'dispatched'].includes(core.getDispatchContext(task_id)?.status)) {
        db.prepare('UPDATE oa_task_cards SET close_reason = NULL WHERE id = ?').run(id);
      } else revokeTaskScheduling(core, task_id);
    }
  });
  const get = id => db.prepare('SELECT * FROM oa_task_cards WHERE id = ?').get(id);
  function project(row) {
    const task = core.getTask(row.task_id);
    const dispatch = core.getDispatchContext(row.task_id);
    const review = task.status === 'completed' && dispatch?.status === 'completed';
    const state = row.close_reason ? 'closed' : review ? 'review' : dispatch?.status === 'dispatched' ? 'active' : 'open';
    return { id: row.id, title: task.task_title || task.spec, taskPath: row.task_path, owner: sessionAddress(row.owner),
      state, note: row.note, closeReason: row.close_reason, assignee: sessionAddress(dispatch?.assignee_handle) ?? null,
      lastActivityAt: Math.max(row.edited_at, core.events.activity(task.id, dispatch?.id) ?? 0),
      ...(review && { reviewAt: time(task.completed_at), resultId: dispatch.id }) };
  }
  const current = () => db.prepare('SELECT * FROM oa_task_cards WHERE close_reason IS NULL ORDER BY rowid').all().map(project);

  function change(id, update) {
    assertOpen();
    if (!validText(id)) throw new TypeError('需提供卡 ID');
    return core.transaction(() => {
      const row = get(id);
      if (!row) return null;
      if (!row.close_reason) update(project(row), row);
      schedule();
      return project(get(id));
    });
  }

  return { current, reviewMs, forgottenMs, owner: taskId => sessionAddress(
    db.prepare('SELECT owner FROM oa_task_cards WHERE task_id = ?').get(taskId)?.owner), api: {
    add({ id, title, taskPath, owner, runId, taskId = id } = {}) {
      assertOpen();
      if (![id, title, taskPath, taskId].every(validText) || Buffer.byteLength(JSON.stringify(id)) > 95 || !validAddress(owner)) throw new TypeError('无效的任务卡');
      return core.transaction(() => {
        if (get(id)) throw new Error(`ID 已存在 ${id}`);
        const task = core.getTask(taskId);
        if (task && runId && task.run_id !== runId) throw new Error('任务不属于指定 Run');
        if (!task) core.createTask({ id: taskId, runId, taskTitle: title, spec: title });
        db.prepare('INSERT INTO oa_task_cards VALUES (?, ?, ?, ?, NULL, ?, NULL)')
          .run(id, taskId, taskPath, addressOf(owner), Date.now());
        schedule();
        return project(get(id));
      });
    },
    note(id, note) {
      if (!validText(note) || [...note].length > 200) throw new TypeError('备注须为 1 到 200 字');
      return change(id, () => db.prepare('UPDATE oa_task_cards SET note = ?, edited_at = ? WHERE id = ?').run(note, Date.now(), id));
    },
    close(id, closeReason, by) {
      if (!['accepted', 'dropped'].includes(closeReason) || !validAddress(by)) throw new TypeError('无效的结案确认');
      return change(id, (card, row) => {
        if (addressOf(by) !== addressOf(card.owner) || closeReason === 'accepted' && card.state !== 'review') {
          throw new Error('只有负责人可确认当前任务结果或放弃任务');
        }
        if (closeReason === 'dropped') revokeTaskScheduling(core, row.task_id);
        db.prepare('UPDATE oa_task_cards SET close_reason = ? WHERE id = ?').run(closeReason, id);
      });
    },
    show(id) { assertOpen(); const row = get(id); return row ? project(row) : null; },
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
