import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openHist } from '@loom/cube-hist';
import { scriptedSession } from '../../cube-delivery/test/scripted.ts';
import { cubeRuntimes } from '../src/index.ts';

test('卡账从 Cube 组合根消费持久投递事件并在重启后接续结果', { timeout: 5_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cube-cards-'));
  const history = openHist(join(directory, 'hist.sqlite'));
  const worker = scriptedSession('worker', { complete: true });
  const owner = scriptedSession('owner', { complete: true });
  const from = { runtime: 'fixture', nativeId: owner.session.id };
  const to = { runtime: 'fixture', nativeId: worker.session.id };
  const ownerKey = { ...from, openId: owner.openId };
  const workerKey = { ...to, openId: worker.openId };
  const detachOwner = await history.attach(owner.session, ownerKey);
  const detachWorker = await history.attach(worker.session, workerKey);
  const options = { history, delivery: { directory }, reminders: { directory, sender: from } };
  let registry = cubeRuntimes(options);
  t.after(async () => {
    await registry.delivery?.close();
    detachWorker();
    detachOwner();
    history.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(registry.reminders?.cards, undefined);
  await registry.delivery!.close();

  const open = () => cubeRuntimes({ ...options, reminders: { ...options.reminders, cards: {} } });
  registry = open();
  registry.delivery!.bind(workerKey, worker.session);
  const id = 'CARD-E2E';
  const message = { id: 'dispatch', from, to, text: '执行任务卡', card: id };
  const waitFor = async (state: 'active' | 'review') => {
    while (registry.reminders!.cards!.show(id)?.state !== state) {
      await delay(10, undefined, { signal: t.signal });
    }
  };
  registry.reminders!.cards!.add({ id, title: '组合根', taskPath: 'tasks/CARD-E2E.md', owner: from });
  registry.delivery!.send(message);
  await waitFor('active');
  await registry.delivery!.close();

  registry = open();
  const { delivery, reminders } = registry;
  assert.ok(delivery && reminders?.cards);
  assert.equal(reminders.cards.show(id)?.state, 'active');
  assert.equal(delivery.query({ id: message.id })[0].card, id);
  assert.deepEqual(delivery.send(message), delivery.query({ id: message.id })[0]);
  assert.throws(() => delivery.send({ ...message, card: undefined }), { code: 'delivery_conflict' });
  assert.throws(() => delivery.send({ ...message, id: 'invalid', card: '' }), /Invalid delivery envelope/);
  delivery.bind(ownerKey, owner.session);
  delivery.send({ id: 'result', from: to, to: from, text: '交付结果', replyTo: message.id });
  await waitFor('review');
  assert.deepEqual(reminders.cards.show(id)?.assignee, to);
  assert.equal(reminders.cards.close(id, 'accepted')?.closeReason, 'accepted');
  assert.equal(reminders.cards.list(), '');
});

test('显式关闭卡账后，普通投递完成回调与普通 OA 到期通知各一次', { timeout: 5_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cube-cards-disabled-'));
  const history = openHist(join(directory, 'hist.sqlite'));
  const worker = scriptedSession('worker', { complete: true });
  const to = { runtime: 'fixture', nativeId: worker.session.id };
  const key = { ...to, openId: worker.openId };
  const from = { runtime: 'fixture', nativeId: 'owner' };
  const detach = await history.attach(worker.session, key);
  const completed: string[] = [];
  const errors: unknown[] = [];
  const { delivery, reminders } = cubeRuntimes({ history, delivery: { directory, onEvent(event) {
    if (event.type === 'completed') completed.push(event.id);
  } }, reminders: { directory, sender: from, cards: false, repeatMs: [], onError: error => errors.push(error) } });
  t.after(async () => {
    await delivery?.close();
    detach();
    history.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.ok(delivery && reminders);
  assert.equal(reminders.cards, undefined);
  delivery.bind(key, worker.session);
  const todo = reminders.add({ owner: to, subject: '普通到期待办', delayMs: 0 });
  delivery.send({ id: 'ordinary', from, to, text: '普通消息' });
  while (!errors.length && (!completed.includes('ordinary') || !reminders.show(todo.id)?.reminders)) {
    await delay(10, undefined, { signal: t.signal });
  }
  assert.deepEqual(errors, []);
  assert.equal(completed.filter(id => id === 'ordinary').length, 1);
  assert.equal(reminders.show(todo.id)?.reminders, 1);
  const notices = delivery.query().filter(record => record.id !== 'ordinary');
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /普通到期待办/);
  assert.deepEqual(notices[0].to, to);
});
