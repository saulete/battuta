import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalSignIn, LOCAL_SIGN_IN } from '../src/server/local-sign-in.ts';
import type { DialogAnswer } from '../src/system/confirm-dialog.ts';

/**
 * «Entrar en este equipo» (spec 4), the turn and its limits: one request at a time, five every
 * ten minutes, the request's id a secret that hands over one session once and dies with the
 * question. The question opens when the page waits for it, so its answer always has someone to go
 * to; a request nobody waits for opens nothing and frees the turn. A question that cannot be shown
 * turns the button off for a while.
 */
function setup() {
  let now = 1_000_000;
  const shown: { digits: string; answer: (a: DialogAnswer) => void; signal: AbortSignal }[] = [];
  let sessions = 0;
  const s = new LocalSignIn({
    dialog: (digits, signal) => new Promise<DialogAnswer>((answer) => {
      shown.push({ digits, answer, signal });
      signal.addEventListener('abort', () => answer('deny'));
    }),
    issue: () => `session-${++sessions}`,
    now: () => now,
  });
  return { s, shown, tick: (ms: number) => { now += ms; }, sessions: () => sessions };
}
const never = () => new AbortController().signal;
const started = (r: ReturnType<LocalSignIn['start']>) => { assert.ok(r.ok, JSON.stringify(r)); return r; };
const tickle = () => new Promise((d) => setImmediate(d));

test('«Permitir»: the session, to the id the request was opened with; the digits are the dialog\'s', async () => {
  const { s, shown } = setup();
  const r = started(s.start());
  assert.match(r.digits, /^\d{4}$/);
  assert.ok(r.id.length >= 24 && /^[A-Za-z0-9_-]+$/.test(r.id), 'long and random, like the one-time code');
  assert.equal(shown.length, 0, 'the question opens when the page waits');
  const w = s.wait(r.id, never());
  assert.equal(shown[0]!.digits, r.digits);
  shown[0]!.answer('allow');
  assert.deepEqual(await w, { ok: true, session: 'session-1' });
});

test('a quick answer is never lost: the page is already waiting when the question opens', async () => {
  const { s, shown } = setup();
  const r = started(s.start());
  const w = s.wait(r.id, never());
  shown[0]!.answer('allow'); // at once, before anything else runs
  assert.deepEqual(await w, { ok: true, session: 'session-1' });
});

test('the id hands over one session once: another id, or the same one again, gets nothing', async () => {
  const { s, shown, sessions } = setup();
  const r = started(s.start());
  assert.deepEqual(await s.wait('another-id-of-the-same-length-x', never()), { ok: false, error: 'no-request' });
  assert.deepEqual(await s.wait(undefined, never()), { ok: false, error: 'no-request' });
  const first = s.wait(r.id, never());
  assert.deepEqual(await s.wait(r.id, never()), { ok: false, error: 'no-request' }, 'a second waiter on the same id');
  assert.equal(shown.length, 1, 'one question');
  shown[0]!.answer('allow');
  assert.deepEqual(await first, { ok: true, session: 'session-1' });
  assert.deepEqual(await s.wait(r.id, never()), { ok: false, error: 'no-request' }, 'used: it died with the question');
  assert.equal(sessions(), 1);
});

test('a request nobody waits for opens no question, and frees the turn after fifteen seconds', async () => {
  const { s, shown, tick } = setup();
  const r = started(s.start());
  assert.deepEqual(s.start(), { ok: false, error: 'busy' });
  tick(LOCAL_SIGN_IN.claimMs);
  assert.equal(LOCAL_SIGN_IN.claimMs, 15_000);
  assert.deepEqual(await s.wait(r.id, never()), { ok: false, error: 'no-request' }, 'too late to wait for it');
  started(s.start());
  assert.equal(shown.length, 0);
});

test('a page already gone when its wait arrives: no question, the turn free', async () => {
  const { s, shown } = setup();
  const r = started(s.start());
  const gone = new AbortController();
  gone.abort();
  assert.deepEqual(await s.wait(r.id, gone.signal), { ok: false, error: 'cancelled' });
  assert.equal(shown.length, 0);
  started(s.start());
});

test('no, no answer, or the page gone: nothing given', async () => {
  const { s, shown, sessions } = setup();
  let r = started(s.start());
  let w = s.wait(r.id, never());
  shown[0]!.answer('deny');
  assert.deepEqual(await w, { ok: false, error: 'denied' });
  r = started(s.start());
  w = s.wait(r.id, never());
  shown[1]!.answer('timeout');
  assert.deepEqual(await w, { ok: false, error: 'timeout' });
  r = started(s.start());
  const gone = new AbortController();
  w = s.wait(r.id, gone.signal);
  gone.abort();
  assert.deepEqual(await w, { ok: false, error: 'cancelled' });
  assert.ok(shown[2]!.signal.aborted, 'the question is closed with the page');
  assert.equal(sessions(), 0);
});

test('one request at a time', async () => {
  const { s, shown } = setup();
  const r = started(s.start());
  assert.deepEqual(s.start(), { ok: false, error: 'busy' });
  const w = s.wait(r.id, never());
  assert.deepEqual(s.start(), { ok: false, error: 'busy' });
  assert.equal(shown.length, 1);
  shown[0]!.answer('deny');
  await w;
  await tickle();
  started(s.start());
});

test('five requests every ten minutes, the ones said no to included', async () => {
  const { s, shown, tick } = setup();
  for (let i = 0; i < LOCAL_SIGN_IN.attempts; i++) {
    const r = started(s.start());
    const w = s.wait(r.id, never());
    shown[i]!.answer('deny');
    await w;
    tick(1000);
  }
  assert.equal(LOCAL_SIGN_IN.attempts, 5);
  assert.equal(LOCAL_SIGN_IN.windowMs, 10 * 60_000);
  assert.deepEqual(s.start(), { ok: false, error: 'too-many' });
  assert.equal(shown.length, 5);
  tick(LOCAL_SIGN_IN.windowMs);
  started(s.start());
});

test('a question that cannot be shown: said, not usable for five minutes, then tried again', async () => {
  const { s, shown, tick } = setup();
  assert.equal(s.usable(), true);
  const r = started(s.start());
  const w = s.wait(r.id, never());
  shown[0]!.answer('unavailable');
  assert.deepEqual(await w, { ok: false, error: 'unavailable' });
  assert.equal(s.usable(), false);
  assert.deepEqual(s.start(), { ok: false, error: 'unavailable' });
  tick(LOCAL_SIGN_IN.retryMs);
  assert.equal(LOCAL_SIGN_IN.retryMs, 5 * 60_000);
  assert.equal(s.usable(), true);
});

test('closing Battuta closes the question; its answer then gives nothing', async () => {
  const { s, shown, sessions } = setup();
  const r = started(s.start());
  const w = s.wait(r.id, never());
  s.close();
  assert.ok(shown[0]!.signal.aborted);
  assert.equal((await w).ok, false);
  assert.equal(sessions(), 0);
});

test('the edge of the claim: just before it the wait opens the question; at it, the request is gone', async () => {
  let a = setup();
  let r = started(a.s.start());
  a.tick(LOCAL_SIGN_IN.claimMs - 1);
  const w = a.s.wait(r.id, never());
  assert.equal(a.shown.length, 1);
  a.shown[0]!.answer('deny');
  await w;
  a = setup();
  r = started(a.s.start());
  a.tick(LOCAL_SIGN_IN.claimMs);
  assert.deepEqual(await a.s.wait(r.id, never()), { ok: false, error: 'no-request' });
  assert.equal(a.shown.length, 0);
});
