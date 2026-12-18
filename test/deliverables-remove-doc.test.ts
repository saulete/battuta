import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Deliverables } from '../src/core/deliverables.ts';
import { tempDir } from './helpers.ts';

/**
 * «Borrar» in Entregables takes a whole document: every version to the trash in one
 * entry, with «Deshacer»; a copy another document still uses stays; a document whose copies are all
 * shared still gets its entry. Te toca's «Descartar» is not this (deliverables-tracking).
 */

const NOON = Date.UTC(2026, 11, 1, 12);

/** A trash that moves files into `trash/<id>/` and gives them back, as Battuta's does with one entry. */
function fakeTrash(dir: string) {
  const entries = new Map<string, { from: string; to: string }[]>();
  let n = 0;
  return {
    entries,
    toTrashAll: async (abs: string[]) => {
      const id = `t${++n}`;
      await mkdir(join(dir, id), { recursive: true });
      const moved = [];
      for (const a of abs) { const to = join(dir, id, basename(a)); await rename(a, to); moved.push({ from: a, to }); }
      entries.set(id, moved);
      return id;
    },
    restore: async (id: string) => { for (const m of entries.get(id) ?? []) await rename(m.to, m.from); entries.delete(id); },
  };
}

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const trash = fakeTrash(join(t.dir, 'trash'));
  const d = new Deliverables({ home, now: () => now, toTrashAll: (abs) => trash.toTrashAll(abs) });
  await d.load();
  const show = async (name: string, content: string, sessionId = 's1') => {
    const file = join(proj, name);
    await writeFile(file, content);
    now += 1000;
    return (await d.keep({ path: file, sessionId, cwd: proj, projectPath: proj, caption: name })).record;
  };
  const folder = join(home, 'deliverables', 'proyecto');
  const visible = async () => (await readdir(folder)).filter((n) => !n.startsWith('.')).sort();
  return { ...t, home, proj, d, show, trash, folder, visible };
}

test('every version of the document goes, in one trash entry, and «Deshacer» brings them all back', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    await w.show('informe.md', 'dos');
    const last = await w.show('informe.md', 'tres');
    const r = await w.d.removeDocument(last.id);
    assert.ok(r);
    assert.equal(r.trashIds.length, 1);
    assert.deepEqual(w.d.marked(), []);
    assert.deepEqual(await w.visible(), []);
    await w.trash.restore(r.trashIds[0]!);
    await w.d.restored(r.trashIds[0]!);
    assert.equal(w.d.marked().length, 3);
    assert.equal((await readdir(w.folder)).some((n) => n.endsWith('.removed.json')), false, 'the record of the removal goes once it is back');
  } finally { await w.cleanup(); }
});

test('a copy another document still uses stays, and so does that document', async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'compartido');
    await w.show('informe.md', 'solo mío');
    const other = await w.show('copia.md', 'compartido');
    assert.equal(other.copy?.file, a.copy?.file);
    await w.d.removeDocument(a.id);
    assert.deepEqual(w.d.marked().map((r) => r.id), [other.id]);
    assert.ok(w.d.copyPath(other) && (await w.visible()).includes(other.copy!.file.split('/')[1]!));
  } finally { await w.cleanup(); }
});

test('a document whose copies are all shared still has its entry and its «Deshacer»; when the entry is purged, its rows go', async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'compartido');
    await w.show('copia.md', 'compartido');
    const r = await w.d.removeDocument(a.id);
    assert.equal(r?.trashIds.length, 1);
    assert.equal(w.d.marked().length, 1);
    // Purged after its days: settle at start forgets the rows, even though their copy is still there.
    await w.d.settle(() => false);
    await w.d.load();
    assert.equal(w.d.marked().length, 1);
    const raw = (await import('node:fs/promises')).readFile(join(w.home, 'deliverables.json'), 'utf8');
    assert.equal(JSON.parse(await raw).items.length, 1);
  } finally { await w.cleanup(); }
});

test('the states of every version go with it', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    const b = await w.show('informe.md', 'dos');
    assert.equal(w.d.pending().length, 2);
    await w.d.removeDocument(b.id);
    assert.deepEqual(w.d.pending(), []);
  } finally { await w.cleanup(); }
});
