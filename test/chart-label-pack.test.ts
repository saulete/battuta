import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterRuns, packLabels, spreadColumn } from '../web/src/design/charts/label-pack.ts';

const overlaps = (a: { x0: number; x1: number }, b: { x0: number; x1: number }, gap = 0) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap;

/** A dense, repeatable row of labels: the same «random» every run. */
function crowd(n: number, width: number): { id: string; x: number; w: number }[] {
  let seed = 7;
  const next = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  return Array.from({ length: n }, (_, i) => ({ id: `e${i}`, x: Math.round(next() * width), w: 40 + Math.round(next() * 160) }));
}

describe('packLabels', () => {
  it('puts each label right of its anchor in the first free row, and never lets two touch', () => {
    const items = crowd(60, 900);
    const { placed, left } = packLabels(items, { width: 900, rows: 4, gap: 8, lead: 10 });
    for (const a of placed) {
      assert.ok(a.x0 >= 0 && a.x1 <= 900, `${a.id} inside the plot`);
      for (const b of placed) if (a !== b && a.row === b.row) assert.ok(!overlaps(a, b, 8), `${a.id} and ${b.id} touch`);
    }
    assert.equal(placed.length + left.length, items.length, 'each label placed or left for a group');
  });

  it('writes a label left of its anchor when it would leave the plot on the right', () => {
    const { placed } = packLabels([{ id: 'a', x: 880, w: 120 }], { width: 900, rows: 2, gap: 8, lead: 10 });
    assert.equal(placed[0]!.side, 'left');
    assert.equal(placed[0]!.x1, 890);
  });

  it('places the same way whatever order the items come in', () => {
    const items = crowd(40, 700);
    const a = packLabels(items, { width: 700, rows: 3, gap: 8, lead: 10 });
    const b = packLabels([...items].reverse(), { width: 700, rows: 3, gap: 8, lead: 10 });
    assert.deepEqual(a, b);
  });

  it('keeps a row free when it is asked to (the row for the «+N» groups)', () => {
    const items = crowd(80, 600);
    const { placed } = packLabels(items, { width: 600, rows: 3, gap: 8, lead: 10 });
    assert.ok(placed.every((p) => p.row < 3));
  });
});

describe('clusterRuns', () => {
  it('joins the anchors whose groups would touch, and no two groups overlap', () => {
    const xs = [10, 14, 18, 200, 204, 420, 700, 703, 706, 709];
    const runs = clusterRuns(xs.map((x, i) => ({ id: `e${i}`, x })), { width: 800, gap: 8, mark: 4, chip: (n) => 12 + String(n).length * 8 });
    assert.equal(runs.reduce((s, r) => s + r.ids.length, 0), xs.length, 'every anchor in one group');
    for (let i = 1; i < runs.length; i++) assert.ok(runs[i]!.x0 >= runs[i - 1]!.x1 + 8, 'groups apart');
    assert.deepEqual(runs[0]!.ids, ['e0', 'e1', 'e2']);
  });

  it('turns a group back when it would leave the plot on the right', () => {
    const [run] = clusterRuns([{ id: 'a', x: 795 }], { width: 800, gap: 8, mark: 4, chip: () => 30 });
    assert.ok(run!.x1 <= 800);
  });
});

describe('spreadColumn', () => {
  it('keeps the order, the spacing and each item as near its wish as it can', () => {
    const ys = spreadColumn([100, 101, 102, 300], 24, 0);
    assert.deepEqual(ys, [77, 101, 125, 300]);
    const tight = spreadColumn([5, 6, 7], 20, 0);
    assert.deepEqual(tight, [0, 20, 40], 'pushed down from the top, never above it');
  });

  it('returns nothing for nothing', () => {
    assert.deepEqual(spreadColumn([], 20, 0), []);
  });
});
