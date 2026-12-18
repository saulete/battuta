import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The cap across real processes: more Battuta processes than places, asking at once or
 * one after another; never more than the cap inside, every one gets in, in order of arrival; one that
 * dies holding a place frees it for those waiting.
 */
const CHILD = join(import.meta.dirname, 'fixtures', 'slot-child.ts');

function child(dir: string, owner: string, per: number, total: number, hold: number | 'gate', log: string, name: string): ChildProcess {
  return spawn(process.execPath, [CHILD, dir, owner, String(per), String(total), String(hold), log, name], { stdio: 'ignore' });
}
const exited = (c: ChildProcess) => new Promise<void>((r) => { if (c.exitCode !== null || c.signalCode !== null) r(); else c.once('exit', () => r()); });

async function lines(log: string): Promise<string[][]> {
  return (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => l.split(' '));
}
function maxInside(rows: string[][]): number {
  let now = 0;
  let most = 0;
  for (const [what] of rows) { if (what === 'wait') continue; now += what === 'in' ? 1 : -1; most = Math.max(most, now); }
  return most;
}

for (const [n, cap] of [[7, 6], [9, 6], [7, 2]] as const) {
  test(`${n} processes at once, a cap of ${cap} on the server: never more than ${cap} inside, every one gets in`, { timeout: 120_000 }, async () => {
    const { dir, cleanup } = await tempDir();
    const log = join(dir, 'log');
    await writeFile(log, '');
    try {
      // Each one holds its place until the gate opens, and the gate opens once every one has arrived
      // and the cap is full: starting nine processes on a slow machine (Windows, two test files at
      // once) took longer than any fixed hold, and the first let its place go before the last came.
      const kids = Array.from({ length: n }, (_, i) => child(join(dir, 'slots'), `person-${i}`, 9, cap, 'gate', log, `p${i}`));
      await until(async () => {
        const rows = await lines(log);
        return new Set(rows.map(([, name]) => name)).size === n && rows.filter(([w]) => w === 'in').length >= cap;
      }, `all ${n} arrived and ${cap} inside`);
      await writeFile(`${log}.go`, '');
      await Promise.all(kids.map(exited));
      const rows = await lines(log);
      assert.equal(rows.filter(([w]) => w === 'in').length, n, 'every one got in');
      assert.ok(maxInside(rows) <= cap, `at most ${cap} inside at once (saw ${maxInside(rows)})`);
      assert.equal(maxInside(rows), cap, 'and the cap is used');
    } finally { await cleanup(); }
  });
}

test('one after another: they get in in order of arrival', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const log = join(dir, 'log');
  await writeFile(log, '');
  try {
    const kids: ChildProcess[] = [];
    // The first holds the only place; the rest arrive one after another and wait in line. Each is
    // started once the one before is in the queue (a process takes longer than a fixed
    // pause to start on a busy machine, and would arrive out of turn).
    const logged = async (what: string, name: string) => (await lines(log)).some(([w, n]) => w === what && n === name);
    for (let i = 0; i < 5; i++) {
      kids.push(child(join(dir, 'slots'), `person-${i}`, 9, 1, i === 0 ? 3000 : 200, log, `p${i}`));
      // In the queue, or already in (the one before let its place go first): arrived either way.
      await until(async () => (await logged('wait', `p${i}`)) || logged('in', `p${i}`), `p${i} in the queue`, 60_000);
    }
    await Promise.all(kids.map(exited));
    const order = (await lines(log)).filter(([w]) => w === 'in').map(([, name]) => name);
    assert.deepEqual(order, ['p0', 'p1', 'p2', 'p3', 'p4']);
  } finally { await cleanup(); }
});

test('one that dies holding a place frees it for those waiting', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const log = join(dir, 'log');
  await writeFile(log, '');
  try {
    const logged = async (what: string, name: string) => (await lines(log)).some(([w, n]) => w === what && n === name);
    const holder = child(join(dir, 'slots'), 'ana', 9, 1, -1, log, 'holder');
    await until(() => logged('in', 'holder'), 'the holder in', 60_000);
    const w1 = child(join(dir, 'slots'), 'bea', 9, 1, 100, log, 'w1');
    await until(() => logged('wait', 'w1'), 'w1 in the queue', 60_000);
    const waiters = [w1, child(join(dir, 'slots'), 'cris', 9, 1, 100, log, 'w2')];
    await until(() => logged('wait', 'w2'), 'w2 in the queue', 60_000);
    // Both in the queue: given a few of their looks (50 ms each, and 120 ms to confirm), nobody gets in
    // while the holder lives. A pause to see that something does not happen cannot fail on a busy machine.
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual((await lines(log)).filter(([w]) => w !== 'wait').map(([w, name]) => `${w} ${name}`), ['in holder'], 'they wait');
    holder.kill('SIGKILL');
    await Promise.all(waiters.map(exited));
    assert.deepEqual((await lines(log)).filter(([w]) => w === 'in').map(([, name]) => name), ['holder', 'w1', 'w2']);
  } finally { await cleanup(); }
});
