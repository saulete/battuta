import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, rowNames, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { tempDir } from './helpers.ts';

/**
 * One row per document: the delivered rows of one original path are one, the newest, with
 * the earlier shown versions at hand. How copies are kept does not change.
 */

const NOON = Date.UTC(2026, 10, 13, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now++ });
  await d.load();
  const show = async (rel: string, content: string, o: { sessionId?: string; caption?: string; projectPath?: string; routineId?: string } = {}) => {
    const root = o.projectPath ?? proj;
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), content);
    return (await d.keep({ path: join(root, rel), sessionId: o.sessionId ?? 's1', cwd: root, projectPath: root, caption: o.caption ?? content, ...(o.routineId ? { routineId: o.routineId } : {}) })).record;
  };
  const input = (): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [{ id: 'r1', name: 'Informe diario', projectPath: proj, runs: [] }], generated: async () => [],
    sessions: [
      { id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 },
      { id: 's2', name: 'dos', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 },
    ],
    projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
  });
  return { ...t, home, proj, d, show, input };
}

test('three versions of one path, from two sessions: one row, the newest, and the two earlier in order', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno', { sessionId: 's1' });
    await w.show('informe.md', 'dos', { sessionId: 's2' });
    await w.show('informe.md', 'tres', { sessionId: 's1' });
    const v = await tray(w.input(), { group: true });
    assert.equal(v.delivered.length, 1);
    assert.equal(v.deliveredTotal, 1);
    const [row] = v.delivered;
    assert.equal(row!.caption, 'tres');
    assert.deepEqual(row!.versions?.map((x) => x.caption), ['dos', 'uno']);
    assert.ok(row!.versions!.every((x) => x.kept && x.open?.kind === 'deliverable'), 'each version opens its own copy');
    assert.deepEqual(row!.versions!.map((x) => x.sameContent), [false, false]);
  } finally { await w.cleanup(); }
});

test('two files whose clean name is the same, in different folders: two rows', async () => {
  const w = await world();
  try {
    await w.show('a/informe.md', 'uno');
    await w.show('b/informe.md', 'dos');
    assert.equal((await tray(w.input(), { group: true })).delivered.length, 2);
  } finally { await w.cleanup(); }
});

test('the same document in a worktree and in the main folder: two rows (worktrees stay apart for now)', async () => {
  const w = await world();
  try {
    const wt = join(w.proj, '.claude', 'worktrees', 'rama');
    await w.show('informe.md', 'principal');
    await mkdir(wt, { recursive: true });
    await writeFile(join(wt, 'informe.md'), 'rama');
    await w.d.keep({ path: join(wt, 'informe.md'), sessionId: 's1', cwd: wt, projectPath: w.proj, caption: 'rama' });
    assert.equal((await tray(w.input(), { group: true })).delivered.length, 2);
  } finally { await w.cleanup(); }
});

test('the page counts documents, and never splits one', async () => {
  const w = await world();
  try {
    for (const n of ['a', 'b', 'c']) { await w.show(`${n}.md`, `${n}1`); await w.show(`${n}.md`, `${n}2`); }
    const first = await tray(w.input(), { group: true, limit: 2 });
    assert.equal(first.deliveredTotal, 3);
    assert.deepEqual(first.delivered.map((r) => [r.rel, r.versions?.length]), [['c.md', 1], ['b.md', 1]]);
    const next = await tray(w.input(), { group: true, limit: 2, offset: 2 });
    assert.deepEqual(next.delivered.map((r) => [r.rel, r.versions?.length]), [['a.md', 1]]);
  } finally { await w.cleanup(); }
});

test('the origin filter: a document is a routine\'s when any of its versions is', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'de la rutina', { routineId: 'r1' });
    await w.show('informe.md', 'a mano');
    const v = await tray(w.input(), { group: true, origin: 'routine' });
    assert.equal(v.delivered.length, 1);
    assert.equal(v.delivered[0]!.caption, 'a mano', 'the head is still the newest');
  } finally { await w.cleanup(); }
});

test('asked by id, an earlier version is found with its document (Pedir un cambio, Mostrar en el Finder)', async () => {
  const w = await world();
  try {
    const old = await w.show('informe.md', 'uno');
    const newest = await w.show('informe.md', 'dos');
    const v = await tray(w.input(), { group: true, id: old.id });
    assert.deepEqual(v.delivered.map((r) => [r.id, r.caption, r.versions?.map((x) => x.caption)]), [[newest.id, 'dos', ['uno']]]);
  } finally { await w.cleanup(); }
});

test('Borrar the newest: the one before becomes the row', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    const head = await w.show('informe.md', 'dos');
    await w.d.remove(head.id);
    const v = await tray(w.input(), { group: true });
    assert.deepEqual(v.delivered.map((r) => [r.caption, r.versions?.length ?? 0]), [['uno', 0]]);
  } finally { await w.cleanup(); }
});

test('Borrar with a content shown twice (A, B, A): both rows of A go, B is what is left, and the row says it shares A', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'A');
    await w.show('informe.md', 'B');
    const head = await w.show('informe.md', 'A', { sessionId: 's2' });
    const before = (await tray(w.input(), { group: true })).delivered[0]!;
    assert.deepEqual(before.versions!.map((x) => [x.caption, x.sameContent]), [['B', false], ['A', true]]);
    await w.d.remove(head.id);
    const v = await tray(w.input(), { group: true });
    assert.deepEqual(v.delivered.map((r) => [r.caption, r.versions?.length ?? 0]), [['B', 0]]);
  } finally { await w.cleanup(); }
});

// --- From the review ---

/** A tray over records alone, with a disk where every path is a file as spelt (any system). */
const onPaper = (marked: DeliverableRecord[], o: Partial<TrayInput> = {}): TrayInput => ({
  marked, handedOut: [], routines: [], generated: async () => [],
  sessions: [{ id: 's1', name: 'uno', cwd: '/w/p', projectPath: '/w/p', routineId: null, createdAt: 0 }],
  projectOf: async () => null, realPath: async (p) => p, isFile: async () => true, forbidden: [], ...o,
});
const rec = (id: string, path: string, at: number, o: Partial<DeliverableRecord> = {}): DeliverableRecord =>
  ({ id, path, sessionId: 's1', cwd: '/w/p', projectPath: '/w/p', at, caption: id, ...o });

test('paths that differ only by case are two documents, on every system (never folded)', async () => {
  const v = await tray(onPaper([rec('a', '/w/p/Informe.md', 2), rec('b', '/w/p/informe.md', 1)]), { group: true });
  assert.deepEqual(v.delivered.map((r) => r.id), ['a', 'b']);
});

test('without asking for groups (the session and project panels) every showing is a row, with its own session', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno', { sessionId: 's1' });
    await w.show('informe.md', 'dos', { sessionId: 's2' });
    const v = await tray(w.input(), { projectPaths: [w.proj] });
    assert.deepEqual(v.delivered.map((r) => r.sessionId), ['s2', 's1']);
    assert.ok(v.delivered.every((r) => r.versions === undefined));
  } finally { await w.cleanup(); }
});

test('Te toca\'s rows (pending) are never grouped: two new versions of one path are two', async () => {
  const v = await tray(onPaper([rec('a', '/w/p/x.md', 2), rec('b', '/w/p/x.md', 1)]), { group: true, pending: true });
  assert.deepEqual(v.delivered.map((r) => r.id), ['a', 'b']);
});

test('the project and type filters work on documents', async () => {
  const marked = [
    rec('a2', '/w/p/a.png', 4), rec('a1', '/w/p/a.png', 3),
    rec('b1', '/w/q/b.md', 2, { cwd: '/w/q', projectPath: '/w/q' }),
  ];
  const input = onPaper(marked);
  assert.deepEqual((await tray(input, { group: true, kind: 'image' })).delivered.map((r) => [r.id, r.versions?.length]), [['a2', 1]]);
  assert.deepEqual((await tray(input, { group: true, projectPaths: ['/w/q'] })).delivered.map((r) => r.id), ['b1']);
  assert.equal((await tray(input, { group: true, projectPaths: ['/w/q'] })).deliveredTotal, 1);
});

test('a newest showing that can no longer be listed: the one before is the row', async () => {
  // The newest was shown from a folder the path is not in now (a register edited by hand): not listed.
  const hidden = await tray(onPaper([rec('new', '/w/p/x.md', 2, { sessionId: 's9', cwd: '/elsewhere', projectPath: '/elsewhere' }), rec('old', '/w/p/x.md', 1)]), { group: true });
  assert.deepEqual(hidden.delivered.map((r) => [r.id, r.versions?.length ?? 0]), [['old', 0]]);
});

test('a newest showing without a copy: no earlier version shares its content', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    await w.d.mark({ path: join(w.proj, 'informe.md'), sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: 'sin copia' });
    const [row] = (await tray(w.input(), { group: true })).delivered;
    assert.equal(row!.caption, 'sin copia');
    assert.equal(row!.kept, false);
    assert.deepEqual(row!.versions!.map((v) => v.sameContent), [false]);
  } finally { await w.cleanup(); }
});

test('grouped and brief (the session\'s right column): one row per document, and no original looked at', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    await w.show('informe.md', 'dos');
    await writeFile(join(w.proj, 'informe.md'), 'cambiado después, más largo');
    const looked: string[] = [];
    const input = { ...w.input(), fileInfo: async (abs: string) => { looked.push(abs); return { size: 99, mtimeMs: Date.now() + 60_000, regular: true }; } };
    const brief = await tray(input, { group: true, brief: true });
    assert.equal(brief.delivered.length, 1);
    assert.equal(brief.delivered[0]!.versions?.length, 1);
    assert.equal(brief.delivered[0]!.changed, undefined, 'nothing said about the original');
    assert.deepEqual(looked, [], 'no look at any original nor copy');
    const close = await tray(input, { group: true });
    assert.equal(close.delivered[0]!.changed, true, 'Entregables\' own screen still looks closely');
    assert.ok(looked.length > 0);
  } finally { await w.cleanup(); }
});

test('a row is named as the session named its file; one of Battuta\'s own copies brought back into the project takes its original\'s name', async () => {
  const w = await world();
  try {
    const first = await w.show('docs/Informe final de ventas.md', 'uno');
    // Two versions the same day: the second copy's name carries the time (`2026-11-13 12.00 …`).
    const second = await w.show('docs/Informe final de ventas.md', 'dos');
    const copied = w.d.copyOf(second)!.name;
    assert.match(copied, /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2} informe-final-de-ventas\.md$/);
    // A session copies that copy into its project and shows it; a command leaves another one there.
    const back = await w.show(`.battuta-tmp/${copied}`, 'dos');
    await writeFile(join(w.proj, w.d.copyOf(first)!.name), 'uno');
    // The person's own dated file, and one that only looks like a copy: their own names.
    await w.show('actas/acta 2026-11-14.md', 'acta');
    await w.show('notas/2026-11-16 21.09 nota.md', 'nota');
    const input = { ...w.input(), generated: async (id: string) => (id === 's1' ? [{ path: w.d.copyOf(first)!.name, at: NOON }] : []) };
    const v = await tray(input, {});
    const name = (path: string) => [...v.delivered, ...v.suggested].find((r) => r.path === join(w.proj, path))!;
    assert.equal(name('docs/Informe final de ventas.md').name, 'Informe final de ventas.md');
    const row = name(`.battuta-tmp/${copied}`);
    assert.equal(row.id, back.id);
    assert.equal(row.name, 'Informe final de ventas.md', 'from the register, not the copy\'s name');
    assert.match(row.downloadName ?? '', /^\d{4}-\d{2}-\d{2} informe-final-de-ventas\.md$/, 'downloaded by that name too, without the time');
    assert.equal(name(w.d.copyOf(first)!.name).name, 'Informe final de ventas.md', 'a suggested file too');
    assert.equal(name('actas/acta 2026-11-14.md').name, 'acta 2026-11-14.md');
    assert.equal(name('notas/2026-11-16 21.09 nota.md').name, '2026-11-16 21.09 nota.md', 'never a copy Battuta made: as it is');
  } finally { await w.cleanup(); }
});

test('rowNames: a copy\'s name with no original of another name loses only what Battuta put around it', () => {
  const copy = (file: string) => ({ file, sha256: 'a'.repeat(64) });
  const names = rowNames([
    { path: '/p/.battuta-tmp/2026-11-16 21.09 informe (2).md', projectPath: '/p', copy: copy('p/2026-11-16 21.09 informe (2).md') },
    { path: '/p/a.md', projectPath: '/p', copy: copy('p/2026-11-16 x.md') }, { path: '/p/b.md', projectPath: '/p', copy: copy('p/2026-11-16 x.md') },
  ]);
  assert.equal(names('/p/out/2026-11-16 21.09 informe (2).md', '/p'), 'informe.md');
  assert.equal(names('/p/out/2026-11-16 x.md', '/p'), 'x.md', 'two originals for one copy: which is not known');
  assert.equal(names('/p/otro.md', '/p'), 'otro.md');
});

test('rowNames: a dated copy\'s name is matched only within its project; a hashed one anywhere', () => {
  const copy = (file: string) => ({ file, sha256: 'a'.repeat(64) });
  const blob = `${'b'.repeat(64)}.md`;
  const names = rowNames([
    { path: '/p/informe.md', projectPath: '/p', copy: copy('p/2026-11-16 informe.md') },
    { path: '/p/datos.md', projectPath: '/p', copy: copy(`p/${blob}`) },
  ]);
  assert.equal(names('/p/vuelta/2026-11-16 informe.md', '/p'), 'informe.md', 'brought back into its own project: the original\'s name');
  assert.equal(names('/q/2026-11-16 informe.md', '/q'), '2026-11-16 informe.md', 'a file of another project with that name keeps its own');
  assert.equal(names(`/q/${blob}`, '/q'), 'datos.md', 'a hashed name cannot be a person\'s by chance: matched anywhere');
  // An old hashed copy kept from its original and again from a dated copy brought back: the brought-back one is no original.
  const old = `${'c'.repeat(64)}.md`;
  const again = rowNames([
    { path: '/p/acta.md', projectPath: '/p', copy: copy('p/2026-11-16 acta.md') },
    { path: '/p/acta.md', projectPath: '/p', copy: copy(`p/${old}`) },
    { path: '/p/vuelta/2026-11-16 acta.md', projectPath: '/p', copy: copy(`p/${old}`) },
  ]);
  assert.equal(again(`/p/${old}`, '/p'), 'acta.md');
});
