import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyName } from '../src/shared/backup-rules.ts';
import { backupsHolding } from '../src/core/project-erase/index.ts';

/**
 * Until when Battuta's backups still hold an erased project: the copies made before the
 * erase, with the rotation (7 daily, 4 weekly) simulated forward; never if the daily copy is off;
 * none if there are none; a store looked after by its administrator says so.
 */
const at = (y: number, m: number, d: number, h = 3) => new Date(y, m - 1, d, h, 0);

test('the last copy made before the erase leaves with the rotation: the first of its week lasts four weeks', () => {
  const now = at(2026, 12, 15, 12).getTime();
  const copies = [at(2026, 12, 14), at(2026, 12, 15), at(2026, 12, 7)].map((d) => ({ name: copyName(d), at: d.getTime() }));
  const v = backupsHolding(copies, { daily: true, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 }, now, 'core');
  assert.equal(v.kind, 'until');
  if (v.kind !== 'until') return;
  assert.equal(v.copies, 3);
  // 14 Dec is the first copy of its ISO week (Monday): kept until four newer weeks have their first copy.
  const until = new Date(v.until);
  assert.ok(until > at(2027, 1, 5) && until < at(2027, 1, 20), until.toISOString());
});

test('the daily copy off: they stay until removed; no copies: none; a store of an administrator: theirs', () => {
  const now = at(2026, 12, 15, 12).getTime();
  const copies = [{ name: copyName(at(2026, 12, 1)), at: at(2026, 12, 1).getTime() }];
  assert.deepEqual(backupsHolding(copies, { daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 }, now, 'core'), { kind: 'kept', since: at(2026, 12, 1).getTime(), copies: 1 });
  assert.deepEqual(backupsHolding([], { daily: true, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 }, now, 'core'), { kind: 'none' });
  assert.deepEqual(backupsHolding(copies, { daily: true, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4 }, now, 'admin'), { kind: 'admin' });
});
