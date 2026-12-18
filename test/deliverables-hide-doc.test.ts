import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables } from '../src/core/deliverables.ts';
import { tempDir } from './helpers.ts';

/**
 * «Borrar el panel» (Paneles): the panel's own file goes to Battuta's trash as one entry, and every
 * version of its document is hidden on that entry, its copies left where they are. Restoring that
 * entry brings the panel back whole; once the entry leaves the trash for good, its rows go.
 */

const NOON = Date.UTC(2026, 11, 1, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'tienda');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const file = join(proj, 'ventas.page.json');
  const show = async (content: string) => {
    await writeFile(file, content);
    now += 1000;
    return (await d.keep({ path: file, sessionId: 's1', cwd: proj, projectPath: proj, caption: 'Ventas' })).record;
  };
  const folder = join(home, 'deliverables', 'tienda');
  const copies = async () => (await readdir(folder)).filter((n) => !n.startsWith('.')).sort();
  return { ...t, home, proj, d, show, file, copies };
}

test('every version is hidden on the entry of the panel\'s file, its copies stay, and restoring that entry brings them all back', async () => {
  const w = await world();
  try {
    await w.show('{"v":1}');
    const last = await w.show('{"v":2}');
    const before = await w.copies();
    assert.equal(await w.d.hideDocument(last.id, 'file-1-abc-1'), true);
    assert.deepEqual(w.d.marked(), []);
    assert.deepEqual(await w.copies(), before, 'the copies stay for «Deshacer»');
    await w.d.restored('file-1-abc-1');
    assert.equal(w.d.marked().length, 2);
  } finally { await w.cleanup(); }
});

test('a row that is not there, or already hidden, is not hidden again', async () => {
  const w = await world();
  try {
    const r = await w.show('{"v":1}');
    assert.equal(await w.d.hideDocument('nada', 'file-1-abc-1'), false);
    assert.equal(await w.d.hideDocument(r.id, 'file-1-abc-1'), true);
    assert.equal(await w.d.hideDocument(r.id, 'file-2-abc-2'), false);
  } finally { await w.cleanup(); }
});

test('at start, with its entry gone: back if the panel\'s file is in its place again, gone for good if not', async () => {
  const w = await world();
  try {
    const r = await w.show('{"v":1}');
    await w.d.hideDocument(r.id, 'file-1-abc-1');
    // Back in its place some way that did not say so (its entry left the trash meanwhile).
    await w.d.settle(() => false);
    assert.equal(w.d.marked().length, 1, 'its file is there: the panel is back');
    await w.d.hideDocument(r.id, 'file-2-abc-2');
    await rm(w.file);
    // Purged after its days: the file is not there, though its copy still is.
    await w.d.settle(() => false);
    await w.d.load();
    assert.deepEqual(w.d.marked(), []);
  } finally { await w.cleanup(); }
});

test('its entry purged: its copies and its records of versions go too, so a rebuilt register never brings it back', async () => {
  const w = await world();
  try {
    await w.show('{"v":1}');
    const last = await w.show('{"v":2}');
    const other = join(w.proj, 'informe.md');
    await writeFile(other, 'otro');
    const kept = (await w.d.keep({ path: other, sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'Informe' })).record;
    await w.d.hideDocument(last.id, 'file-1-abc-1');
    await rm(w.file);
    await w.d.settle(() => false);
    assert.deepEqual(await w.copies(), [kept.copy!.file.split('/')[1]!], 'only the other document\'s copy is left');
    // A register lost: rebuilt from the records of versions, without the deleted panel.
    await rm(join(w.home, 'deliverables.json'));
    const again = new Deliverables({ home: w.home });
    await again.load();
    await again.recoverIfLost();
    assert.deepEqual(again.marked().map((x) => x.path), [other]);
  } finally { await w.cleanup(); }
});
