import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecentCache } from '../src/core/recent-cache.ts';

test('typing in ⌘K: one load per project for a few seconds, shared while it runs, again after; a failure is not kept', async () => {
  let now = 0;
  const cache = new RecentCache<string[]>(5_000, { now: () => now, max: 2 });
  let loads = 0;
  let release: (v: string[]) => void = () => {};
  const slow = () => { loads++; return new Promise<string[]>((r) => { release = r; }); };
  // Five keys while git still runs: one process.
  const asked = ['c', 'ca', 'car', 'carr', 'carri'].map(() => cache.get('/w/tienda', slow));
  assert.equal(loads, 1);
  release(['src/carrito.ts']);
  for (const p of asked) assert.deepEqual(await p, ['src/carrito.ts']);
  // Five more keys within the few seconds after the answer: none.
  now = 4_999;
  await cache.get('/w/tienda', slow);
  assert.equal(loads, 1);
  // Later: asked again.
  now = 10_000;
  const again = cache.get('/w/tienda', slow);
  assert.equal(loads, 2);
  release(['src/carrito.ts', 'src/pago.ts']);
  assert.deepEqual(await again, ['src/carrito.ts', 'src/pago.ts']);
  // Another project is its own.
  const other = cache.get('/w/reservas', async () => { loads++; return ['a.ts']; });
  assert.deepEqual(await other, ['a.ts']);
  assert.equal(loads, 3);
  // A failure is not kept: the next key asks again.
  await assert.rejects(cache.get('/w/rota', async () => { loads++; throw new Error('git failed'); }));
  await cache.get('/w/rota', async () => { loads++; return []; });
  assert.equal(loads, 5);
  // At most `max` projects: the oldest goes.
  const back = cache.get('/w/tienda', slow);
  assert.equal(loads, 6, 'tienda was the oldest and went');
  release([]);
  await back;
});
