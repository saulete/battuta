import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeTip } from '../web/src/panels/activity-tip.ts';

/** The pinned card sits next to its chip: above when it fits, below when it does not, inside. */
const panel = { width: 1000, height: 600 };
const card = { width: 286, height: 180 };

test('above the chip when there is room', () => {
  const r = placeTip({ panel, anchor: { left: 400, top: 400, width: 100, height: 20 }, card });
  assert.equal(r.top, 212);
  assert.equal(r.left, 307);
});

test('below when above would leave the panel', () => {
  const r = placeTip({ panel, anchor: { left: 400, top: 100, width: 100, height: 20 }, card });
  assert.equal(r.top, 128);
});

test('clamps left, right and top inside the panel', () => {
  const left = placeTip({ panel, anchor: { left: 0, top: 400, width: 20, height: 20 }, card });
  assert.equal(left.left, 8);
  const right = placeTip({ panel, anchor: { left: 990, top: 400, width: 20, height: 20 }, card });
  assert.equal(right.left, 706);
  const tall = placeTip({ panel, anchor: { left: 400, top: 300, width: 100, height: 20 }, card: { width: 286, height: 900 } });
  assert.equal(tall.top, 8);
});
