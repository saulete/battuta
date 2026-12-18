import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AssistantSlots, grantedOf, type SlotStore, type SlotWait } from '../src/core/assistant-slots.ts';
import { until } from './until.ts';

/**
 * The cap on OpenCode processes, over a register every Battuta process on the server shares: at
 * most so many per person and so many on the server, granted in order of arrival (ties by id, the same
 * for everyone); a start over the cap waits, says which cap it hit and since when; a release frees its
 * place at once; a wait given up takes no place.
 */
class MemoryStore implements SlotStore {
  entries: { id: string; owner: string; at: number; agent?: number; granted?: number }[] = [];
  private n = 0;
  clock = 1000;
  async create(owner: string) { const e = { id: `e${String(++this.n).padStart(3, '0')}`, owner, at: this.clock++ }; this.entries.push(e); return e; }
  async attach(id: string, pid: number) { const e = this.entries.find((x) => x.id === id); if (e) e.agent = pid; }
  async markGranted(id: string) { const e = this.entries.find((x) => x.id === id); if (e) e.granted = this.clock++; }
  async remove(id: string) { this.entries = this.entries.filter((x) => x.id !== id); }
  async list() { return [...this.entries].sort((a, b) => (a.at - b.at) || (a.id < b.id ? -1 : 1)); }
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const make = (perPerson: number, total: number, store = new MemoryStore()) => ({ store, slots: new AssistantSlots({ perPerson, total, store, pollMs: 20, settleMs: 5 }) });

test('granted in order of arrival: per person and in all; one at its own cap does not hold up another', () => {
  const at = (id: string, owner: string, t: number) => ({ id, owner, at: t });
  const list = [at('a', 'ana', 1), at('b', 'ana', 2), at('c', 'ana', 3), at('d', 'bea', 4), at('e', 'bea', 5)];
  assert.deepEqual([...grantedOf(list, 2, 3)].sort(), ['a', 'b', 'd'], 'Ana\'s third waits for her cap; Bea\'s first goes; Bea\'s second waits for the server\'s');
  // Same time: the id decides, the same for everyone.
  assert.deepEqual([...grantedOf([at('z', 'x', 1), at('y', 'x', 1)], 1, 9)], ['y']);
});

test('per person and in all; the one over waits, says why and since when, and starts when a place frees', async () => {
  const { slots } = make(2, 3);
  const said: SlotWait[] = [];
  const a1 = await slots.acquire('ana', () => {});
  const a2 = await slots.acquire('ana', () => {});
  let a3: unknown = null;
  void slots.acquire('ana', (w) => said.push(w)).then((r) => { a3 = r; });
  await tick();
  assert.equal(a3, null);
  assert.equal(said[0]!.cap, 'person');
  assert.equal(said[0]!.limit, 2);
  assert.equal(typeof said[0]!.since, 'number', 'since when it waits');
  const b1 = await slots.acquire('bea', () => {});
  let b2: unknown = null;
  void slots.acquire('bea', (w) => said.push(w)).then((r) => { b2 = r; });
  await tick();
  assert.equal(b2, null);
  assert.equal(said.at(-1)!.cap, 'total');
  a1.release();
  await tick(80);
  assert.ok(a3, 'Ana\'s third, first in line for her place');
  assert.equal(b2, null, 'Bea\'s second still waits: the server is full again');
  a2.release();
  await tick(80);
  assert.ok(b2);
  b1.release();
  assert.deepEqual(await slots.counts('ana'), { running: 2, mine: 1 });
});

test('a short question takes a place only if one is free now: no wait, no room made, and it lets it go', async () => {
  const { slots, store } = make(1, 1);
  const first = await slots.tryAcquire('ana');
  assert.ok(first);
  assert.equal(await slots.tryAcquire('ana'), null, 'her only place is taken');
  assert.equal(await slots.tryAcquire('bea'), null, 'the server\'s only place is taken');
  assert.equal(store.entries.length, 1, 'a refused try leaves no entry waiting');
  first.release();
  await tick();
  const second = await slots.tryAcquire('bea');
  assert.ok(second);
  second.release();
  await tick();
  assert.equal(store.entries.length, 0);
});

test('a release is once; a wait given up, or asked for already given up, takes no place', async () => {
  const { slots, store } = make(1, 1);
  const r = await slots.acquire('ana', () => {});
  r.release();
  r.release();
  await tick();
  assert.equal(store.entries.length, 0);
  const again = await slots.acquire('ana', () => {});
  const stop = new AbortController();
  const waiting = slots.acquire('ana', () => {}, stop.signal);
  await tick();
  stop.abort();
  await assert.rejects(waiting, /cancelled/);
  assert.equal(store.entries.length, 1, 'its waiting entry gone');
  const before = new AbortController();
  before.abort();
  await assert.rejects(slots.acquire('ana', () => {}, before.signal), /cancelled/);
  assert.equal(store.entries.length, 1);
  again.release();
});

test('its OpenCode is written on its place once it runs', async () => {
  const { slots, store } = make(1, 1);
  const s = await slots.acquire('ana', () => {});
  await s.attach(4242);
  assert.equal(store.entries[0]!.agent, 4242);
  s.release();
});

test('another process\'s entry that appears in the same moment is seen before a place is granted', async () => {
  const store = new MemoryStore();
  const { slots } = make(1, 1, store);
  // A place asked for by another process a moment earlier, published only now.
  const late = { id: 'e000', owner: 'bea', at: 999 };
  const origList = store.list.bind(store);
  let calls = 0;
  store.list = async () => { calls++; if (calls === 2) store.entries.push(late); return origList(); };
  let got: unknown = null;
  void slots.acquire('ana', () => {}).then((r) => { got = r; });
  await tick(40);
  assert.equal(got, null, 'the second look found an earlier one: it waits');
  await store.remove('e000');
  await tick(80);
  assert.ok(got);
});

test('a place granted counts first: a late publish with an older time, or a clock stepped back, never goes before it', async () => {
  const store = new MemoryStore();
  const { slots } = make(9, 1, store);
  const held = await slots.acquire('ana', () => {});
  assert.ok(store.entries[0]!.granted, 'written on its place once granted');
  // Another process asked «before» (an older time: a pause before publishing, or a clock behind).
  store.entries.push({ id: 'e000', owner: 'bea', at: 1 });
  let got: unknown = null;
  const stop = new AbortController();
  const cris = slots.acquire('cris', () => {}, stop.signal).then((r) => { got = r; }, () => {});
  await tick(60);
  assert.equal(got, null);
  assert.deepEqual([...grantedOf(await store.list(), 9, 1)], [store.entries[0]!.id], 'still only the one granted');
  held.release();
  await tick(80);
  // Then the oldest one waiting goes first: Bea's, not Cris's.
  assert.deepEqual([...grantedOf(await store.list(), 9, 1)], ['e000']);
  stop.abort();
  await cris;
});

test('at the person\'s cap a wait first asks to make room: freed, it says nothing of a cap and asks no more while the place frees', async () => {
  const { slots } = make(2, 9);
  const a1 = await slots.acquire('ana', () => {});
  await slots.acquire('ana', () => {});
  const said: SlotWait[] = [];
  let asked = 0;
  let got: unknown = null;
  let free: () => void = () => {};
  const freed = new Promise<void>((r) => { free = r; });
  void slots.acquire('ana', (w) => said.push(w), undefined, () => { asked++; void freed.then(() => a1.release()); return true; }).then((r) => { got = r; });
  await until(() => asked === 1, 'room asked for');
  // Several looks while the place frees: asked once, nothing said.
  await tick(100);
  assert.equal(asked, 1, 'one asked for, not another on every look while it frees');
  assert.equal(got, null);
  free();
  await until(() => got, 'started in the place it made');
  assert.deepEqual(said, [], 'no «3 de 3» in the chat');
});

test('nothing to make room with: the cap is said; and never asked on the server\'s cap', async () => {
  const { slots } = make(1, 2);
  await slots.acquire('ana', () => {});
  await slots.acquire('bea', () => {});
  const said: SlotWait[] = [];
  const asked: string[] = [];
  const ctl = new AbortController();
  void slots.acquire('ana', (w) => said.push(w), ctl.signal, () => { asked.push('ana'); return false; }).catch(() => {});
  void slots.acquire('cris', (w) => said.push(w), ctl.signal, () => { asked.push('cris'); return true; }).catch(() => {});
  await until(() => said.length === 2, 'both waits said');
  assert.ok(asked.includes('ana'));
  assert.ok(!asked.includes('cris'), 'the server\'s place may go to anyone: nobody\'s session sleeps for it');
  assert.deepEqual(said.map((w) => w.cap).sort(), ['person', 'total']);
  ctl.abort();
});

test('at both caps, with someone else\'s start ahead: nothing sleeps, the place freed would be theirs', async () => {
  const { slots } = make(1, 2);
  await slots.acquire('ana', () => {});
  await slots.acquire('bea', () => {});
  const said: SlotWait[] = [];
  const ctl = new AbortController();
  // Cris asked first, at the server's cap.
  void slots.acquire('cris', (w) => said.push(w), ctl.signal).catch(() => {});
  await until(() => said.length === 1, 'Cris waits');
  let asked = 0;
  void slots.acquire('ana', (w) => said.push(w), ctl.signal, () => { asked++; return true; }).catch(() => {});
  await until(() => said.length === 2, 'Ana waits and says so');
  assert.equal(asked, 0);
  assert.equal(said[1]!.cap, 'person');
  ctl.abort();
});

test('room made that never frees in time: the wait says its cap and asks for no more', async () => {
  const store = new MemoryStore();
  const slots = new AssistantSlots({ perPerson: 1, total: 9, store, pollMs: 10, settleMs: 2, roomMs: 50 });
  await slots.acquire('ana', () => {});
  const said: SlotWait[] = [];
  let asked = 0;
  const ctl = new AbortController();
  void slots.acquire('ana', (w) => said.push(w), ctl.signal, () => { asked++; return true; }).catch(() => {});
  await until(() => said.length === 1, 'the cap said once the room did not come');
  await tick(120);
  assert.equal(asked, 1, 'never a second session put to sleep for a close that hangs');
  ctl.abort();
});
