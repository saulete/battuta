import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * «El original ha cambiado»: a deliverable whose original changed since its copy says
 * so, from metadata only, and «Actualizar» keeps a new shown version; the same content only marks
 * until when it was checked. Nothing here deletes a copy.
 */

const NOON = Date.UTC(2026, 11, 1, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const file = join(proj, 'informe.md');
  const show = async (content: string, caption = 'El informe') => {
    await writeFile(file, content);
    // The file was written before it was shown, as a session does.
    await utimes(file, new Date(now - 60_000), new Date(now - 60_000));
    return (await d.keep({ path: file, sessionId: 's1', cwd: proj, projectPath: proj, caption })).record;
  };
  const input = (o: Partial<TrayInput> = {}): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [], generated: async () => [],
    sessions: [{ id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
    projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
    fileInfo: (abs) => fileInfo(abs), ...o,
  });
  const head = async (o: Partial<TrayInput> = {}) => (await tray(input(o), { group: true })).delivered[0]!;
  const later = async (content: string, at: number) => { await writeFile(file, content); await utimes(file, new Date(at), new Date(at)); };
  return { ...t, home, proj, d, file, show, input, head, later, tick: (ms: number) => { now += ms; }, now: () => now };
}

test('unchanged: same size and modified before it was shown, no notice', async () => {
  const w = await world();
  try {
    await w.show('uno');
    const row = await w.head();
    assert.equal(row.changed, undefined);
    assert.equal(row.canRefresh, undefined);
  } finally { await w.cleanup(); }
});

test('another size: changed, and it can be updated', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.later('uno y dos', NOON - 30_000);
    const row = await w.head();
    assert.equal(row.changed, true, 'the size tells, whatever the time');
    assert.equal(row.canRefresh, true);
  } finally { await w.cleanup(); }
});

test('the same size, modified after it was shown: changed', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.later('dos', NOON + 3_600_000);
    assert.equal((await w.head()).changed, true);
  } finally { await w.cleanup(); }
});

test('only the newest showing of a path says it, and only in Entregables or one row asked by id', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    w.tick(60_000);
    const second = await w.show('dos y tres');
    await w.later('cuatro, cinco y seis', w.now() + 60_000);
    const grouped = await w.head();
    assert.equal(grouped.changed, true);
    assert.equal(grouped.versions![0]!.changed, undefined, 'an earlier version never says it');
    assert.equal((await tray(w.input(), { id: second.id })).delivered[0]!.changed, true, 'opened by id');
    assert.equal((await tray(w.input(), { id: first.id })).delivered[0]!.changed, undefined, 'an earlier one opened by id, without group: its own row');
    const panel = await tray(w.input(), { projectPaths: [w.proj] });
    assert.ok(panel.delivered.every((r) => r.changed === undefined), 'the panels look at no original');
  } finally { await w.cleanup(); }
});

test('the original is never read: only its metadata is asked for', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.later('dos dos', NOON + 1);
    const asked: string[] = [];
    const row = await w.head({ fileInfo: async (abs) => { asked.push(abs); return fileInfo(abs); } });
    assert.equal(row.changed, true);
    assert.ok(asked.includes(w.file), 'its metadata');
    // The tray is given no way to read a file: realPath, isFile and fileInfo are all it has of the disk.
  } finally { await w.cleanup(); }
});

test('fileInfo does not follow a link, and gives up past its time limit', async (t) => {
  const w = await world();
  try {
    await writeFile(join(w.proj, 'real.md'), 'x');
    if (process.platform !== 'win32') {
      await symlink(join(w.proj, 'real.md'), join(w.proj, 'link.md'));
      assert.equal((await fileInfo(join(w.proj, 'link.md')))?.regular, false, 'a link is not a regular file');
    }
    assert.equal((await fileInfo(join(w.proj, 'real.md')))?.regular, true);
    assert.equal(await fileInfo(join(w.proj, 'none.md')), null);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const slow = fileInfo(join(w.proj, 'real.md'), 50, () => new Promise(() => {}));
    t.mock.timers.tick(50);
    assert.equal(await slow, null, 'not known in time: no notice');
  } finally { await w.cleanup(); }
});

test('an original that is now a link to a file in the project: still listed, but nothing said and nothing offered', { skip: process.platform === 'win32' ? 'links need a privilege on Windows' : false }, async () => {
  const w = await world();
  try {
    await w.show('uno');
    const { rm } = await import('node:fs/promises');
    await rm(w.file);
    await writeFile(join(w.proj, 'otro.md'), 'otro contenido más largo');
    await symlink(join(w.proj, 'otro.md'), w.file);
    const row = await w.head();
    assert.equal(row.kept, true, 'listed, opening its copy');
    assert.equal(row.changed, undefined, 'not a regular file: not a version to keep, so not said');
    assert.equal(row.canRefresh, undefined);
  } finally { await w.cleanup(); }
});

test('an emptied original is not a new version: nothing said', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.later('', NOON + 3_600_000);
    assert.equal((await w.head()).changed, undefined);
  } finally { await w.cleanup(); }
});

test('a file dated in the future (a clock ahead): after «Actualizar» with another content the notice goes at once', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    // The disk's clock a day ahead of Battuta's.
    await w.later('uno, dos y tres', NOON + 86_400_000);
    assert.equal((await w.head()).changed, true);
    const r = await w.d.refresh(first.id);
    assert.equal(r?.kept, 'saved');
    assert.equal(typeof r!.record.checkedMtime, 'number', 'the time the copy was made from');
    assert.equal((await w.head()).changed, undefined, 'compared with the file\'s own time, not with when it was shown');
  } finally { await w.cleanup(); }
});

test('a change of the same size within the same second it was shown is still told, by the file\'s own time', async () => {
  const w = await world();
  try {
    await w.show('uno');
    // Battuta's clock is behind the file's: the new time is later than the copy's, not than `at`.
    await w.later('dos', NOON - 30_000);
    assert.equal((await w.head()).changed, true);
  } finally { await w.cleanup(); }
});

test('«Actualizar» of a row that is no longer the newest of its path: stale, nothing copied', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    w.tick(60_000);
    await w.show('dos dos');
    await w.later('tres tres tres', w.now() + 60_000);
    const r = await w.d.refresh(first.id);
    assert.equal(r?.kept, 'stale');
    assert.equal(w.d.marked().length, 2, 'no new row');
  } finally { await w.cleanup(); }
});

test('«Actualizar» back to an earlier content: that version is the row again, said as a new version', async () => {
  const w = await world();
  try {
    await w.show('A');
    w.tick(60_000);
    const b = await w.show('BB');
    await w.later('A', w.now() + 60_000);
    const r = await w.d.refresh(b.id);
    assert.equal(r?.kept, 'saved');
    const row = await w.head();
    assert.equal(await readFile(w.d.copyPath(w.d.marked().find((x) => x.id === row.id)!)!, 'utf8'), 'A');
    assert.equal(row.changed, undefined);
  } finally { await w.cleanup(); }
});

test('the checks of show_file run in the queue, right before the copy: a refusal there copies nothing', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    await w.later('dos dos', NOON + 1);
    await assert.rejects(w.d.refresh(first.id, async () => { throw new Error('forbidden'); }), /forbidden/);
    assert.equal(w.d.marked().length, 1);
  } finally { await w.cleanup(); }
});

test('a look that does not answer in time: no notice', async () => {
  const w = await world();
  try {
    await w.show('uno');
    await w.later('dos dos', NOON + 1);
    assert.equal((await w.head({ fileInfo: async () => null })).changed, undefined);
  } finally { await w.cleanup(); }
});

// --- «Actualizar» ---

test('«Actualizar» keeps a new shown version: the earlier copy stays, the new one is the row and is not new', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    await w.d.act({ ids: [first.id] }, 'opened');
    await w.later('uno, dos', NOON + 1);
    w.tick(120_000);
    const r = await w.d.refresh(first.id);
    assert.equal(r?.kept, 'saved');
    assert.equal(r!.record.caption, 'El informe', 'its line goes with it');
    const copies = (await readdir(join(w.home, 'deliverables', 'proyecto'))).filter((n) => !n.startsWith('.')).sort();
    assert.equal(copies.length, 2, 'nothing deleted');
    const row = await w.head();
    assert.equal(row.id, r!.record.id);
    assert.equal(row.state, null, 'asked for by the person: not new in Te toca');
    assert.equal(row.changed, undefined);
    assert.deepEqual(row.versions!.map((v) => v.id), [first.id]);
    assert.equal(await readFile(w.d.copyPath(r!.record)!, 'utf8'), 'uno, dos');
  } finally { await w.cleanup(); }
});

test('the same content: «ya estaba al día», no new copy, and the notice goes until its time changes again', async () => {
  const w = await world();
  try {
    const first = await w.show('uno');
    // A branch switched back: same content, a newer time.
    await w.later('uno', NOON + 3_600_000);
    assert.equal((await w.head()).changed, true);
    const r = await w.d.refresh(first.id);
    assert.equal(r?.kept, 'same');
    assert.equal(w.d.marked().length, 1, 'no new row');
    assert.equal((await readdir(join(w.home, 'deliverables', 'proyecto'))).filter((n) => !n.startsWith('.')).length, 1, 'no new copy');
    assert.equal((await w.head()).changed, undefined, 'checked: no notice');
    // Kept across a restart.
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(typeof again.marked()[0]!.checkedMtime, 'number');
    // Its time changes again: said again.
    await w.later('uno', NOON + 7_200_000);
    assert.equal((await w.head()).changed, true);
  } finally { await w.cleanup(); }
});

test('an original that now looks like a secret, or is too big: a row without a copy, with why', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    const proj = join(t.dir, 'p');
    await mkdir(proj, { recursive: true });
    const d = new Deliverables({ home, now: () => NOON, maxFile: 10 });
    await d.load();
    await writeFile(join(proj, 'a.md'), 'corto');
    const first = (await d.keep({ path: join(proj, 'a.md'), sessionId: 's1', cwd: proj, projectPath: proj, caption: 'x' })).record;
    await writeFile(join(proj, 'a.md'), 'mucho más largo que diez');
    const r = await d.refresh(first.id);
    assert.equal(r?.kept, 'too-big');
    assert.equal(r!.record.notKept, 'too-big');
    assert.equal(d.marked().length, 2, 'the earlier copy stays');
  } finally { await t.cleanup(); }
});

test('«Actualizar» of a row that is not there: null', async () => {
  const w = await world();
  try {
    assert.equal(await w.d.refresh('none'), null);
  } finally { await w.cleanup(); }
});
