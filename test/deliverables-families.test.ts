import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, tray, type DeliverableRecord, type TrayInput } from '../src/core/deliverables.ts';
import { showFileTool } from '../src/core/show-file.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { Deliverables as Before } from './fixtures/deliverables-before-versions.ts';
import { tempDir } from './helpers.ts';

/**
 * Loose version copies. Option C: documents that are versions of one another by
 * name, in one folder and shown by one session, are one row in Entregables' view, a family «Separar»
 * undoes exactly; nothing stored changes, and «Borrar» takes only the path seen. Option B: show_file
 * says it looks like a version, never for a series of dates.
 */

const NOON = Date.UTC(2026, 11, 1, 12);

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'proyecto');
  await mkdir(join(proj, 'docs'), { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const show = async (rel: string, content: string, sessionId = 's1') => {
    const file = join(proj, rel);
    await writeFile(file, content);
    await utimes(file, new Date(now - 60_000), new Date(now - 60_000));
    now += 60_000;
    return (await d.keep({ path: file, sessionId, cwd: proj, projectPath: proj, caption: rel })).record;
  };
  const input = (): TrayInput => ({
    marked: d.marked(), handedOut: [], routines: [], generated: async () => [],
    sessions: [{ id: 's1', name: 'uno', cwd: proj, projectPath: proj, routineId: null, createdAt: 0 }],
    projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [home],
    copyOf: (r: DeliverableRecord) => d.copyOf(r), stateOf: (r: DeliverableRecord) => d.stateOf(r),
    fileInfo: (abs) => fileInfo(abs), superseded: (p) => d.supersededOf(p), apart: (p) => d.isApart(p),
  });
  const list = async (q = {}) => (await tray(input(), { group: true, ...q })).delivered;
  return { ...t, home, proj, d, show, list, input, tick: (ms: number) => { now += ms; } };
}

test('versions by name of one session in one folder are one row: the newest, the others under it, named', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos');
    const last = await w.show('docs/decision-final.md', 'tres');
    const rows = await w.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, last.id);
    assert.deepEqual(rows[0]!.versions?.map((v) => v.rel), ['docs/decision-v2.md', 'docs/decision.md']);
    assert.deepEqual(rows[0]!.family?.names, ['decision-v2.md', 'decision.md'], 'their names are on the row: the browser\'s search finds them');
    // One of them asked by its id: its own row, never the family's.
    const v1 = w.d.marked().find((r) => r.path === join(w.proj, 'docs', 'decision.md'))!;
    const byId = (await tray(w.input(), { group: true, id: v1.id })).delivered;
    assert.deepEqual(byId.map((r) => r.id), [v1.id]);
  } finally { await w.cleanup(); }
});

test('not a family: another session, another folder, another extension, or a series of dates', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos', 's2');
    await w.show('decision-v3.md', 'tres');
    await w.show('docs/decision-v4.pdf', 'cuatro');
    await w.show('docs/acta-2026-11-14.md', 'a');
    await w.show('docs/acta-2026-11-15.md', 'b');
    assert.equal((await w.list()).length, 6);
  } finally { await w.cleanup(); }
});

test('«Separar» parts a family into its documents, and «Deshacer» joins exactly what there was', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos');
    const before = (await w.list()).map((r) => [r.id, r.versions?.map((v) => v.id)]);
    const head = (await w.list())[0]!;
    const parted = await w.d.separate(head.family!.paths.concat(head.path));
    assert.equal((await w.list()).length, 2);
    await w.d.join(parted);
    assert.deepEqual((await w.list()).map((r) => [r.id, r.versions?.map((v) => v.id)]), before);
    // Parted again, a version shown later joins none of them.
    await w.d.separate(parted);
    await w.show('docs/decision-final.md', 'tres');
    assert.equal((await w.list()).length, 3);
    // Kept across a restart.
    const again = new Deliverables({ home: w.home });
    await again.load();
    assert.equal(again.isApart(join(w.proj, 'docs', 'decision.md')), true);
  } finally { await w.cleanup(); }
});

test('«Borrar» on a family takes only the path seen, with its versions; the next path is the head', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos');
    const head = await w.show('docs/decision-final.md', 'tres');
    await w.show('docs/decision-final.md', 'tres bis');
    await w.d.removeDocument(head.id);
    const rows = await w.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.rel, 'docs/decision-v2.md');
    assert.deepEqual(rows[0]!.versions?.map((v) => v.rel), ['docs/decision.md']);
    assert.equal(w.d.marked().filter((r) => r.path.endsWith('decision-final.md')).length, 0);
  } finally { await w.cleanup(); }
});

test('families before the filters and the page: «Mostrar más» never splits one; a superseded one never joins', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos');
    await w.show('otro.md', 'x');
    // Two documents: the newest first, then the family, whole, on the next page.
    const first = await tray(w.input(), { group: true, limit: 1 });
    assert.equal(first.deliveredTotal, 2);
    assert.deepEqual(first.delivered.map((r) => r.rel), ['otro.md']);
    const next = (await tray(w.input(), { group: true, limit: 1, offset: 1 })).delivered;
    assert.deepEqual(next.map((r) => [r.rel, r.versions?.length]), [['docs/decision-v2.md', 1]]);
    await w.d.supersede({ replaces: [join(w.proj, 'docs', 'decision.md')], by: join(w.proj, 'otro.md'), projectPath: w.proj });
    const rows = await w.list();
    assert.deepEqual(rows.map((r) => r.rel).sort(), ['docs/decision-v2.md', 'otro.md']);
  } finally { await w.cleanup(); }
});

test('show_file says a file looks like a version of another, never for a series of dates nor with replaces', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/acta-2026-11-14.md', 'a');
    const tool = showFileTool(() => ({ cwd: w.proj, projectPath: w.proj }), [w.home], async (x) => {
      const r = await w.d.keep({ path: x.abs, sessionId: 's1', cwd: x.cwd, projectPath: x.projectPath, caption: x.caption });
      return r.kept === 'saved' || r.kept === 'same' ? 'kept' : r.kept;
    }, (x) => w.d.supersede(x), (x) => w.d.versionOf({ ...x, sessionId: 's1' }));
    const text = async (args: Record<string, unknown>) => { const o = await tool.run(args); return typeof o === 'string' ? o : o.text; };
    await writeFile(join(w.proj, 'docs', 'decision-v2.md'), 'dos');
    assert.match(await text({ path: 'docs/decision-v2.md', caption: '' }), /It looks like a version of docs\/decision\.md\. To improve a document, rewrite it itself\. If this one replaces it, call show_file again with replaces: docs\/decision\.md\./);
    await writeFile(join(w.proj, 'docs', 'acta-2026-11-15.md'), 'b');
    assert.doesNotMatch(await text({ path: 'docs/acta-2026-11-15.md', caption: '' }), /looks like a version/);
    await writeFile(join(w.proj, 'docs', 'decision-v3.md'), 'tres');
    assert.doesNotMatch(await text({ path: 'docs/decision-v3.md', caption: '', replaces: 'docs/decision-v2.md' }), /looks like a version/);
  } finally { await w.cleanup(); }
});

test('a previous Battuta reads a register with `apart` and loses nothing', async () => {
  const w = await world();
  try {
    await w.show('docs/decision.md', 'uno');
    await w.show('docs/decision-v2.md', 'dos');
    await w.d.separate([join(w.proj, 'docs', 'decision.md'), join(w.proj, 'docs', 'decision-v2.md')]);
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { apart: string[] };
    assert.equal(raw.apart.length, 2);
    const old = new Before({ home: w.home });
    await old.load();
    assert.equal(old.marked().length, 2);
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({ ...raw, apart: 'otra forma' }));
    await w.d.load();
    assert.equal(w.d.marked().length, 2, 'an odd shape never sets the register aside');
  } finally { await w.cleanup(); }
});

test('a series of dates is never joined through its undated base: the base takes one date at most', async () => {
  const w = await world();
  try {
    await w.show('docs/informe.md', 'base');
    await w.show('docs/informe-2026-11-01.md', 'uno');
    await w.show('docs/informe-2026-11-02.md', 'dos');
    const rows = await w.list();
    for (const r of rows) {
      const names = [r.rel, ...(r.versions ?? []).map((v) => v.rel)];
      assert.ok(!(names.includes('docs/informe-2026-11-01.md') && names.includes('docs/informe-2026-11-02.md')), names.join(', '));
    }
  } finally { await w.cleanup(); }
});

test('an undated document with two or more siblings of other dates is never joined with a dated one, nor told it is one', async () => {
  const w = await world();
  try {
    await w.show('docs/informe.md', 'base');
    await w.show('docs/informe-2026-11-01.md', 'uno');
    await w.show('docs/informe-2026-11-02.md', 'dos');
    await w.show('docs/informe-final.md', 'final');
    const rows = await w.list();
    const of = (rel: string) => rows.find((r) => r.rel === rel || (r.versions ?? []).some((v) => v.rel === rel))!;
    const members = (rel: string) => [of(rel).rel, ...(of(rel).versions ?? []).map((v) => v.rel)].sort();
    // The undated ones are still one family; no dated sibling is in it, and the dated ones stay apart.
    assert.deepEqual(members('docs/informe.md'), ['docs/informe-final.md', 'docs/informe.md']);
    assert.notEqual(of('docs/informe-2026-11-01.md'), of('docs/informe-2026-11-02.md'));
    // Option B, by the same rule: an undated version is named, a dated one never.
    const word = (rel: string) => w.d.versionOf({ abs: join(w.proj, rel), projectPath: w.proj, sessionId: 's1' });
    assert.ok([join(w.proj, 'docs', 'informe.md'), join(w.proj, 'docs', 'informe-final.md')].includes(word('docs/informe-v2.md')!));
    assert.equal(word('docs/informe-2026-11-03.md'), null);
  } finally { await w.cleanup(); }
});

test('the series is counted in the view also with a document parted with «Separar»', async () => {
  const w = await world();
  try {
    await w.show('docs/acta.md', 'base');
    await w.show('docs/acta-2026-11-01.md', 'uno');
    await w.show('docs/acta-2026-11-02.md', 'dos');
    await w.d.separate([join(w.proj, 'docs', 'acta-2026-11-01.md')]);
    const rows = await w.list();
    const row = rows.find((r) => r.rel === 'docs/acta.md' || (r.versions ?? []).some((v) => v.rel === 'docs/acta.md'))!;
    assert.deepEqual([row.rel, ...(row.versions ?? []).map((v) => v.rel)], ['docs/acta.md'], 'parting a dated one never joins the base with the other');
  } finally { await w.cleanup(); }
});

test('with one dated sibling, the undated document still joins it', async () => {
  const w = await world();
  try {
    await w.show('docs/acta.md', 'base');
    await w.show('docs/acta-2026-11-01.md', 'uno');
    const rows = await w.list();
    const row = rows.find((r) => r.rel === 'docs/acta-2026-11-01.md' || r.rel === 'docs/acta.md')!;
    assert.deepEqual([row.rel, ...(row.versions ?? []).map((v) => v.rel)].sort(), ['docs/acta-2026-11-01.md', 'docs/acta.md']);
    const word = w.d.versionOf({ abs: join(w.proj, 'docs', 'acta-v2.md'), projectPath: w.proj, sessionId: 's1' });
    assert.ok(word === join(w.proj, 'docs', 'acta.md') || word === join(w.proj, 'docs', 'acta-2026-11-01.md'), String(word));
  } finally { await w.cleanup(); }
});

test('a version shown by another session never joins the family', async () => {
  const w = await world();
  try {
    await w.show('docs/acta.md', 'uno', 's1');
    await w.show('docs/acta-v2.md', 'dos', 's2');
    assert.equal((await w.list()).length, 2);
  } finally { await w.cleanup(); }
});

test('«Separar» with paths that are not in the register changes nothing', async () => {
  const w = await world();
  try {
    await w.show('docs/acta.md', 'uno');
    assert.deepEqual(await w.d.separate([join(w.proj, 'nada.md')]), []);
    assert.equal(w.d.isApart(join(w.proj, 'nada.md')), false);
  } finally { await w.cleanup(); }
});

test('a family under a filter comes whole', async () => {
  const w = await world();
  try {
    await w.show('docs/acta.md', 'uno');
    await w.show('docs/acta-v2.md', 'dos');
    // Filtered, a family passes when any of its paths does, and comes whole.
    const rows = (await tray(w.input(), { group: true, origin: 'session' })).delivered;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.versions?.length, 1);
  } finally { await w.cleanup(); }
});
