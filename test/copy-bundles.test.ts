import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, ASSETS_DIR, type DeliverableRecord } from '../src/core/deliverables.ts';
import { shownCopy } from '../src/core/deliverables-shown.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { fileInfo } from '../src/system/deliverable-files.ts';
import { LinkedCopies } from '../src/core/linked-copies.ts';
import { tempDir } from './helpers.ts';

/**
 * A Markdown or HTML document's copy carries its pieces (spec 6): the pictures it shows by a relative
 * path and, for a page, its local style sheets, from the session's folder or its project only, with
 * show_file's checks, never a secret, within their limits. Each piece is kept once by its content;
 * what could not be kept is remembered with why. Made-up files only (the case of a routine's polls).
 */
/** What a copy carries and lacks, without the limits it was kept within. */
const view = async (d: Deliverables, id: string) => { const v = await d.bundleView(id); return v && { items: v.items, missing: v.missing }; };
const SVG = (n: string) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${n}</text></svg>`;

async function world(limits?: { items?: number; item?: number; total?: number }) {
  const t = await tempDir();
  const proj = await realpath(await mkdir(join(t.dir, 'mi-espacio', 'sondeos', 'graficos'), { recursive: true }).then(() => join(t.dir, 'mi-espacio')));
  const home = join(t.dir, 'home');
  await mkdir(join(t.dir, 'fuera'), { recursive: true });
  await writeFile(join(t.dir, 'fuera', 'x.svg'), SVG('fuera'));
  await writeFile(join(proj, 'sondeos', 'graficos', 'media.svg'), SVG('media'));
  await writeFile(join(proj, 'sondeos', 'graficos', 'evolucion.svg'), SVG('evolucion'));
  await writeFile(join(proj, 'sondeos', 'sondeos.md'), '# Sondeos\n![Media](graficos/media.svg)\n![Evolución](graficos/evolucion.svg)\n');
  let now = Date.UTC(2026, 10, 22, 12);
  const d = new Deliverables({ home, now: () => (now += 1000), assets: { forbidden: [], ...(limits ? { limits } : {}) } });
  await d.load();
  const show = (rel: string) => d.keep({ path: join(proj, rel), sessionId: 's1', cwd: proj, projectPath: proj, caption: rel });
  const assets = async () => (await readdir(join(home, 'deliverables', 'mi-espacio', ASSETS_DIR)).catch(() => [] as string[])).filter((n) => !n.endsWith('.json'));
  return { ...t, proj, home, d, show, assets, later: (ms: number) => { now += ms; }, at: () => now };
}

test('the polls of a routine: the document\'s copy carries its pictures, and they stay after the originals go', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    assert.ok(record.bundle, 'a bundle with the copy');
    assert.deepEqual(await view(w.d, record.id), { items: ['graficos/media.svg', 'graficos/evolucion.svg'], missing: [] });
    await rm(join(w.proj, 'sondeos'), { recursive: true });
    for (const [src, text] of [['graficos/media.svg', 'media'], ['graficos/evolucion.svg', 'evolucion']] as const) {
      const a = await w.d.assetOf(record.id, src);
      assert.equal(a?.type, 'image', src);
      assert.equal(await readFile(a!.abs, 'utf8'), SVG(text), src);
    }
    // Only what the bundle names: another path, or another row's id, nothing.
    assert.equal(await w.d.assetOf(record.id, 'graficos/otra.svg'), null);
    assert.equal(await w.d.assetOf('nadie', 'graficos/media.svg'), null);
  } finally { await w.cleanup(); }
});

test('an HTML page: its pictures and its local style sheets, never its scripts', async () => {
  const w = await world();
  try {
    await mkdir(join(w.proj, 'web', 'css'), { recursive: true });
    await writeFile(join(w.proj, 'web', 'css', 'estilo.css'), 'body { color: navy }');
    await writeFile(join(w.proj, 'web', 'logo.svg'), SVG('logo'));
    await writeFile(join(w.proj, 'web', 'app.js'), 'alert(1)');
    await writeFile(join(w.proj, 'web', 'index.html'), '<html><head><link rel="stylesheet" href="css/estilo.css"><script src="app.js"></script></head><body><img src="logo.svg"></body></html>');
    const { record } = await w.show('web/index.html');
    assert.deepEqual(await view(w.d, record.id), { items: ['css/estilo.css', 'logo.svg'], missing: [] });
    assert.equal((await w.d.assetOf(record.id, 'css/estilo.css'))?.type, 'style');
    assert.equal(await w.d.assetOf(record.id, 'app.js'), null);
  } finally { await w.cleanup(); }
});

test('what could not be kept is remembered with why: outside, through a link out, a secret, not a picture, missing, past the limits', async () => {
  const w = await world({ items: 2, item: 1000 });
  try {
    const s = join(w.proj, 'sondeos');
    await symlink(join(w.dir, 'fuera', 'x.svg'), join(s, 'graficos', 'enlace.svg'));
    await writeFile(join(s, 'graficos', 'id_rsa.png'), 'png');
    await writeFile(join(s, 'graficos', 'grande.svg'), 'x'.repeat(2000));
    await writeFile(join(s, 'datos.csv'), 'a,b');
    await writeFile(join(s, 'graficos', 'cuarta.svg'), SVG('cuarta'));
    await writeFile(join(s, 'todo.md'), [
      '![a](graficos/media.svg)', '![b](../../fuera/x.svg)', '![c](graficos/enlace.svg)', '![d](graficos/id_rsa.png)',
      '![e](datos.csv)', '![f](graficos/nada.svg)', '![g](graficos/grande.svg)', '![h](graficos/evolucion.svg)', '![i](graficos/cuarta.svg)',
    ].join('\n'));
    const { record } = await w.show('sondeos/todo.md');
    const v = (await w.d.bundleView(record.id))!;
    assert.deepEqual(v.items, ['graficos/media.svg', 'graficos/evolucion.svg']);
    assert.deepEqual(v.missing.map((m) => [m.ref, m.why]), [
      ['../../fuera/x.svg', 'outside'], ['graficos/enlace.svg', 'outside'], ['graficos/id_rsa.png', 'secret'],
      ['datos.csv', 'type'], ['graficos/nada.svg', 'not-found'], ['graficos/grande.svg', 'too-big'], ['graficos/cuarta.svg', 'too-many'],
    ]);
  } finally { await w.cleanup(); }
});

test('versions: a picture unchanged is never copied again; a changed one makes a new version even with the same text', async () => {
  const w = await world();
  try {
    const first = (await w.show('sondeos/sondeos.md')).record;
    assert.equal((await w.assets()).length, 2);
    // The text changed, the pictures did not: no new piece.
    await writeFile(join(w.proj, 'sondeos', 'sondeos.md'), '# Sondeos (2)\n![Media](graficos/media.svg)\n![Evolución](graficos/evolucion.svg)\n');
    await w.show('sondeos/sondeos.md');
    assert.equal((await w.assets()).length, 2, 'the same two pieces');
    // Back to the first text, with one picture changed: a version of its own; the first keeps its picture.
    await writeFile(join(w.proj, 'sondeos', 'sondeos.md'), '# Sondeos\n![Media](graficos/media.svg)\n![Evolución](graficos/evolucion.svg)\n');
    await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('media nueva'));
    const third = (await w.show('sondeos/sondeos.md')).record;
    assert.notEqual(third.bundle, first.bundle);
    assert.equal((await w.assets()).length, 3, 'one piece more');
    assert.equal(await readFile((await w.d.assetOf(first.id, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media'));
    assert.equal(await readFile((await w.d.assetOf(third.id, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media nueva'));
  } finally { await w.cleanup(); }
});

test('a copy kept for a link of the chat carries its pieces too', async () => {
  const w = await world();
  try {
    const linked = new LinkedCopies({ home: w.home, deliverables: w.d, forbidden: [], remove: async () => {} });
    await linked.load();
    await linked.keepTurn({ sessionId: 's1', cwd: w.proj, projectPath: w.proj, messages: [{ id: 'm1', text: 'Listo: `sondeos/sondeos.md`' }] });
    const e = linked.find({ sessionId: 's1', msg: 'm1', ref: 'sondeos/sondeos.md' })!;
    assert.ok(e.bundle);
    assert.deepEqual((await w.d.bundleViewOf(e.bundle!, e.copy!.file))?.items, ['graficos/media.svg', 'graficos/evolucion.svg']);
    assert.equal(await readFile((await w.d.assetIn(e.bundle!, e.copy!.file, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media'));
  } finally { await w.cleanup(); }
});

test('the sweep takes away pieces nobody names any more, once they are old enough; never one a row or a link names', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    const dir = join(w.home, 'deliverables', 'mi-espacio', ASSETS_DIR);
    await writeFile(join(dir, `${'a'.repeat(64)}.svg`), 'nadie');
    // The world's clock is fixed: its old pieces are dated from it, not from the machine's today.
    const old = new Date(w.at() - 30 * 86_400_000);
    for (const n of await readdir(dir)) await utimes(join(dir, n), old, old);
    await w.d.sweep();
    const left = await readdir(dir);
    assert.ok(!left.includes(`${'a'.repeat(64)}.svg`), 'the one nobody names goes');
    assert.ok(await w.d.assetOf(record.id, 'graficos/media.svg'), 'the row\'s stay');
    assert.equal(left.filter((n) => n.endsWith('.json')).length, 1, 'and its index');
  } finally { await w.cleanup(); }
});

test('a link\'s copy of a document whose picture changed (its text did not): the new picture is kept, the old copy keeps its own', async () => {
  const w = await world();
  try {
    const linked = new LinkedCopies({ home: w.home, deliverables: w.d, forbidden: [], remove: async () => {} });
    await linked.load();
    const turn = (msg: string) => linked.keepTurn({ sessionId: 's1', cwd: w.proj, projectPath: w.proj, messages: [{ id: msg, text: '`sondeos/sondeos.md`' }] });
    await turn('m1');
    await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('media nueva'));
    await turn('m2');
    const [a, b] = ['m1', 'm2'].map((msg) => linked.find({ sessionId: 's1', msg, ref: 'sondeos/sondeos.md' })!);
    assert.notEqual(a!.bundle, b!.bundle);
    assert.equal(await readFile((await w.d.assetIn(a!.bundle!, a!.copy!.file, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media'));
    assert.equal(await readFile((await w.d.assetIn(b!.bundle!, b!.copy!.file, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media nueva'));
  } finally { await w.cleanup(); }
});

test('a picture overwritten under the same name, the text the same: «the original changed» sees it, and keeping it again is a new version', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    assert.equal(await w.d.piecesChanged(record.id), false, 'nothing changed yet');
    w.later(5000);
    await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('otra media'));
    // Its time after the copy: the original changed, though its text did not.
    const later = new Date(Date.UTC(2026, 10, 22, 13));
    await utimes(join(w.proj, 'sondeos', 'graficos', 'media.svg'), later, later);
    assert.equal(await w.d.piecesChanged(record.id), true);
    const deps = { marked: w.d.marked(), copyOf: (r: DeliverableRecord) => w.d.copyOf(r), realPath: realPathNow, isFile, fileInfo: (p: string) => fileInfo(p), piecesChanged: (id: string) => w.d.piecesChanged(id) };
    assert.equal((await shownCopy(deps, { sessionId: 's1', path: join(w.proj, 'sondeos', 'sondeos.md'), id: record.id }))?.newer, 'original');
    // Followed as a document: only its picture changed, and that is an automatic version of its own.
    const auto = await w.d.capture(record.id, { by: 's1' });
    assert.equal(auto.kept, 'saved');
    assert.notEqual(auto.record?.bundle, record.bundle);
    const again = (await w.show('sondeos/sondeos.md')).record;
    assert.notEqual(again.id, record.id, 'a version of its own');
    assert.notEqual(again.bundle, record.bundle);
    assert.equal(await readFile((await w.d.assetOf(record.id, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media'), 'the first keeps its picture');
  } finally { await w.cleanup(); }
});

test('a link\'s copies count their pieces in the person\'s budget; past it a piece is said missing «without room»', async () => {
  const w = await world();
  try {
    const doc = (await readFile(join(w.proj, 'sondeos', 'sondeos.md'))).length;
    const one = SVG('media').length;
    const linked = new LinkedCopies({ home: w.home, deliverables: w.d, forbidden: [], remove: async () => {}, maxBytes: doc + one });
    await linked.load();
    await linked.keepTurn({ sessionId: 's1', cwd: w.proj, projectPath: w.proj, messages: [{ id: 'm1', text: '`sondeos/sondeos.md`' }] });
    const e = linked.find({ sessionId: 's1', msg: 'm1', ref: 'sondeos/sondeos.md' })!;
    const v = (await w.d.bundleViewOf(e.bundle!, e.copy!.file))!;
    assert.deepEqual(v.items, ['graficos/media.svg']);
    assert.deepEqual(v.missing.map((m) => [m.ref, m.why]), [['graficos/evolucion.svg', 'space']]);
  } finally { await w.cleanup(); }
});

test('a stop between keeping the pieces and saving the register: the record brings the row back with its pieces; pieces nobody names go only after their days', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    // As if Battuta stopped right after the pieces and the record were written, before the register was.
    await rm(join(w.home, 'deliverables.json'));
    const x = new Deliverables({ home: w.home, assets: { forbidden: [] } });
    await x.load();
    await x.rebuildFromRecords();
    const back = x.marked().find((r) => r.id === record.id);
    assert.equal(back?.bundle, record.bundle, 'its pieces with it');
    assert.ok(await x.assetOf(record.id, 'graficos/media.svg'));
    // A stop before even the record: the pieces are there, named by nobody; the sweep leaves them for
    // their days (a row that comes back from the trash would need them), then takes them.
    const dir = join(w.home, 'deliverables', 'mi-espacio', ASSETS_DIR);
    await rm(join(w.home, 'deliverables.json'));
    await rm(join(w.home, 'deliverables', '.records'), { recursive: true });
    const y = new Deliverables({ home: w.home, assets: { forbidden: [] }, now: () => w.at() });
    await y.load();
    await y.sweep();
    assert.ok((await readdir(dir)).length > 0, 'fresh: kept');
    const old = new Date(w.at() - 30 * 86_400_000);
    for (const n of await readdir(dir)) await utimes(join(dir, n), old, old);
    await y.sweep();
    assert.deepEqual(await readdir(dir), [], 'old and named by nobody: gone');
  } finally { await w.cleanup(); }
});

/** The polls kept twice: the same text, the first time with one picture, then with that picture overwritten. */
async function twoVersions(w: Awaited<ReturnType<typeof world>>) {
  const a = (await w.show('sondeos/sondeos.md')).record;
  await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('otra media'));
  const b = await w.show('sondeos/sondeos.md');
  return { a, b: b.record, keptB: b.kept };
}

test('a version is its text and its pieces: the second, only its picture changed, is «saved», a file of its own and «new»', async () => {
  const w = await world();
  try {
    const a = (await w.show('sondeos/sondeos.md')).record;
    // Seen: what is new now is only what changed.
    await w.d.act({ ids: [a.id] }, 'opened');
    await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('otra media'));
    const b = await w.show('sondeos/sondeos.md');
    assert.equal(b.kept, 'saved', 'kept now, not already kept');
    assert.notEqual(b.record.copy!.file, a.copy!.file, 'its own file, though the text is the same');
    assert.equal(w.d.stateOf(b.record), 'new', 'a change of picture is news');
    assert.equal(w.d.stateOf(a), null, 'the first stays seen');
  } finally { await w.cleanup(); }
});

test('deleting a version never takes the other one with the same text; «Descartar» remembers that version only', async () => {
  const w = await world();
  try {
    const { a, b } = await twoVersions(w);
    await w.d.remove(a.id);
    assert.ok(w.d.marked().some((r) => r.id === b.id), 'the other version stays');
    assert.ok(await w.d.assetOf(b.id, 'graficos/media.svg'), 'with its picture');
    assert.ok(w.d.copyPath(w.d.marked().find((r) => r.id === b.id)!), 'and its copy');
    const path = join(w.proj, 'sondeos', 'sondeos.md');
    assert.equal(w.d.isDiscarded(path, { sha256: a.copy!.sha256, bundle: a.bundle ?? null }), true);
    assert.equal(w.d.isDiscarded(path, { sha256: b.copy!.sha256, bundle: b.bundle ?? null }), false, 'the same text with other pieces is not discarded');
  } finally { await w.cleanup(); }
});

test('an automatic version counts what its pieces add on disk in its document\'s budget; past it a piece is «without room»', async () => {
  const t = await tempDir();
  try {
    const proj = await realpath(await mkdir(join(t.dir, 'p', 'g'), { recursive: true }).then(() => join(t.dir, 'p')));
    const home = join(t.dir, 'home');
    let now = Date.UTC(2026, 10, 22, 12);
    await writeFile(join(proj, 'g', 'a.svg'), SVG('a'));
    await writeFile(join(proj, 'g', 'b.svg'), SVG('b'));
    await writeFile(join(proj, 'doc.md'), '![a](g/a.svg)');
    const d = new Deliverables({ home, now: () => (now += 1000), assets: { forbidden: [] }, autoPerDoc: { count: 10, bytes: 200 } });
    await d.load();
    const { record } = await d.keep({ path: join(proj, 'doc.md'), sessionId: 's1', cwd: proj, projectPath: proj, caption: '' });
    await writeFile(join(proj, 'g', 'b.svg'), SVG('b'.repeat(150)));
    await writeFile(join(proj, 'doc.md'), '![a](g/a.svg) ![b](g/b.svg)');
    const v = await d.capture(record.id, { by: 's1' });
    assert.equal(v.kept, 'saved');
    const seen = await view(d, v.record!.id);
    assert.deepEqual(seen?.missing.map((m) => [m.ref, m.why]), [['g/b.svg', 'space']]);
    assert.ok((v.record!.piecesBytes ?? 0) === 0, 'a.svg was already kept: nothing new on disk');
  } finally { await t.cleanup(); }
});

test('a row an earlier version saved without its index takes it back from its record; an index that cannot be read is said so', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    // As an earlier Battuta saves the register: without the field it does not know.
    const reg = join(w.home, 'deliverables.json');
    const saved = JSON.parse(await readFile(reg, 'utf8')) as { items: Record<string, unknown>[] };
    for (const r of saved.items) delete r.bundle;
    await writeFile(reg, JSON.stringify(saved));
    const x = new Deliverables({ home: w.home, assets: { forbidden: [] } });
    await x.load();
    assert.equal(x.marked()[0]!.bundle, undefined);
    assert.equal(await x.recoverBundles(), 1);
    assert.equal(x.marked()[0]!.bundle, record.bundle);
    // The index damaged: «unreadable», never «a copy from before pieces».
    await writeFile(join(w.home, 'deliverables', 'mi-espacio', ASSETS_DIR, `${record.bundle}.json`), '{ roto');
    const v = await x.bundleView(record.id);
    assert.equal(v?.unreadable, true);
  } finally { await w.cleanup(); }
});

test('a piece unchanged since the last version (its size and time) is not read again; the pieces\' folder is the owner\'s only', async () => {
  const w = await world();
  try {
    await w.show('sondeos/sondeos.md');
    const dir = join(w.home, 'deliverables', 'mi-espacio', ASSETS_DIR);
    // Windows has no POSIX bits: the folder is private by the ACL of the data folder it is in.
    if (process.platform !== 'win32') assert.equal((await stat(dir)).mode & 0o777, 0o700);
    // Other bytes of the same size, with the time it had: by its size and time it is unchanged, so a
    // new version of the text keeps the piece it had, without reading the file again.
    const piece = join(w.proj, 'sondeos', 'graficos', 'media.svg');
    const was = await stat(piece);
    await writeFile(piece, SVG('MEDIA'));
    await utimes(piece, was.atimeMs / 1000, was.mtimeMs / 1000);
    await writeFile(join(w.proj, 'sondeos', 'sondeos.md'), '# Sondeos (2)\n![Media](graficos/media.svg)\n![Evolución](graficos/evolucion.svg)\n');
    const second = (await w.show('sondeos/sondeos.md')).record;
    assert.equal(await readFile((await w.d.assetOf(second.id, 'graficos/media.svg'))!.abs, 'utf8'), SVG('media'), 'not read again');
  } finally { await w.cleanup(); }
});

test('the sweep never takes a living copy\'s pieces when an index it names cannot be read now; a big index written is read back', async () => {
  const w = await world();
  try {
    const { record } = await w.show('sondeos/sondeos.md');
    const dir = join(w.home, 'deliverables', 'mi-espacio', ASSETS_DIR);
    const old = new Date(w.at() - 30 * 86_400_000);
    for (const n of await readdir(dir)) await utimes(join(dir, n), old, old);
    // Its index unreadable for a moment (locked, a share gone, no descriptors left): nothing goes.
    const index = join(dir, `${record.bundle}.json`);
    await chmod(index, 0o000);
    try { await w.d.sweep(); } finally { await chmod(index, 0o600); }
    assert.ok(await w.d.assetOf(record.id, 'graficos/media.svg'), 'its pieces stay');
    // A document naming many long paths: its index, however big, reads back.
    const long = (n: number) => `graficos/${'n'.repeat(3900)}-${n}.svg`;
    await writeFile(join(w.proj, 'sondeos', 'largo.md'), Array.from({ length: 120 }, (_, n) => `![x](${long(n)})`).join('\n'));
    const big = (await w.show('sondeos/largo.md')).record;
    const v = await w.d.bundleView(big.id);
    assert.equal(v?.unreadable, undefined, 'read back');
    assert.equal(v?.missing.length, 120);
  } finally { await w.cleanup(); }
});

test('a hostile document never holds the server: its analysis runs apart, with a time limit, and what it could not read is said', async () => {
  const w = await world();
  try {
    await writeFile(join(w.proj, 'sondeos', 'hostil.md'), `${'*a '.repeat(14_000)}\n![x](graficos/media.svg)\n`);
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 50);
    const start = performance.now();
    const { record } = await w.show('sondeos/hostil.md');
    clearInterval(timer);
    const ms = performance.now() - start;
    assert.ok(ms < 8000, `${Math.round(ms)} ms`);
    assert.ok(ticks >= Math.floor(ms / 50) / 3, `the server kept answering (${ticks} ticks in ${Math.round(ms)} ms)`);
    const v = await w.d.bundleView(record.id);
    assert.ok(v && (v.items.includes('graficos/media.svg') || v.missing.some((m) => m.why === 'too-long')), JSON.stringify(v));
  } finally { await w.cleanup(); }
});

test('«Nuevo» of a version with pieces survives the register read again', async () => {
  const w = await world();
  try {
    const a = (await w.show('sondeos/sondeos.md')).record;
    await w.d.act({ ids: [a.id] }, 'opened');
    await writeFile(join(w.proj, 'sondeos', 'graficos', 'media.svg'), SVG('otra media'));
    const b = (await w.show('sondeos/sondeos.md')).record;
    assert.equal(w.d.stateOf(b), 'new');
    const x = new Deliverables({ home: w.home, assets: { forbidden: [] } });
    await x.load();
    assert.equal(x.stateOf(x.marked().find((r) => r.id === b.id)!), 'new');
  } finally { await w.cleanup(); }
});

test('a link\'s copies keep counting their pieces when the same document is named again', async () => {
  const w = await world();
  try {
    const doc = (await readFile(join(w.proj, 'sondeos', 'sondeos.md'))).length;
    const pieces = SVG('media').length + SVG('evolucion').length;
    const linked = new LinkedCopies({ home: w.home, deliverables: w.d, forbidden: [], remove: async () => {}, maxBytes: doc + pieces + 4 });
    await linked.load();
    const turn = (msg: string, text: string) => linked.keepTurn({ sessionId: 's1', cwd: w.proj, projectPath: w.proj, messages: [{ id: msg, text }] });
    await turn('m1', '`sondeos/sondeos.md`');
    await turn('m2', 'Otra vez `sondeos/sondeos.md`');
    // Ten bytes more: past the budget only if the pieces still count.
    await writeFile(join(w.proj, 'sondeos', 'nota.md'), 'diez bytes');
    await turn('m3', '`sondeos/nota.md`');
    assert.equal(linked.find({ sessionId: 's1', msg: 'm3', ref: 'sondeos/nota.md' })?.why, 'budget');
  } finally { await w.cleanup(); }
});
