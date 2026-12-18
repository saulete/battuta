import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rename, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Deliverables, RECORDS_DIR } from '../src/core/deliverables.ts';
import { DeliverableTracker } from '../src/core/deliverable-tracking.ts';
import { tempDir } from './helpers.ts';

/**
 * The automatic versions expire with Historial's rule: older than its days, never
 * a shown version, never the newest of its path; through the trash, and a copy only when no other row
 * uses it.
 */

const NOON = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;
const DAY = 86_400_000;

/** A trash that moves files into `trash/<id>/` and gives them back, one entry per call. */
function fakeTrash(dir: string) {
  const entries = new Map<string, { from: string; to: string }[]>();
  let n = 0;
  return {
    entries,
    toTrashAll: async (abs: string[]) => {
      const id = `t${++n}`;
      await mkdir(join(dir, id), { recursive: true });
      const moved = [];
      for (const [i, a] of abs.entries()) { const to = join(dir, id, `${i}-${basename(a)}`); await rename(a, to); moved.push({ from: a, to }); }
      entries.set(id, moved);
      return id;
    },
    restore: async (id: string) => { for (const m of entries.get(id) ?? []) { await mkdir(join(m.from, '..'), { recursive: true }); await rename(m.to, m.from); } entries.delete(id); },
  };
}

async function world(o: { autoMax?: number } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const trash = fakeTrash(join(t.dir, 'trash'));
  const d = new Deliverables({ home, now: () => now, toTrashAll: (abs) => trash.toTrashAll(abs), ...o });
  await d.load();
  const tracker = new DeliverableTracker({ deliverables: d, on: () => true, days: () => 90, cloudRoots: () => [], multiUser: false, check: async () => {}, isWorktree: () => false, now: () => now });
  const write = async (file: string, content: string) => { await writeFile(file, content); await utimes(file, new Date(now - MIN), new Date(now - MIN)); };
  const file = join(proj, 'informe.md');
  const show = async (content: string, sessionId = 's1') => { await write(file, content); return (await d.keep({ path: file, sessionId, cwd: proj, projectPath: proj, caption: 'el informe' })).record; };
  /** A change kept automatically at the end of a turn of `s1`. */
  const change = async (content: string) => {
    now += 10 * MIN;
    await write(file, content);
    await tracker.afterTurn({ sessionId: 's1', projectPath: proj, changed: [file], span: [now - 5 * MIN, now], alone: true });
    return d.marked().find((r) => r.path === file)!;
  };
  return { ...t, home, proj, d, trash, file, write, show, change, tick: (ms: number) => { now += ms; } };
}

test('an automatic version older than Historial\'s days goes to the trash; the shown ones and the newest stay', async () => {
  const w = await world();
  try {
    const shown = await w.show('uno');
    const old = await w.change('dos');
    assert.equal(old.auto, true);
    const newest = await w.change('tres');
    w.tick(91 * DAY);
    const r = await w.d.expireAuto({ days: 90 });
    assert.equal(r.expired, 1);
    assert.deepEqual(w.d.marked().map((x) => x.id), [newest.id, shown.id], 'the newest is never expired, even automatic');
    assert.equal(w.trash.entries.size, 1);
    // «Restaurar» brings it back, its record too.
    const [id] = [...w.trash.entries.keys()];
    await w.trash.restore(id!);
    await w.d.restored(id!);
    assert.ok(w.d.marked().some((x) => x.id === old.id));
    assert.ok((await readdir(join(w.home, 'deliverables', RECORDS_DIR, 'proyecto'))).includes(`${old.copy!.sha256}.json`));
  } finally { await w.cleanup(); }
});

test('never a shown version: old ones, those kept by «Actualizar», and an automatic one shown by a session afterwards', async () => {
  const w = await world();
  try {
    await w.show('uno');
    // Captured, then the session shows that same content: it is shown now.
    const captured = await w.change('dos');
    await w.d.keep({ path: w.file, sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'otra vez' });
    // Captured, then «Actualizar» finds it up to date: the person asked for it, it is shown now.
    const again = await w.change('tres');
    w.tick(MIN);
    await utimes(w.file, new Date(NOON + DAY), new Date(NOON + DAY));
    assert.equal((await w.d.refresh(again.id))?.kept, 'same');
    await w.change('cuatro');
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    const left = w.d.marked();
    assert.ok(left.some((r) => r.copy?.sha256 === captured.copy!.sha256 && !r.auto), 'the content shown by the session stays');
    assert.ok(left.some((r) => r.id === again.id && !r.auto), '«Actualizar» made it shown: it stays');
    assert.equal(left.filter((r) => r.auto).length, 1, 'only the newest automatic one');
  } finally { await w.cleanup(); }
});

test('a copy another row uses never moves: the row leaves, written first to the file of removed rows', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const auto = await w.change('dos');
    // Another document shown with that same content: one file for both.
    await writeFile(join(w.proj, 'copia.md'), 'dos');
    await w.d.keep({ path: join(w.proj, 'copia.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' });
    await w.change('tres');
    w.tick(91 * DAY);
    assert.equal((await w.d.expireAuto({ days: 90 })).expired, 1);
    assert.equal(w.trash.entries.size, 0, 'nothing to the trash');
    assert.ok(!w.d.marked().some((r) => r.id === auto.id));
    assert.match(await readFile(join(w.home, 'deliverables-pruned.jsonl'), 'utf8'), new RegExp(auto.id));
  } finally { await w.cleanup(); }
});

test('not before Historial\'s days, at most so many in one pass, and the ceiling of the person frees up', async () => {
  const w = await world({ autoMax: 3 });
  try {
    await w.show('uno');
    for (const c of ['a', 'b', 'c']) await w.change(c);
    assert.equal((await w.change('d')).auto && w.d.marked().filter((r) => r.auto).length, 3, 'at the ceiling');
    w.tick(89 * DAY);
    assert.equal((await w.d.expireAuto({ days: 90 })).expired, 0);
    w.tick(2 * DAY);
    assert.equal((await w.d.expireAuto({ days: 90, max: 1 })).expired, 1, 'a clock that jumps ahead expires little at a time');
    assert.equal((await w.d.expireAuto({ days: 90 })).expired, 1);
    assert.equal(w.d.marked().filter((r) => r.auto).length, 1);
    assert.equal((await w.change('e')).auto, true, 'the ceiling freed up');
  } finally { await w.cleanup(); }
});

test('Te toca: the state of an expired content goes only when no other row uses it', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const a = await w.change('dos');
    assert.equal(w.d.stateOf(a), 'new');
    await w.change('tres');
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { states: Record<string, unknown> };
    assert.equal(raw.states[a.copy!.sha256], undefined);
  } finally { await w.cleanup(); }
});

// --- From the review ---

test('«Restaurar» of an expired version sticks: kept for good, never expired again by the next pass', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const old = await w.change('dos');
    await w.change('tres');
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    const [id] = [...w.trash.entries.keys()];
    await w.trash.restore(id!);
    await w.d.restored(id!);
    const back = w.d.marked().find((r) => r.id === old.id)!;
    assert.equal(back.auto, undefined, 'the person chose to keep it: shown now');
    assert.equal((await w.d.expireAuto({ days: 90 })).expired, 0);
  } finally { await w.cleanup(); }
});

test('a copy no longer on disk never makes a row immortal: the row leaves, written down first', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const old = await w.change('dos');
    await w.change('tres');
    const { rm } = await import('node:fs/promises');
    await rm(w.d.copyPath(old)!);
    w.tick(91 * DAY);
    assert.equal((await w.d.expireAuto({ days: 90 })).expired, 1);
    assert.ok(!w.d.marked().some((r) => r.id === old.id));
    assert.equal(w.trash.entries.size, 0);
  } finally { await w.cleanup(); }
});

test('a version expired never comes back from the trash because a session shows that content again', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.change('dos');
    await w.change('tres');
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    const entries = w.trash.entries.size;
    await w.show('dos');
    assert.equal(w.trash.entries.size, entries, 'the entry stays in the trash; a new copy is made');
    assert.equal(await readFile(w.d.copyPath(w.d.marked()[0]!)!, 'utf8'), 'dos');
  } finally { await w.cleanup(); }
});

test('days are clamped as Historial clamps them: a 0 by hand never expires every automatic version at once', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.change('dos');
    await w.change('tres');
    w.tick(2 * 60 * 60_000);
    assert.equal((await w.d.expireAuto({ days: 0 })).expired, 0, 'one day at least');
  } finally { await w.cleanup(); }
});

test('a record put back from the trash merges with one written meanwhile, never overwrites it', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const old = await w.change('dos');
    await w.change('tres');
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    // The same content kept again (by another path), with a record of its own.
    await writeFile(join(w.proj, 'otra.md'), 'dos');
    await w.d.keep({ path: join(w.proj, 'otra.md'), sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: '' });
    const [id] = [...w.trash.entries.keys()];
    await w.trash.restore(id!).catch(() => undefined);
    await w.d.restored(id!);
    const rec = JSON.parse(await readFile(join(w.home, 'deliverables', RECORDS_DIR, 'proyecto', `${old.copy!.sha256}.json`), 'utf8')) as { entries: { sessionId: string }[] };
    assert.ok(rec.entries.some((e) => e.sessionId === 's2'), 'the newer entry stays');
  } finally { await w.cleanup(); }
});

test('an automatic row with a copy this version does not use is never expired (a later version\'s data)', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.change('dos');
    await w.change('tres');
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { items: { id: string; auto?: boolean; copy?: { file: string; sha256: string } }[] };
    const odd = raw.items.find((r, n) => r.auto && n > 0)!;
    odd.copy = { file: 'proyecto/otra forma.md', sha256: odd.copy!.sha256 };
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify(raw));
    await w.d.load();
    w.tick(91 * DAY);
    await w.d.expireAuto({ days: 90 });
    assert.ok(w.d.marked().some((r) => r.id === odd.id));
  } finally { await w.cleanup(); }
});
