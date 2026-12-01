import assert from 'node:assert/strict';
import test from 'node:test';
import { quotaState, quotaViewOptions } from '../quota.mjs';

test('按账号识别耗尽，0% 覆盖默认值，有新证据后解除暂停', () => {
  const binding = { cli: 'codex', accountRef: 'active' };
  const alias = quotaViewOptions([binding]).aliases['codex:active'];
  const policy = { lowWaterByCli: { codex: 0 } };
  const measure = (usedPercent, status, previous, stale = false) => quotaState({ accounts: [
    { cli: 'codex', alias: 'other', windows: [{ id: '5h', usedPercent: 100 }] },
    { cli: 'codex', alias, status, windows: [{ id: '5h', usedPercent, stale }] },
  ] }, policy, binding, previous);

  assert.deepEqual(measure(97).windows, []);
  const empty = measure(100);
  assert.deepEqual(empty.windows, ['5h']);
  assert.deepEqual(measure(20, undefined, empty.windows, true).windows, ['5h']);
  assert.deepEqual(measure(20, undefined, empty.windows).windows, []);
  const incident = measure(null, 'quota-wait');
  assert.equal(incident.remaining, 0);
  assert.ok(incident.windows.length);
  assert.deepEqual(measure(null, undefined, incident.windows).windows, incident.windows);
  assert.deepEqual(measure(20, undefined, incident.windows).windows, []);
});
