import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AttemptLimit } from '../src/core/sign-in-limit.ts';

const WINDOW = 10 * 60_000;

function clock() {
  let now = 1_800_000_000_000;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

test('an attempt is reserved before its answer: concurrent attempts count against the limit at once', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 5, windowMs: WINDOW, now: c.now });
  const open = [];
  for (let i = 0; i < 5; i++) open.push(limit.begin('a'));
  assert.ok(open.every((a) => a !== null));
  assert.equal(limit.begin('a'), null, 'a sixth while five are still being checked');
  // One that ends without counting (the answer was not about the secret) frees its place.
  open[0]!.free();
  const sixth = limit.begin('a');
  assert.ok(sixth);
  for (const a of [...open.slice(1), sixth]) a!.count();
  assert.equal(limit.begin('a'), null);
  c.advance(WINDOW + 1);
  assert.ok(limit.begin('a'), 'the window passes');
});

test('a source is limited on its own: another one still gets in', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 3, windowMs: WINDOW, now: c.now });
  for (let i = 0; i < 3; i++) limit.begin('attacker')!.count();
  assert.equal(limit.begin('attacker'), null);
  const owner = limit.begin('owner');
  assert.ok(owner);
  owner.clear();
});

test('settling twice changes nothing', () => {
  const limit = new AttemptLimit({ perSource: 2, windowMs: WINDOW, now: clock().now });
  const a = limit.begin('a')!;
  a.count();
  a.count();
  a.free();
  assert.ok(limit.begin('a'), 'one failure, not two');
});

test('success clears its own source only; the global count keeps the others', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 5, global: 7, windowMs: WINDOW, now: c.now });
  for (let i = 0; i < 4; i++) limit.begin('x')!.count();
  for (let i = 0; i < 2; i++) limit.begin('y')!.count();
  limit.begin('y')!.clear();
  limit.begin('x')!.count();
  assert.equal(limit.begin('z'), null, 'seven failures in all: a new source waits');
  for (let i = 0; i < 5; i++) {
    const a = limit.begin('y');
    assert.ok(a, 'y signed in before: the global cap does not hold it');
    a.count();
  }
  assert.equal(limit.begin('y'), null, 'its own limit still does');
});

test('the global cap answers new sources once it is full, and opens again with the window', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 5, global: 10, windowMs: WINDOW, now: c.now });
  for (let s = 0; s < 10; s++) limit.begin(`s${s}`)!.count();
  assert.equal(limit.begin('fresh'), null);
  c.advance(WINDOW + 1);
  assert.ok(limit.begin('fresh'));
});

test('a known source stays known for a while, not for ever', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 5, global: 1, windowMs: WINDOW, knownMs: 60 * 60_000, now: c.now });
  limit.begin('owner')!.clear();
  limit.begin('other')!.count();
  const again = limit.begin('owner');
  assert.ok(again, 'known');
  again.free();
  c.advance(60 * 60_000 + 1);
  limit.begin('other')!.count();
  assert.equal(limit.begin('owner'), null, 'forgotten after knownMs');
});

test('forgetting every failure starts again (a new password), without breaking attempts still open', () => {
  const limit = new AttemptLimit({ perSource: 2, windowMs: WINDOW, now: clock().now });
  const open = limit.begin('a')!;
  limit.begin('a')!.count();
  limit.reset();
  open.count();
  assert.ok(limit.begin('a'), 'one failure after the reset');
  assert.equal(limit.begin('a'), null);
});

test('a full table never refuses a new address: the oldest settled source is forgotten instead', () => {
  const c = clock();
  const limit = new AttemptLimit({ perSource: 1, windowMs: 60_000, maxSources: 100, now: c.now });
  for (let s = 0; s < 100; s++) limit.begin(`s${s}`)!.count();
  const owner = limit.begin('owner');
  assert.ok(owner, 'a flood that fills the table does not lock the owner out');
  owner.clear();
  assert.ok(limit.begin('s1') === null, 'the newer sources keep their failures');
  assert.ok(limit.begin('s0'), 'the oldest was forgotten to make room');
});

test('a table full of attempts still open grows for now rather than refuse', () => {
  const limit = new AttemptLimit({ perSource: 1, windowMs: 60_000, maxSources: 10, now: clock().now });
  const open = Array.from({ length: 10 }, (_, s) => limit.begin(`s${s}`));
  assert.ok(open.every(Boolean));
  assert.ok(limit.begin('owner'));
});

test('the known sources can be kept elsewhere (the password keeps them across restarts)', () => {
  const c = clock();
  const seen: string[] = [];
  const known = { has: (s: string) => seen.includes(s), add: (s: string) => { seen.push(s); } };
  const limit = new AttemptLimit({ perSource: 5, global: 1, windowMs: WINDOW, known, now: c.now });
  limit.begin('owner')!.clear();
  assert.deepEqual(seen, ['owner']);
  limit.begin('other')!.count();
  assert.equal(limit.begin('stranger'), null);
  assert.ok(limit.begin('owner'));
});
