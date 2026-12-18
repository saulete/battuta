import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, posix, win32 } from 'node:path';
import { z } from 'zod';
import { COPIES_SINCE, Deliverables, GONE_WAIT_MS, PRUNED_FILE, PRUNED_MAX_BYTES, type DeliverableRecord } from '../src/core/deliverables.ts';
import { appendLinesCapped } from '../src/system/store.ts';
import type { ProbeFs } from '../src/system/deliverable-files.ts';
import { tempDir } from './helpers.ts';

/**
 * Dead rows: a row without a copy whose original is gone leaves the register, by one rule.
 * One test per condition of that rule, and the limits of the pass that applies it.
 */

const DAY = 24 * 60 * 60_000;
/** Before copies existed: an old row. */
const OLD = COPIES_SINCE - 30 * DAY;
/** After copies existed: a new row. */
const NEW = COPIES_SINCE + DAY;
const SHA = 'a'.repeat(64);

type Row = Partial<DeliverableRecord> & { id: string; path: string; projectPath: string };
const row = (r: Row): DeliverableRecord => ({ sessionId: 's1', cwd: r.projectPath, at: OLD, caption: 'una frase', ...r });

async function world(o: { now?: () => number; probe?: ProbeFs; probeTimeoutMs?: number; platform?: NodeJS.Platform; publish?: (type: string, data: unknown) => void; writeLines?: (file: string, lines: string[], max: number) => Promise<void> } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(proj, { recursive: true });
  await writeFile(join(proj, 'README.md'), 'algo');
  let clock = o.now ?? (() => COPIES_SINCE + 60 * DAY);
  const write = async (items: unknown[], extra: Record<string, unknown> = {}) => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'deliverables.json'), JSON.stringify({ version: 1, items, ...extra }));
  };
  const open = async () => {
    const d = new Deliverables({ home, now: () => clock(), probe: o.probe, probeTimeoutMs: o.probeTimeoutMs, platform: o.platform, publish: o.publish, writeLines: o.writeLines });
    await d.load();
    return d;
  };
  const stored = async () => JSON.parse(await readFile(join(home, 'deliverables.json'), 'utf8')) as { items: (DeliverableRecord & { goneSince?: number })[] };
  const ids = async () => (await stored()).items.map((r) => r.id).sort();
  return { ...t, home, proj, write, open, stored, ids, setNow: (f: () => number) => { clock = f; } };
}

// --- The rule, one condition at a time ---

test('an old row without a copy, its project there, its file gone: removed on the first pass', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'old', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    const d = await w.open();
    const r = await d.pruneDead();
    assert.equal(r.removed, 1);
    assert.deepEqual(await w.ids(), []);
    assert.equal(d.marked().length, 0);
  } finally { await w.cleanup(); }
});

test('a row with a copy stays, even with its original gone', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'kept', path: join(w.proj, 'gone.md'), projectPath: w.proj, copy: { file: 'proyecto/2026-11-13 gone.md', sha256: SHA } })], { folders: { [w.proj]: 'proyecto' } });
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['kept']);
  } finally { await w.cleanup(); }
});

test('a row in the trash (removed) stays', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'trash', path: join(w.proj, 'gone.md'), projectPath: w.proj, removed: { at: OLD, trashId: 't1' } })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['trash']);
  } finally { await w.cleanup(); }
});

test('a row whose stored copy load() does not use (a name Battuta never gives) stays, and its copy stays in the file after a save', async () => {
  const w = await world();
  try {
    const odd = { file: 'proyecto/a mano.md', sha256: SHA };
    await w.write([
      row({ id: 'odd', path: join(w.proj, 'gone.md'), projectPath: w.proj, copy: odd }),
      row({ id: 'dead', path: join(w.proj, 'other.md'), projectPath: w.proj }),
    ]);
    const d = await w.open();
    assert.equal(d.marked().find((r) => r.id === 'odd')!.copy, undefined, 'not used in memory');
    assert.equal((await d.pruneDead()).removed, 1, 'the pass saved the register');
    const after = await w.stored();
    assert.deepEqual(after.items.map((r) => r.id), ['odd']);
    assert.deepEqual(after.items[0]!.copy, odd, 'written back as it was');
  } finally { await w.cleanup(); }
});

test('a project folder that is not there: the row stays (an unplugged disk, a volume not mounted)', async () => {
  const w = await world();
  try {
    const away = join(w.dir, 'unplugged', 'proyecto');
    await w.write([row({ id: 'away', path: join(away, 'x.md'), projectPath: away })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['away']);
  } finally { await w.cleanup(); }
});

test('an empty project folder: the row stays (a mount point with nothing mounted)', async () => {
  const w = await world();
  try {
    const empty = join(w.dir, 'empty');
    await mkdir(empty);
    await w.write([row({ id: 'e', path: join(empty, 'x.md'), projectPath: empty })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['e']);
  } finally { await w.cleanup(); }
});

test('a project folder that cannot be read: the row stays', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'no permissions to take away here' : false }, async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'locked', path: join(w.proj, 'x.md'), projectPath: w.proj })]);
    await chmod(w.proj, 0o000);
    const d = await w.open();
    try { assert.equal((await d.pruneDead()).removed, 0); } finally { await chmod(w.proj, 0o755); }
    assert.deepEqual(await w.ids(), ['locked']);
  } finally { await w.cleanup(); }
});

test('a file that is there: the row stays', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, 'here.md'), 'x');
    await w.write([row({ id: 'here', path: join(w.proj, 'here.md'), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['here']);
  } finally { await w.cleanup(); }
});

test('ENOTDIR (a folder of the path is now a file) counts as gone', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, 'docs'), 'now a file');
    await w.write([row({ id: 'nd', path: join(w.proj, 'docs', 'x.md'), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 1);
  } finally { await w.cleanup(); }
});

/** A probe over the real disk that answers `code` for the paths given. */
const failing = (code: string, paths: (p: string) => boolean): ProbeFs => ({
  lstat: async (p) => { if (paths(p)) throw Object.assign(new Error(code), { code }); return lstat(p); },
  readdir: (p) => readdir(p),
});

for (const code of ['EACCES', 'EPERM', 'EIO']) {
  test(`lstat failing with ${code} (no permission, a protected folder of macOS, a disk error) is not «gone»: the row stays`, async () => {
    const w = await world({ probe: failing(code, (p) => p.endsWith('x.md')) });
    try {
      await w.write([row({ id: code, path: join(w.proj, 'x.md'), projectPath: w.proj })]);
      const d = await w.open();
      assert.equal((await d.pruneDead()).removed, 0);
      assert.deepEqual(await w.ids(), [code]);
    } finally { await w.cleanup(); }
  });
}

test('an iCloud marker (.<name>.icloud) next to it: the file is in the cloud, the row stays', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, '.informe.md.icloud'), '');
    await w.write([row({ id: 'cloud', path: join(w.proj, 'informe.md'), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['cloud']);
  } finally { await w.cleanup(); }
});

/**
 * A disk that keeps the two forms of accents apart (as Linux does): only the names given are there,
 * under the project; the rest of the path is the real disk.
 */
const linuxLike = (only: () => string[]): ProbeFs => ({
  lstat: async (p) => {
    if (only().includes(p)) return lstat(dirname(p));
    if (p.normalize('NFC') !== p || p.normalize('NFD') !== p) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return lstat(p);
  },
  readdir: (p) => readdir(p),
});

for (const [stored, onDisk] of [['NFC', 'NFD'], ['NFD', 'NFC']] as const) {
  test(`the row says ${stored}, the disk has it in ${onDisk} (Linux keeps them apart): the row stays`, async () => {
    let there: string[] = [];
    const w = await world({ probe: linuxLike(() => there) });
    try {
      const name = 'análisis.md';
      there = [join(w.proj, name.normalize(onDisk))];
      await w.write([row({ id: 'acc', path: join(w.proj, name.normalize(stored)), projectPath: w.proj })]);
      const d = await w.open();
      assert.equal((await d.pruneDead()).removed, 0);
      assert.deepEqual(await w.ids(), ['acc']);
    } finally { await w.cleanup(); }
  });
}

test('the iCloud marker under the other form of the accents: the row stays', async () => {
  let there: string[] = [];
  const w = await world({ probe: linuxLike(() => there) });
  try {
    there = [join(w.proj, '.análisis.md.icloud'.normalize('NFD'))];
    await w.write([row({ id: 'acc', path: join(w.proj, 'análisis.md'.normalize('NFC')), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
  } finally { await w.cleanup(); }
});

test('with neither form of the accents there: removed', async () => {
  const w = await world({ probe: linuxLike(() => []) });
  try {
    await w.write([row({ id: 'acc', path: join(w.proj, 'análisis.md'.normalize('NFC')), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 1);
  } finally { await w.cleanup(); }
});

test('a new row (after copies, or not kept on purpose) waits 7 days with goneSince before it goes', async () => {
  let now = COPIES_SINCE + 60 * DAY;
  const w = await world({ now: () => now });
  try {
    await w.write([
      row({ id: 'newer', path: join(w.proj, 'a.md'), projectPath: w.proj, at: NEW }),
      row({ id: 'secret', path: join(w.proj, '.env'), projectPath: w.proj, notKept: 'secret' }),
    ]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0, 'first seen gone: only marked');
    const first = await w.stored();
    assert.deepEqual(first.items.map((r) => r.goneSince), [now, now]);
    const since = now;
    // A pass a day, as Battuta runs them.
    for (let day = 1; day <= 6; day++) {
      now = since + day * DAY;
      assert.equal((await d.pruneDead()).removed, 0, `day ${day}: still waiting`);
    }
    assert.deepEqual((await w.stored()).items.map((r) => r.goneSince), [since, since], 'the wait is not restarted');
    now = since + GONE_WAIT_MS;
    assert.equal((await d.pruneDead()).removed, 2, 'seven days: gone');
    assert.deepEqual(await w.ids(), []);
  } finally { await w.cleanup(); }
});

test('seven days are not enough alone: it must also be found gone by passes of three different days', async () => {
  let now = COPIES_SINCE + 60 * DAY;
  const w = await world({ now: () => now });
  try {
    await w.write([row({ id: 'n', path: join(w.proj, 'a.md'), projectPath: w.proj, at: NEW })]);
    const d = await w.open();
    await d.pruneDead();
    const since = now;
    now += GONE_WAIT_MS;
    assert.equal((await d.pruneDead()).removed, 0, 'two looks, a week apart (the laptop off): seven days, but only two days seen');
    assert.equal((await w.stored()).items[0]!.goneSince, since, 'the seven days are never started again');
    now += 60_000;
    assert.equal((await d.pruneDead()).removed, 0, 'a second pass the same day is not another day');
    now += DAY;
    assert.equal((await d.pruneDead()).removed, 1, 'a third day: gone');
  } finally { await w.cleanup(); }
});

test('Monday to Friday, off at the weekend: it leaves the week after, never held back by the weekend', async () => {
  const monday = COPIES_SINCE + 60 * DAY;
  let now = monday;
  const w = await world({ now: () => now });
  try {
    await w.write([row({ id: 'n', path: join(w.proj, 'a.md'), projectPath: w.proj, at: NEW })]);
    const d = await w.open();
    for (const day of [0, 1, 2, 3, 4]) { now = monday + day * DAY; assert.equal((await d.pruneDead()).removed, 0); }
    now = monday + 7 * DAY;
    assert.equal((await d.pruneDead()).removed, 1, 'the next Monday: seven days and five days seen');
  } finally { await w.cleanup(); }
});

test('an answer that is not sure, or a project not there, keeps goneSince as it was', async () => {
  let now = COPIES_SINCE + 60 * DAY;
  let fail = false;
  const w = await world({ now: () => now, probe: { lstat: async (p) => { if (fail && p.endsWith('a.md')) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return lstat(p); }, readdir: (p) => readdir(p) } });
  try {
    await w.write([row({ id: 'n', path: join(w.proj, 'a.md'), projectPath: w.proj, at: NEW })]);
    const d = await w.open();
    await d.pruneDead();
    const since = now;
    fail = true;
    now += DAY;
    await d.pruneDead();
    assert.deepEqual([(await w.stored()).items[0]!.goneSince], [since]);
  } finally { await w.cleanup(); }
});

test('a file that comes back clears goneSince; gone again, the wait starts over', async () => {
  let now = COPIES_SINCE + 60 * DAY;
  const w = await world({ now: () => now });
  try {
    const path = join(w.proj, 'branch.md');
    await w.write([row({ id: 'b', path, projectPath: w.proj, at: NEW })]);
    const d = await w.open();
    await d.pruneDead();
    assert.equal((await w.stored()).items[0]!.goneSince, now);
    await writeFile(path, 'back on this branch');
    now += 3 * DAY;
    await d.pruneDead();
    assert.equal((await w.stored()).items[0]!.goneSince, undefined, 'back: no longer waiting');
    await rm(path);
    now += DAY;
    await d.pruneDead();
    assert.equal((await w.stored()).items[0]!.goneSince, now, 'counted from now');
    now += DAY;
    assert.equal((await d.pruneDead()).removed, 0);
  } finally { await w.cleanup(); }
});

test('shown again while the disk is looked at (its time changed): not removed', async () => {
  let d: Deliverables | null = null;
  let proj = '';
  const probe: ProbeFs = {
    lstat: async (p) => {
      if (p === join(proj, 'x.md') && d) {
        const me = d; d = null;
        await me.mark({ path: join(proj, 'x.md'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'otra vez' });
      }
      return lstat(p);
    },
    readdir: (p) => readdir(p),
  };
  const w = await world({ probe });
  try {
    proj = w.proj;
    await w.write([row({ id: 'x', path: join(w.proj, 'x.md'), projectPath: w.proj })]);
    d = await w.open();
    const keep = d;
    assert.equal((await keep.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['x']);
    assert.equal((await w.stored()).items[0]!.goneSince, undefined, 'the row shown again is not the one looked at: left alone');
  } finally { await w.cleanup(); }
});

test('a pass never touches a file: neither the originals nor the copies', async () => {
  const w = await world();
  try {
    await mkdir(join(w.home, 'deliverables', 'proyecto'), { recursive: true });
    await writeFile(join(w.home, 'deliverables', 'proyecto', '2026-11-13 a.md'), 'copia');
    await writeFile(join(w.proj, 'here.md'), 'x');
    await w.write([
      row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj }),
      row({ id: 'here', path: join(w.proj, 'here.md'), projectPath: w.proj }),
    ]);
    const tree = async () => {
      const out: string[] = [];
      const walk = async (dir: string) => {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          const p = join(dir, e.name);
          if (e.isDirectory()) await walk(p);
          else out.push(`${p}:${(await stat(p)).mtimeMs}`);
        }
      };
      await walk(w.proj);
      await walk(join(w.home, 'deliverables'));
      return out.sort();
    };
    const before = await tree();
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 1);
    assert.deepEqual(await tree(), before);
  } finally { await w.cleanup(); }
});

test('the tray is told (deliverables) only when a pass changed something', async () => {
  const told: unknown[] = [];
  const w = await world({ publish: (type) => told.push(type) });
  try {
    await writeFile(join(w.proj, 'here.md'), 'x');
    await w.write([row({ id: 'here', path: join(w.proj, 'here.md'), projectPath: w.proj })]);
    const d = await w.open();
    await d.pruneDead();
    assert.deepEqual(told, []);
    await w.write([row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    const d2 = await w.open();
    await d2.pruneDead();
    assert.deepEqual(told, ['deliverables']);
  } finally { await w.cleanup(); }
});

// --- What is removed can be brought back ---

test('every row removed is written whole, with the date, to deliverables-pruned.jsonl first', async () => {
  const now = COPIES_SINCE + 60 * DAY;
  const w = await world({ now: () => now });
  try {
    const dead = row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj, routineId: 'r1', caption: 'El informe' });
    await w.write([dead]);
    const d = await w.open();
    await d.pruneDead();
    const lines = (await readFile(join(w.home, PRUNED_FILE), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, [{ at: now, row: dead }]);
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(w.home, PRUNED_FILE))).mode & 0o777, (await stat(join(w.home, 'deliverables.json'))).mode & 0o777, 'the same permissions as the register');
    }
  } finally { await w.cleanup(); }
});

test('if deliverables-pruned.jsonl cannot be written, nothing is removed', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    await mkdir(join(w.home, PRUNED_FILE));
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['dead']);
  } finally { await w.cleanup(); }
});

test('deliverables-pruned.jsonl keeps under its cap by dropping its oldest lines, never the ones of this pass', async () => {
  const w = await world();
  try {
    const filler = `${JSON.stringify({ at: 1, row: { id: 'old-line', caption: 'x'.repeat(1000) } })}\n`.repeat(Math.ceil(PRUNED_MAX_BYTES / 1000));
    await mkdir(w.home, { recursive: true });
    await writeFile(join(w.home, PRUNED_FILE), filler);
    await w.write([row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    const d = await w.open();
    await d.pruneDead();
    const text = await readFile(join(w.home, PRUNED_FILE), 'utf8');
    assert.ok(Buffer.byteLength(text) <= PRUNED_MAX_BYTES);
    const last = JSON.parse(text.trim().split('\n').pop()!) as { row: { id: string } };
    assert.equal(last.row.id, 'dead');
  } finally { await w.cleanup(); }
});

test('each pass says in Battuta\'s log how many rows it removed', async (t) => {
  const said: string[] = [];
  t.mock.method(console, 'log', (s: string) => { said.push(s); });
  const w = await world();
  try {
    await w.write([row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    const d = await w.open();
    await d.pruneDead();
    assert.ok(said.some((s) => /deliverables: 1 dead row/.test(s)), said.join('\n'));
  } finally { await w.cleanup(); }
});

// --- A path outside its project: its own volume check ---

/** A disk made of known paths: each with its device number, an error code, 'link' (a symlink) or 'hang'. */
function disk(table: Record<string, number | string>): ProbeFs & { calls: string[]; pending: () => number } {
  const calls: string[] = [];
  let waiting = 0;
  const answer = <T>(p: string, ok: (dev: number) => T): Promise<T> => {
    calls.push(p);
    const x = table[p];
    if (x === 'hang') { waiting++; return new Promise<T>(() => {}); }
    if (x === 'link') return Promise.resolve(ok(-1));
    if (x === undefined) return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    if (typeof x === 'string') return Promise.reject(Object.assign(new Error(x), { code: x }));
    return Promise.resolve(ok(x));
  };
  return {
    calls, pending: () => waiting,
    lstat: (p) => answer(p, (dev) => ({ dev: Math.max(dev, 1), isSymbolicLink: () => dev === -1 })),
    readdir: (p) => answer(p, () => Object.keys(table).filter((k) => k !== p && (posix.dirname(k) === p || win32.dirname(k) === p))),
  };
}

const PROJ = '/home/ana/proyecto';
const base = { [PROJ]: 1, [`${PROJ}/README.md`]: 1, '/home/ana': 1, '/home': 1, '/': 1 };

async function outside(table: Record<string, number | string>, path: string, platform: NodeJS.Platform = 'linux', projectPath = PROJ) {
  const w = await world({ probe: disk(table), platform });
  try {
    await w.write([row({ id: 'out', path, projectPath })]);
    const d = await w.open();
    return (await d.pruneDead()).removed;
  } finally { await w.cleanup(); }
}

test('outside its project, its first existing folder is /Volumes (the volume is not mounted): the row stays', async () => {
  assert.equal(await outside({ ...base, '/Volumes': 1 }, '/Volumes/Disco/wt/x.md'), 0);
});

test('outside its project, its first existing folder is a mounted volume (/mnt/x, /media/x, /run/media/ana/x): the row stays', async () => {
  assert.equal(await outside({ ...base, '/mnt': 1, '/mnt/red': 2 }, '/mnt/red/wt/x.md'), 0);
  assert.equal(await outside({ ...base, '/media': 1, '/media/usb': 3 }, '/media/usb/wt/x.md'), 0);
  assert.equal(await outside({ ...base, '/run': 1, '/run/media': 1, '/run/media/ana': 1 }, '/run/media/ana/USB/x.md'), 0);
  assert.equal(await outside({ ...base, '/run': 1, '/run/media': 1, '/run/media/ana': 1, '/run/media/ana/USB': 4 }, '/run/media/ana/USB/wt/x.md'), 0);
});

test('outside its project, its first existing folder is a mount point elsewhere (another device than its parent): the row stays', async () => {
  assert.equal(await outside({ ...base, '/srv': 1, '/srv/datos': 9 }, '/srv/datos/wt/x.md'), 0);
});

test('outside its project, on the same device as its parent: removed', async () => {
  assert.equal(await outside({ ...base, '/home/ana/wts': 1, '/home/ana/wts/otro': 1 }, '/home/ana/wts/old/x.md'), 1);
});

test('outside its project, a folder on the way that cannot be told (an error): the row stays', async () => {
  assert.equal(await outside({ ...base, '/home/ana/wts': 'EACCES' }, '/home/ana/wts/old/x.md'), 0);
});

test('on Windows, outside its project: removed only while the root of its drive is there', async () => {
  const win = { 'C:\\proyecto': 1, 'C:\\proyecto\\README.md': 1, 'C:\\': 1 };
  assert.equal(await outside({ ...win }, 'E:\\wt\\x.md', 'win32', 'C:\\proyecto'), 0, 'E: not there');
  assert.equal(await outside({ ...win, 'E:\\': 2, 'E:\\otro': 2 }, 'E:\\wt\\x.md', 'win32', 'C:\\proyecto'), 1, 'E: there');
});

// --- A disk that hangs ---

test('one lstat that hangs abandons that project for the day; the other projects go on', async () => {
  const fs = disk({
    ...base, '/home/ana/a': 1, '/home/ana/a/f': 1, '/home/ana/a/1.md': 'hang',
    '/home/ana/b': 1, '/home/ana/b/f': 1,
  });
  const w = await world({ probe: fs, probeTimeoutMs: 20 });
  try {
    await w.write([
      row({ id: 'a1', path: '/home/ana/a/1.md', projectPath: '/home/ana/a', at: OLD + 3 }),
      row({ id: 'a2', path: '/home/ana/a/2.md', projectPath: '/home/ana/a', at: OLD + 2 }),
      row({ id: 'b1', path: '/home/ana/b/1.md', projectPath: '/home/ana/b', at: OLD + 1 }),
    ]);
    const d = await w.open();
    const r = await d.pruneDead();
    assert.equal(r.removed, 1, 'b1 only');
    assert.deepEqual(await w.ids(), ['a1', 'a2']);
    assert.ok(!fs.calls.includes('/home/ana/a/2.md'), 'nothing more asked in that project');
  } finally { await w.cleanup(); }
});

test('three projects on a dead network share: never more than two calls left without an answer, and the pass ends', async () => {
  const table: Record<string, number | string> = { ...base };
  for (const p of ['x', 'y', 'z']) table[`/net/${p}`] = 'hang';
  const fs = disk(table);
  const w = await world({ probe: fs, probeTimeoutMs: 20 });
  try {
    await w.write(['x', 'y', 'z'].map((p, i) => row({ id: p, path: `/net/${p}/a.md`, projectPath: `/net/${p}`, at: OLD + i })));
    const d = await w.open();
    const r = await d.pruneDead();
    assert.equal(r.removed, 0);
    assert.equal(r.abandoned, true);
    assert.ok(fs.pending() <= 2, `pending: ${fs.pending()}`);
    assert.deepEqual(await w.ids(), ['x', 'y', 'z']);
  } finally { await w.cleanup(); }
});

// --- Older versions read the register ---

/**
 * The register's schema in v0.2.1, the last published version, copied as it is there
 * (`src/core/deliverables.ts`), and checked against the tag when git has it.
 */
const V021 = `const RecordSchema = z.object({
  id: z.string().min(1).max(80),
  /** Absolute, spelt from the folder show_file found it in (the session's or its project's). */
  path: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(80),
  /** The session's folder and its project when it was shown: «Pedir un cambio» opens there if the session is gone. */
  cwd: z.string().min(1).max(4096),
  projectPath: z.string().min(1).max(4096),
  /** The routine, when the session was one of its runs. */
  routineId: z.string().max(80).optional(),
  at: z.number(),
  caption: z.string().max(300),
});
export type DeliverableRecord = z.infer<typeof RecordSchema>;
const StoreSchema = z.object({ version: z.literal(1), items: z.array(RecordSchema) });`;
const V021Record = z.object({
  id: z.string().min(1).max(80),
  path: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(80),
  cwd: z.string().min(1).max(4096),
  projectPath: z.string().min(1).max(4096),
  routineId: z.string().max(80).optional(),
  at: z.number(),
  caption: z.string().max(300),
});
const V021Store = z.object({ version: z.literal(1), items: z.array(V021Record) });

test('the schema of v0.2.1 used here is the one published', (t) => {
  let published: string;
  try { published = execFileSync('git', ['show', 'v0.2.1:src/core/deliverables.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { t.skip('the tag v0.2.1 is not in this clone'); return; }
  assert.ok(published.includes(V021), 'the copy above matches the tag');
});

test('v0.2.1 reads a register with goneSince and a copy it does not know, without losing a row', async () => {
  const now = COPIES_SINCE + 60 * DAY;
  const w = await world({ now: () => now });
  try {
    await w.write([
      row({ id: 'waiting', path: join(w.proj, 'a.md'), projectPath: w.proj, at: NEW }),
      row({ id: 'odd', path: join(w.proj, 'b.md'), projectPath: w.proj, copy: { file: 'proyecto/a mano.md', sha256: SHA } }),
      row({ id: 'here', path: join(w.proj, 'README.md'), projectPath: w.proj }),
    ]);
    const d = await w.open();
    await d.pruneDead();
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as unknown;
    const old = V021Store.safeParse(raw);
    assert.ok(old.success, old.success ? '' : old.error.message);
    assert.deepEqual(old.data.items.map((r) => r.id).sort(), ['here', 'odd', 'waiting']);
  } finally { await w.cleanup(); }
});

// --- From the review: races, disks that go, links, empty mount points, threads across passes ---

test('a row shown again while the removed rows are being written is never lost nor removed', async () => {
  let d: Deliverables | null = null;
  let proj = '';
  const w = await world({
    writeLines: async (file, lines, max) => {
      // Entregables off: marked without the queue of copies, right in the middle of the pass.
      await d!.mark({ path: join(proj, 'gone.md'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'otra vez' });
      await d!.mark({ path: join(proj, 'nuevo.md'), sessionId: 's2', cwd: proj, projectPath: proj, caption: 'nuevo' });
      await appendLinesCapped(file, lines, max);
    },
  });
  try {
    proj = w.proj;
    await w.write([row({ id: 'g', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0, 'shown again: no longer the row looked at');
    const after = await w.stored();
    assert.deepEqual(after.items.map((r) => r.caption).sort(), ['nuevo', 'otra vez']);
    assert.deepEqual(d.marked().map((r) => r.caption).sort(), ['nuevo', 'otra vez']);
  } finally { await w.cleanup(); }
});

test('Entregables off: a file shown goes through the queue (markQueued)', async () => {
  const w = await world();
  try {
    await w.write([]);
    const d = await w.open();
    const rec = await d.markQueued({ path: join(w.proj, 'a.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'x' });
    assert.equal(d.marked()[0]!.id, rec.id);
  } finally { await w.cleanup(); }
});

test('the project\'s disk goes during the pass (there before, not after): nothing of it is removed', async () => {
  let looks = 0;
  let proj = '';
  const w = await world({ probe: { lstat: (p) => lstat(p), readdir: async (p) => { if (p === proj && ++looks > 1) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return readdir(p); } } });
  try {
    proj = w.proj;
    await w.write([row({ id: 'a', path: join(w.proj, 'a.md'), projectPath: w.proj }), row({ id: 'b', path: join(w.proj, 'b.md'), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['a', 'b']);
  } finally { await w.cleanup(); }
});

test('a look that hangs after other rows of its project were seen gone: none of that project is removed', async () => {
  const fs = disk({ ...base, '/home/ana/a': 1, '/home/ana/a/f': 1, '/home/ana/a/2.md': 'hang' });
  const w = await world({ probe: fs, probeTimeoutMs: 20 });
  try {
    await w.write([
      row({ id: 'a1', path: '/home/ana/a/1.md', projectPath: '/home/ana/a', at: OLD + 2 }),
      row({ id: 'a2', path: '/home/ana/a/2.md', projectPath: '/home/ana/a', at: OLD + 1 }),
    ]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['a1', 'a2']);
  } finally { await w.cleanup(); }
});

test('outside its project, its nearest existing folder is a link (maybe to an unplugged disk): the row stays', async () => {
  assert.equal(await outside({ ...base, '/home/ana/wts': 'link' }, '/home/ana/wts/old/x.md'), 0);
});

test('inside its project, through a link that leads nowhere now: the row stays', { skip: process.platform === 'win32' ? 'links need a privilege on Windows' : false }, async () => {
  const w = await world();
  try {
    await symlink(join(w.dir, 'unplugged', 'docs'), join(w.proj, 'docs'));
    await w.write([row({ id: 'l', path: join(w.proj, 'docs', 'x.md'), projectPath: w.proj })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
    assert.deepEqual(await w.ids(), ['l']);
  } finally { await w.cleanup(); }
});

test('outside its project, its nearest existing folder is empty (an sshfs mount point with nothing mounted): the row stays', async () => {
  assert.equal(await outside({ ...base, '/home/ana/nas': 1 }, '/home/ana/nas/wt/x.md'), 0);
});

test('looks left unanswered carry over: with two still hanging, the next pass asks nothing', async () => {
  const table: Record<string, number | string> = { ...base };
  for (const p of ['x', 'y', 'z']) table[`/net/${p}`] = 'hang';
  const fs = disk(table);
  const w = await world({ probe: fs, probeTimeoutMs: 20 });
  try {
    await w.write(['x', 'y', 'z'].map((p, i) => row({ id: p, path: `/net/${p}/a.md`, projectPath: `/net/${p}`, at: OLD + i })));
    const d = await w.open();
    await d.pruneDead();
    const asked = fs.calls.length;
    const again = await d.pruneDead();
    assert.equal(again.abandoned, true);
    assert.equal(fs.calls.length, asked, 'nothing asked');
    assert.equal(fs.pending(), 2);
  } finally { await w.cleanup(); }
});

test('the disk is looked at outside the queue of copies: a show_file is not held by a slow look', async () => {
  let release: (() => void) | null = null;
  let proj = '';
  const w = await world({
    probeTimeoutMs: 5000,
    probe: {
      lstat: async (p) => { if (p === join(proj, 'slow.md')) await new Promise<void>((r) => { release = r; }); return lstat(p); },
      readdir: (p) => readdir(p),
    },
  });
  try {
    proj = w.proj;
    await w.write([row({ id: 's', path: join(w.proj, 'slow.md'), projectPath: w.proj })]);
    const d = await w.open();
    const pass = d.pruneDead();
    while (!release) await new Promise((r) => setTimeout(r, 5));
    await writeFile(join(w.proj, 'informe.md'), 'x');
    const kept = await d.keep({ path: join(w.proj, 'informe.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'x' });
    assert.equal(kept.kept, 'saved', 'kept while the pass still waits on the disk');
    (release as unknown as () => void)();
    await pass;
  } finally { await w.cleanup(); }
});

test('two passes at once: the second one does nothing', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj })]);
    const d = await w.open();
    const [a, b] = await Promise.all([d.pruneDead(), d.pruneDead()]);
    assert.deepEqual([a.removed, b.removed], [1, 0]);
    assert.equal((await readFile(join(w.home, PRUNED_FILE), 'utf8')).trim().split('\n').length, 1, 'written once');
  } finally { await w.cleanup(); }
});

test('one pass that alone is over the cap keeps all its rows in deliverables-pruned.jsonl', async () => {
  const w = await world();
  try {
    const long = `/${'d/'.repeat(1990)}`;
    const rows = Array.from({ length: 300 }, (_, i) => row({ id: `r${i}`, path: join(w.proj, `gone-${i}.md`), projectPath: w.proj, cwd: long, caption: 'c'.repeat(300) }));
    await w.write(rows);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 300);
    const text = await readFile(join(w.home, PRUNED_FILE), 'utf8');
    assert.ok(Buffer.byteLength(text) > PRUNED_MAX_BYTES, 'over the cap: this pass is never cut');
    assert.equal(text.trim().split('\n').length, 300);
  } finally { await w.cleanup(); }
});

test('Battuta\'s log: exactly one line per pass, also when nothing changed', async (t) => {
  const said: string[] = [];
  t.mock.method(console, 'log', (s: string) => { said.push(s); });
  const w = await world();
  try {
    await w.write([row({ id: 'here', path: join(w.proj, 'README.md'), projectPath: w.proj })]);
    const d = await w.open();
    await d.pruneDead();
    await d.pruneDead();
    assert.deepEqual(said.filter((s) => s.startsWith('deliverables:')), ['deliverables: 0 dead rows removed, 0 waiting', 'deliverables: 0 dead rows removed, 0 waiting']);
  } finally { await w.cleanup(); }
});

test('a register edited by hand with relative paths: never removed', async () => {
  const w = await world();
  try {
    await w.write([row({ id: 'rel', path: 'gone.md', projectPath: 'proyecto' })]);
    const d = await w.open();
    assert.equal((await d.pruneDead()).removed, 0);
  } finally { await w.cleanup(); }
});

test('a copy kept unused keeps the state of its content; a deleted row with one stays at start', async () => {
  const w = await world();
  try {
    const odd = { file: 'proyecto/a mano.md', sha256: SHA };
    await w.write([
      row({ id: 'odd', path: join(w.proj, 'a.md'), projectPath: w.proj, copy: odd }),
      row({ id: 'odd2', path: join(w.proj, 'b.md'), projectPath: w.proj, copy: { file: 'proyecto/otra a mano.md', sha256: 'b'.repeat(64) }, removed: { at: OLD, trashId: 'gone-from-trash' } }),
      row({ id: 'dead', path: join(w.proj, 'gone.md'), projectPath: w.proj }),
    ], { states: { [SHA]: { s: 'later', at: OLD } } });
    const d = await w.open();
    await d.settle(() => false);
    await d.pruneDead();
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { items: { id: string }[]; states: Record<string, unknown> };
    assert.deepEqual(raw.items.map((r) => r.id).sort(), ['odd', 'odd2']);
    assert.ok(raw.states[SHA], 'its «Para luego» kept');
  } finally { await w.cleanup(); }
});
