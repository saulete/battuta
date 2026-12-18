import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readdir, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock, acquireLockWaiting, readLock, isStarting, waitForStart, ASIDE_KEEP_MS, HEARTBEAT_STALE_MS, STARTING_MS, WAIT_OTHER_HOST_MS, type LockInfo } from '../src/system/lock.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('one instance holds the lock; a lock whose listener is not ours is taken over', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true);
    assert.ok(a.ok);
    const b = await acquireLock(dir, 8790, async () => true);
    assert.ok(!b.ok && b.pid === process.pid && b.port === 8790 && b.startedAt > 0);
    if (a.ok) await a.setPort(9000);
    assert.equal((await readLock(dir))?.port, 9000);
    const c = await acquireLock(dir, 8791, async () => false, { now: () => Date.now() + STARTING_MS + 1000 });
    assert.ok(c.ok, 'not proven to be ours and past its start → stale, even with a live pid');
    if (c.ok) await c.release();
    assert.equal(await readLock(dir), null);
    assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith('.')), [], 'no temporary files left');
  } finally { await cleanup(); }
});

test('release only removes the lock this process wrote, never a newer one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true);
    assert.ok(a.ok);
    // Another process took the lock after this one: same pid in this test, a different token.
    await write(dir, { pid: process.pid, port: 1, startedAt: Date.now(), token: 'another-process' });
    if (a.ok) await a.release();
    assert.equal((await readLock(dir))?.token, 'another-process', 'the newer lock stays');
  } finally { await cleanup(); }
});

test('two concurrent starts: exactly one wins', async () => {
  for (let i = 0; i < 10; i++) {
    const { dir, cleanup } = await tempDir();
    try {
      const results = await Promise.all([acquireLock(dir, 1, async () => true), acquireLock(dir, 2, async () => true)]);
      assert.equal(results.filter((r) => r.ok).length, 1);
    } finally { await cleanup(); }
  }
});

test('an unreadable lock that was just written is treated as held', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'battuta.lock'), '');
    const r = await acquireLock(dir, 8790, async () => false);
    assert.equal(r.ok, false);
  } finally { await cleanup(); }
});

/**
 * A Battuta that is starting (a first start after installing takes several seconds) holds the lock
 * before it answers. A second start or the autostart job meanwhile waits for it instead of taking
 * the lock as stale. «Starting» needs a live process and a lock written less than STARTING_MS ago;
 * a time in the future (a clock set back) is not young, it is stale.
 */
const write = (dir: string, info: object) => writeFile(join(dir, 'battuta.lock'), JSON.stringify(info));

test('a live holder that does not answer yet is starting: the lock is left alone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = 1_000_000_000;
    await write(dir, { pid: 4242, port: 8790, startedAt: now - 5000 });
    const r = await acquireLock(dir, 8790, async () => false, { alive: () => true, now: () => now });
    assert.ok(!r.ok && r.starting === true && r.pid === 4242);
    assert.equal((await readLock(dir))?.pid, 4242, 'not taken');
  } finally { await cleanup(); }
});

test('a live holder that does not answer yet, with its heartbeat, is starting: the lock is left alone', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = 1_000_000_000;
    await write(dir, { pid: 4242, port: 8790, startedAt: now - 5000, heartbeatAt: now - 1000, host: 'contenedor-a' });
    const r = await acquireLock(dir, 8790, async () => false, { alive: () => true, now: () => now, host: 'contenedor-a' });
    assert.ok(!r.ok && r.starting === true && r.pid === 4242);
    assert.equal((await readLock(dir))?.pid, 4242, 'not taken');
  } finally { await cleanup(); }
});

test('not starting: a dead holder, an old lock, or a lock from the future is stale and taken', async () => {
  const now = 1_000_000_000;
  for (const [why, info, alive] of [
    ['dead', { pid: 4242, port: 1, startedAt: now - 1000 }, false],
    ['old', { pid: 4242, port: 1, startedAt: now - STARTING_MS - 1 }, true],
    ['future', { pid: 4242, port: 1, startedAt: now + 60_000 }, true],
  ] as const) {
    const { dir, cleanup } = await tempDir();
    try {
      await write(dir, info);
      const r = await acquireLock(dir, 8790, async () => false, { alive: () => alive, now: () => now });
      assert.ok(r.ok, why);
      if (r.ok) await r.release();
    } finally { await cleanup(); }
  }
});

test('isStarting: young and alive only; a negative age never counts', () => {
  const now = 5_000_000;
  assert.equal(isStarting({ pid: 1, port: 1, startedAt: now - 10 }, now, () => true), true);
  assert.equal(isStarting({ pid: 1, port: 1, startedAt: now - 10 }, now, () => false), false);
  assert.equal(isStarting({ pid: 1, port: 1, startedAt: now + 1 }, now, () => true), false);
  assert.equal(isStarting({ pid: 1, port: 1, startedAt: 0 }, now, () => true), false);
});

test('waiting for a start: answers on the port the lock has now, read again each round', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = Date.now();
    await write(dir, { pid: 4242, port: 0, startedAt: now });
    let round = 0;
    const r = await waitForStart(dir, async (l) => l.port === 9123, {
      alive: () => true, now: () => now, pollMs: 1,
      sleep: async () => { if (++round === 2) await write(dir, { pid: 4242, port: 9123, startedAt: now }); },
    });
    assert.deepEqual(r, { pid: 4242, port: 9123, startedAt: now });
  } finally { await cleanup(); }
});

test('waiting for a start: the holder dies or the lock goes, and the caller tries to take it again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const now = Date.now();
    await write(dir, { pid: 4242, port: 1, startedAt: now });
    let alive = true;
    assert.equal(await waitForStart(dir, async () => false, { alive: () => alive, now: () => now, pollMs: 1, sleep: async () => { alive = false; } }), 'gone');
    await rm(join(dir, 'battuta.lock'));
    assert.equal(await waitForStart(dir, async () => false, { alive: () => true, now: () => now, pollMs: 1 }), 'gone');
  } finally { await cleanup(); }
});

test('waiting for a start has its own limit, on a clock the wall clock cannot move', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // The wall clock is stuck (or keeps going back): the lock would look young forever.
    const wall = 1_000_000_000;
    await write(dir, { pid: 4242, port: 1, startedAt: wall - 1000 });
    let mono = 0;
    let rounds = 0;
    const r = await waitForStart(dir, async () => false, {
      alive: () => true, now: () => wall, clock: () => mono, capMs: 10_000, pollMs: 500,
      sleep: async (ms) => { rounds++; mono += ms; },
    });
    assert.equal(r, 'timeout');
    assert.ok(rounds >= 20 && rounds <= 21, `rounds: ${rounds}`);
  } finally { await cleanup(); }
});

/**
 * Taking a stale lock: it is moved aside only if it is still the one read. A fresh lock another
 * instance wrote while this one checked the stale one goes back to its place, and only one wins.
 * Where the file's identity cannot be told (an `ino` of 0, as on some Windows volumes), its content and
 * its modification time decide; nothing is ever removed blindly.
 */
const STALE = { pid: 4242, port: 1, startedAt: 1000, token: 'stale' };
const freshHeld = async (info: LockInfo) => info.token !== 'stale';

for (const [what, stat] of [['with the file\'s identity', undefined], ['with no identity to compare', async (p: string) => ({ ...(await (await import('node:fs/promises')).stat(p)), ino: 0, dev: 0 })]] as const) {
  test(`a fresh lock written while the stale one is checked is not moved aside (${what})`, async () => {
    const { dir, cleanup } = await tempDir();
    try {
      await write(dir, STALE);
      const fresh = { pid: 777, port: 2, startedAt: Date.now(), token: 'fresh' };
      // While this start checks the stale holder, another instance takes the lock.
      const slow = async (info: LockInfo) => {
        if (info.token === 'stale') { await rm(join(dir, 'battuta.lock')); await write(dir, fresh); return false; }
        return freshHeld(info);
      };
      const r = await acquireLock(dir, 9, slow, { alive: () => false, ...(stat ? { stat } : {}) });
      assert.ok(!r.ok && r.pid === 777, 'the other instance holds it');
      assert.equal((await readLock(dir))?.token, 'fresh', 'its lock is back in its place');
    } finally { await cleanup(); }
  });

  test(`two starts taking the same stale lock at once: exactly one wins (${what})`, async () => {
    for (let i = 0; i < 10; i++) {
      const { dir, cleanup } = await tempDir();
      try {
        await write(dir, STALE);
        // The first checks the stale holder at once and takes the lock; the second, slower, would then move
        // the first one's fresh lock aside.
        const held = (ms: number) => async (info: LockInfo) => { if (info.token === 'stale') await new Promise((res) => setTimeout(res, ms)); return freshHeld(info); };
        const results = await Promise.all([[1, 0], [2, 50]].map(([port, ms]) => acquireLock(dir, port!, held(ms!), { alive: () => false, ...(stat ? { stat } : {}) })));
        assert.equal(results.filter((r) => r.ok).length, 1, `round ${i}`);
      } finally { await cleanup(); }
    }
  });
}

test('a fresh lock moved aside by mistake that cannot go back (a third start is there) is kept aside, said, never removed', async () => {
  const { dir, cleanup } = await tempDir();
  const said: string[] = [];
  const keep = console.error;
  try {
    await write(dir, STALE);
    const { stat } = await import('node:fs/promises');
    let lookedAtLock = 0;
    let third = false;
    // The fresh lock comes in the microseconds between the last look and the rename (the 4th look at
    // the lock: two for the first read, two for the one right before the rename); a third start takes
    // the place while the moved file is looked at.
    const look = async (p: string) => {
      if (p.endsWith('battuta.lock') && ++lookedAtLock === 4) {
        const st = await stat(p);
        await rm(p);
        await write(dir, { pid: 777, port: 2, startedAt: Date.now(), token: 'fresh' });
        return st;
      }
      if (p.includes('.stale-') && !third) { third = true; await write(dir, { pid: 888, port: 3, startedAt: Date.now(), token: 'third' }); }
      return stat(p);
    };
    console.error = (...a: unknown[]) => { said.push(a.map(String).join(' ')); };
    const r = await acquireLock(dir, 9, freshHeld, { alive: () => false, stat: look });
    assert.ok(!r.ok && r.pid === 888);
    assert.equal((await readLock(dir))?.token, 'third');
    const aside = (await readdir(dir)).filter((n) => n.includes('.stale-'));
    assert.equal(aside.length, 1, 'the fresh lock is kept aside');
    assert.ok(said.some((l) => l.includes('kept as') && l.includes(aside[0]!)), said.join('\n'));
  } finally { console.error = keep; await cleanup(); }
});

test('setPort never writes over a lock another start holds now', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true);
    assert.ok(a.ok);
    await write(dir, { pid: process.pid, port: 1, startedAt: Date.now(), token: 'another-process' });
    if (a.ok) await a.setPort(9000);
    const now = await readLock(dir);
    assert.equal(now?.token, 'another-process');
    assert.equal(now?.port, 1);
  } finally { await cleanup(); }
});

test('a start clears locks kept aside more than a day ago whose process is gone; never a live one\'s or a recent one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { utimes } = await import('node:fs/promises');
    const old = (Date.now() - ASIDE_KEEP_MS - 60_000) / 1000;
    const put = async (name: string, info: object, at?: number) => {
      await writeFile(join(dir, name), JSON.stringify(info));
      if (at) await utimes(join(dir, name), at, at);
    };
    await put('.battuta.lock.stale-dead', { pid: 4242, port: 1, startedAt: 1 }, old);
    await put('.battuta.lock.stale-live', { pid: 5151, port: 1, startedAt: 1 }, old);
    await put('.battuta.lock.stale-new', { pid: 4242, port: 1, startedAt: 1 });
    await put('.battuta.lock.stale-junk', { nothing: true }, old);
    const r = await acquireLock(dir, 9, async () => false, { alive: (pid) => pid === 5151 });
    assert.ok(r.ok);
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('.stale-')).sort(), ['.battuta.lock.stale-junk', '.battuta.lock.stale-live', '.battuta.lock.stale-new']);
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});

// Two containers on one volume. The lock says which machine wrote it; taking a stale one of
// another machine is said, never silent (it may still be running there).

test('the lock says which machine holds it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true, { host: 'contenedor-a' });
    assert.ok(a.ok);
    assert.equal((await readLock(dir))?.host, 'contenedor-a');
    if (a.ok) await a.setPort(9000);
    assert.equal((await readLock(dir))?.host, 'contenedor-a', 'kept when the port is written');
    assert.equal(a.ok && a.tookFrom, undefined, 'nothing taken from anyone');
  } finally { await cleanup(); }
});

test('a stale lock of another machine is taken and said; of this machine, or one without its machine, it is not said', async () => {
  const { dir, cleanup } = await tempDir();
  const stale = (over: Partial<LockInfo>) => writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 999_999, port: 8790, startedAt: 1, ...over }));
  try {
    await stale({ host: 'contenedor-viejo' });
    const other = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-nuevo', alive: () => false });
    assert.ok(other.ok);
    assert.deepEqual(other.ok && other.tookFrom, { host: 'contenedor-viejo', pid: 999_999, startedAt: 1 });
    if (other.ok) await other.release();
    for (const over of [{ host: 'contenedor-nuevo' }, {}]) {
      await stale(over);
      const same = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-nuevo', alive: () => false });
      assert.ok(same.ok);
      assert.equal(same.ok && same.tookFrom, undefined, JSON.stringify(over));
      if (same.ok) await same.release();
    }
  } finally { await cleanup(); }
});

test('a lock of another machine whose Battuta answers is not taken, as before', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 1, port: 8790, startedAt: 1, host: 'contenedor-a' }));
    const r = await acquireLock(dir, 8790, async () => true, { host: 'contenedor-b' });
    assert.equal(r.ok, false);
  } finally { await cleanup(); }
});

// A heartbeat is the holder's sign of life: a recent one means a live lock, even when its
// listener cannot be reached from another container; one that stopped lets a new start take it.
test('a recent heartbeat of another machine is not taken; a stale one is, saying where it came from', async () => {
  const { dir, cleanup } = await tempDir();
  const now = 1_000_000_000;
  const held = { pid: 4242, port: 1, startedAt: now - 1000, host: 'contenedor-a' };
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ ...held, heartbeatAt: now - 1000 }));
    const fresh = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-b', now: () => now, alive: () => true });
    assert.equal(fresh.ok, false);
    assert.equal(fresh.ok ? undefined : fresh.elsewhere?.host, 'contenedor-a');
    assert.equal((await readLock(dir))?.host, 'contenedor-a', 'not taken');

    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ ...held, heartbeatAt: now - HEARTBEAT_STALE_MS - 1 }));
    const stale = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-b', now: () => now, alive: () => true }, now - HEARTBEAT_STALE_MS - 1);
    assert.ok(stale.ok, 'stale: taken');
    assert.equal(stale.ok && stale.tookFrom?.host, 'contenedor-a');
    if (stale.ok) await stale.release();
  } finally { await cleanup(); }
});

test('a heartbeat in the future counts as recent: a clock behind its writer never takes a live lock', async () => {
  const { dir, cleanup } = await tempDir();
  const now = 1_000_000_000;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: now, host: 'contenedor-a', heartbeatAt: now + 60_000 }));
    const r = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-b', now: () => now, alive: () => true });
    assert.equal(r.ok, false);
    assert.equal(r.ok ? undefined : r.elsewhere?.host, 'contenedor-a');
  } finally { await cleanup(); }
});

test('a dead process on this machine leaves a heartbeat, but its pid is gone: the lock is taken', async () => {
  const { dir, cleanup } = await tempDir();
  const now = 1_000_000_000;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: now - 1000, host: 'contenedor-a', heartbeatAt: now - 500 }));
    const r = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-a', now: () => now, alive: () => false });
    assert.ok(r.ok);
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});

test('a container restarted with our own pid and host: a fresh heartbeat is not a live holder', async () => {
  const { dir, cleanup } = await tempDir();
  const now = 1_000_000_000;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: process.pid, port: 8790, startedAt: now - 5000, host: 'contenedor-a', heartbeatAt: now - 5000 }));
    const r = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-a', now: () => now, alive: () => true });
    assert.ok(r.ok, 'the previous start is dead even though its pid is this process’s pid now');
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});

test('a live process on this machine with a recent heartbeat is «already running», never another machine', async () => {
  const { dir, cleanup } = await tempDir();
  const now = 1_000_000_000;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: now - HEARTBEAT_STALE_MS * 2, host: 'contenedor-a', heartbeatAt: now - 500 }));
    const r = await acquireLock(dir, 8790, async () => false, { host: 'contenedor-a', now: () => now, alive: () => true });
    assert.equal(r.ok, false);
    assert.equal(r.ok ? undefined : r.elsewhere, undefined);
  } finally { await cleanup(); }
});

test('the heartbeat is renewed only over its own lock, and never after release', async () => {
  const { dir, cleanup } = await tempDir();
  let now = 1_000_000_000;
  try {
    const a = await acquireLock(dir, 8790, async () => true, { host: 'contenedor-a', now: () => now });
    assert.ok(a.ok);
    const first = (await readLock(dir))?.heartbeatAt;
    now += 5_000;
    await a.beat();
    const second = (await readLock(dir))?.heartbeatAt;
    assert.ok(first !== undefined && second !== undefined && second > first, 'renewed');

    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 1, port: 1, startedAt: now, token: 'another', host: 'contenedor-b' }));
    await a.beat();
    assert.equal((await readLock(dir))?.token, 'another', 'another start’s lock is never written over');

    await rm(join(dir, 'battuta.lock'), { force: true });
    await a.release();
    await a.beat();
    assert.equal(await readLock(dir), null, 'a late beat does not bring the lock back');
  } finally { await cleanup(); }
});

test('the owner hears when another process takes its lock', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true, { host: 'contenedor-a' });
    assert.ok(a.ok);
    let lost = false;
    void a.lost.then(() => { lost = true; });
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 1, port: 1, startedAt: Date.now(), token: 'another', host: 'contenedor-b' }));
    await a.beat();
    await until(() => lost, 'the owner hears it lost the lock');
    assert.equal((await readLock(dir))?.token, 'another', 'the new owner’s lock stays');
    await a.beat();
    assert.equal((await readLock(dir))?.token, 'another', 'a late beat does not write over it');
    await a.release();
  } finally { await cleanup(); }
});

test('the start waits for another machine to stop beating, and takes the lock when it does', async () => {
  const { dir, cleanup } = await tempDir();
  const start = 1_000_000_000;
  let wall = start;
  let mono = 0;
  const waited: string[] = [];
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: wall, host: 'contenedor-a', heartbeatAt: wall }));
    const r = await acquireLockWaiting(dir, 8790, async () => false, {
      host: 'contenedor-b', now: () => wall, clock: () => mono, capMs: WAIT_OTHER_HOST_MS, pollMs: 5_000,
      onWait: (o) => waited.push(o.host),
      sleep: async (ms) => { wall += ms; mono += ms; },
    });
    assert.ok(r.ok, 'taken after the heartbeat stopped');
    assert.equal(r.ok && r.tookFrom?.host, 'contenedor-a');
    assert.deepEqual(waited, ['contenedor-a']);
    assert.ok(mono >= HEARTBEAT_STALE_MS && mono <= WAIT_OTHER_HOST_MS, `waited ${mono} ms`);
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});

test('the start gives up while the other machine keeps beating, and does not take the lock', async () => {
  const { dir, cleanup } = await tempDir();
  const start = 1_000_000_000;
  let wall = start;
  let mono = 0;
  const waited: string[] = [];
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: wall, host: 'contenedor-a', heartbeatAt: wall }));
    const r = await acquireLockWaiting(dir, 8790, async () => false, {
      host: 'contenedor-b', now: () => wall, clock: () => mono, capMs: WAIT_OTHER_HOST_MS, pollMs: 5_000,
      onWait: (o) => waited.push(o.host),
      sleep: async (ms) => {
        wall += ms; mono += ms;
        // The other machine keeps its lock alive while it is being replaced.
        await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: start, host: 'contenedor-a', heartbeatAt: wall }));
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.ok ? undefined : r.elsewhere?.host, 'contenedor-a');
    assert.deepEqual(waited, ['contenedor-a']);
    assert.equal(mono, WAIT_OTHER_HOST_MS, 'it waited the whole cap');
    assert.equal((await readLock(dir))?.host, 'contenedor-a', 'never taken');
  } finally { await cleanup(); }
});

test('a heartbeat that changes between two looks is alive, whatever its clock says', async () => {
  const { dir, cleanup } = await tempDir();
  const start = 1_000_000_000;
  let wall = start;
  let mono = 0;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: start, host: 'contenedor-a', heartbeatAt: start }));
    const r = await acquireLockWaiting(dir, 8790, async () => false, {
      host: 'contenedor-b', now: () => wall, clock: () => mono, capMs: WAIT_OTHER_HOST_MS, pollMs: 5_000,
      sleep: async (ms) => {
        wall += ms + 120_000;
        mono += ms;
        // The other machine's clock is far behind, but its heartbeat keeps changing: it is alive.
        await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: start, host: 'contenedor-a', heartbeatAt: start - mono }));
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.ok ? undefined : r.elsewhere?.host, 'contenedor-a');
    assert.equal(mono, WAIT_OTHER_HOST_MS, 'it waits the whole cap, never taking a beating lock');
    assert.equal((await readLock(dir))?.host, 'contenedor-a');
  } finally { await cleanup(); }
});

test('a heartbeat that already looks stale on the first look is read again before it is taken', async () => {
  const { dir, cleanup } = await tempDir();
  const start = 1_000_000_000;
  let wall = start;
  let mono = 0;
  let first = true;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: start, host: 'contenedor-a', heartbeatAt: start - 200_000 }));
    const r = await acquireLockWaiting(dir, 8790, async () => false, {
      host: 'contenedor-b', now: () => wall, clock: () => mono, capMs: WAIT_OTHER_HOST_MS, pollMs: 5_000,
      sleep: async (ms) => {
        wall += ms; mono += ms;
        // The other clock is far behind, but its heartbeat did change since the first look.
        if (first) { first = false; await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: start, host: 'contenedor-a', heartbeatAt: start - 100_000 })); }
      },
    });
    assert.ok(r.ok, 'after a full beat it did not change again: taken');
    assert.equal(r.ok && r.tookFrom?.host, 'contenedor-a');
    assert.equal(mono, 20_000, 'one beat plus one poll, never the first stale look');
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});

test('a lock that cannot be read is not a loss: it is tried again', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await acquireLock(dir, 8790, async () => true);
    assert.ok(a.ok);
    const lock = join(dir, 'battuta.lock');
    await rm(lock);
    await mkdir(lock);
    let lost = false;
    void a.lost.then(() => { lost = true; });
    await a.beat();
    await a.beat();
    assert.equal(lost, false, 'EISDIR is not a lost lock');
    await rm(lock, { recursive: true, force: true });
    await a.release();
  } finally { await cleanup(); }
});

test('an older machine’s lock, with no heartbeat at all, waits its starting grace and then is taken', async () => {
  const { dir, cleanup } = await tempDir();
  const start = 1_000_000_000;
  let wall = start;
  let mono = 0;
  try {
    await writeFile(join(dir, 'battuta.lock'), JSON.stringify({ pid: 4242, port: 1, startedAt: wall, host: 'contenedor-a' }));
    const r = await acquireLockWaiting(dir, 8790, async () => false, {
      host: 'contenedor-b', now: () => wall, clock: () => mono, capMs: WAIT_OTHER_HOST_MS, pollMs: 5_000,
      sleep: async (ms) => { wall += ms; mono += ms; },
    });
    assert.ok(r.ok, 'an old lock without a heartbeat is not left forever');
    assert.equal(r.ok && r.tookFrom?.host, 'contenedor-a');
    if (r.ok) await r.release();
  } finally { await cleanup(); }
});
