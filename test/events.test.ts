import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventHub, SseWriter, frameOf } from '../src/server/events.ts';

test('sequence numbers grow and subscribers get each event', () => {
  const hub = new EventHub(10);
  const got: number[] = [];
  const off = hub.subscribe((e) => got.push(e.seq));
  hub.publish('a', {});
  hub.publish('b', { x: 1 });
  off();
  hub.publish('c', {});
  assert.deepEqual(got, [1, 2]);
});

test('catch-up returns what came after the last seen id', () => {
  const hub = new EventHub(10);
  for (let i = 0; i < 5; i++) hub.publish('tick', { i });
  assert.deepEqual(hub.since(3)?.map((e) => e.seq), [4, 5]);
  assert.deepEqual(hub.since(5), []);
});

test('catch-up is null when the buffer no longer has the gap (client must reload state)', () => {
  const hub = new EventHub(3);
  for (let i = 0; i < 6; i++) hub.publish('tick', { i });
  assert.equal(hub.since(1), null);
  assert.deepEqual(hub.since(3)?.map((e) => e.seq), [4, 5, 6]);
});

test('an id from a previous run (bigger than the last) is null', () => {
  const hub = new EventHub(3);
  hub.publish('tick', {});
  assert.equal(hub.since(99), null);
});

const delta = (text: string) => ({ sessionId: 's1', event: { type: 'text-delta', messageId: 'm1', text } });

test('a long answer streamed letter by letter does not push the events a tab needs out of the buffer', () => {
  const hub = new EventHub(10);
  const seen = hub.publish('session', { id: 's1', state: 'running' });
  const got: string[] = [];
  hub.subscribe((e) => got.push(e.type));
  for (let i = 0; i < 1000; i++) hub.publish('chat', delta(`w${i} `));
  const full = hub.publish('chat', { sessionId: 's1', event: { type: 'assistant', messageId: 'm1', blocks: [] } });
  const done = hub.publish('session', { id: 's1', state: 'idle' });
  assert.equal(got.length, 1002, 'every delta still goes out live');
  assert.deepEqual(hub.since(seen)?.map((e) => e.seq), [full, done], 'caught up without the deltas, and without a reset');
  assert.deepEqual(hub.since(500)?.map((e) => e.seq), [full, done], 'also from a number in the middle of the deltas');
  assert.deepEqual(hub.since(done), []);
});

test('real events still fall out of the buffer: a tab that missed one of them reloads', () => {
  const hub = new EventHub(3);
  const first = hub.publish('ui', {});
  hub.publish('chat', delta('a'));
  for (let i = 0; i < 3; i++) hub.publish('ui', { i });
  assert.equal(hub.since(first - 1), null, 'the first one is gone');
  assert.equal(hub.since(first)?.length, 3, 'one that saw it has everything after');
  hub.publish('ui', { i: 4 });
  assert.equal(hub.since(first), null);
});

test('a slow tab: the backlog stops at the limit, nothing more is queued, and once the socket drains it gets reset', () => {
  let pending = 0;
  const written: string[] = [];
  let drain: (() => void) | null = null;
  const sink = {
    write(chunk: string) { written.push(chunk); pending += chunk.length; return pending < 100; },
    get writableLength() { return pending; },
    once(_e: 'drain', fn: () => void) { drain = fn; },
  };
  const out = new SseWriter(sink, 1000);
  const big = 'x'.repeat(300);
  for (let i = 1; i <= 50; i++) out.event({ seq: i, type: 'ui', data: big });
  // The limit, plus at most the last two chunks (the last one written does not count).
  assert.ok(pending < 1000 + 2 * written[0]!.length, `held ${pending} bytes for 50 events of 300`);
  const kept = written.length;
  assert.ok(kept < 50 && out.dropping);
  out.beat();
  assert.equal(written.length, kept, 'no keep-alive on a stream that is behind');
  // The socket takes everything: the tab is told to reload, and live events follow.
  pending = 0;
  assert.ok(drain);
  (drain as () => void)();
  assert.match(written.at(-1)!, /^event: reset\n/);
  assert.ok(!out.dropping);
  out.event({ seq: 51, type: 'ui', data: {} });
  assert.match(written.at(-1)!, /^id: 51\n/);
});

/** A socket that takes nothing until told to: what was written waits in `pending`. */
function slowSink() {
  const sink = {
    pending: 0,
    written: [] as string[],
    drain: null as (() => void) | null,
    write(chunk: string) { sink.written.push(chunk); sink.pending += chunk.length; return true; },
    get writableLength() { return sink.pending; },
    once(_e: 'drain', fn: () => void) { sink.drain = fn; },
  };
  return sink;
}

test('one event bigger than the limit does not make a tab that reads reload: the next ones still go out', () => {
  const sink = slowSink();
  const out = new SseWriter(sink, 1000);
  out.event({ seq: 1, type: 'chat', data: 'x'.repeat(5000) });
  // The socket has not taken it yet when the next events come (they are written in the same tick).
  out.event({ seq: 2, type: 'session', data: {} });
  assert.ok(!out.dropping, 'the big one alone does not count against the next');
  assert.match(sink.written.at(-1)!, /^id: 2\n/);
  // Taken: the stream goes on as usual.
  sink.pending = 0;
  out.event({ seq: 3, type: 'session', data: {} });
  assert.deepEqual(sink.written.map((c) => c.split('\n')[0]), ['id: 1', 'id: 2', 'id: 3']);
  // A tab that does not read is still caught: past the limit without its last chunk, reset.
  for (let i = 4; i < 20; i++) out.event({ seq: i, type: 'ui', data: 'y'.repeat(300) });
  assert.ok(out.dropping);
  assert.ok(sink.pending < 1000 + 2 * 340, `held ${sink.pending}`);
});

test('the catch-up buffer keeps to its budget in characters: the oldest go, a tab within the window catches up, an older one reloads', () => {
  const budget = 10_000;
  const hub = new EventHub(5000, undefined, budget);
  const heavy = (i: number) => ({ sessionId: 's1', event: { type: 'tool-result', toolUseId: `t${i}`, text: 'r'.repeat(1000), isError: false } });
  const seqs: number[] = [];
  for (let i = 0; i < 50; i++) seqs.push(hub.publish('chat', heavy(i)));
  assert.ok(hub.bufferedChars <= budget, `holds ${hub.bufferedChars}`);
  assert.equal(hub.since(0), null, 'from the start: too old, reload');
  // The window it kept: the newest ones, whole, each as the stream sends it.
  const window = Math.floor(budget / frameOf({ seq: 50, type: 'chat', data: heavy(49) }).length);
  const recent = seqs.at(-window)! - 1;
  assert.deepEqual(hub.since(recent)?.map((e) => e.seq), seqs.slice(-window), 'a tab that saw everything before the window catches up');
  assert.equal(hub.since(recent - 1), null, 'one that missed an event the budget evicted reloads');
  assert.deepEqual(hub.since(seqs.at(-1)!), []);
  // The count still holds by itself.
  const few = new EventHub(3, undefined, budget);
  for (let i = 0; i < 6; i++) few.publish('ui', { i });
  assert.equal(few.since(2), null);
  assert.equal(few.since(3)?.length, 3);
});

test('one event bigger than the whole budget is sent live but not kept: a tab that missed it reloads', () => {
  const hub = new EventHub(5000, undefined, 1000);
  const got: number[] = [];
  hub.subscribe((e) => got.push(e.seq));
  const small = hub.publish('ui', {});
  const huge = hub.publish('chat', { text: 'h'.repeat(5000) });
  assert.deepEqual(got, [small, huge], 'live, every tab gets it');
  assert.equal(hub.bufferedChars, 0);
  assert.equal(hub.since(small), null, 'missed it: reload');
  assert.deepEqual(hub.since(huge), [], 'saw it: nothing to catch up');
  const after = hub.publish('ui', { n: 1 });
  assert.deepEqual(hub.since(huge)?.map((e) => e.seq), [after]);
});

test('every tab gets the same frame of an event, worked out once', () => {
  const hub = new EventHub(10);
  const frames: string[] = [];
  for (let i = 0; i < 3; i++) hub.subscribe((e) => frames.push(frameOf(e)));
  hub.publish('session', { id: 's1' });
  assert.equal(frames.length, 3);
  assert.ok(frames.every((f) => f === frames[0]));
  assert.equal(frames[0], 'id: 1\nevent: session\ndata: {"id":"s1"}\n\n');
  // From the buffer (a catch-up), the same text.
  assert.equal(frameOf(hub.since(0)![0]!), frames[0]);
});

test('a letter of an answer with no tab open is not even serialized', () => {
  const hub = new EventHub(10);
  let asked = 0;
  const data = { sessionId: 's1', event: { type: 'text-delta', messageId: 'm1', text: 'a' }, toJSON() { asked++; return { sessionId: 's1', event: { type: 'text-delta', messageId: 'm1', text: 'a' } }; } };
  const seq = hub.publish('chat', data);
  assert.equal(asked, 0);
  assert.deepEqual(hub.since(seq - 1), []);
  hub.subscribe(() => {});
  hub.publish('chat', data);
  assert.equal(asked, 1, 'with a tab, once');
});
