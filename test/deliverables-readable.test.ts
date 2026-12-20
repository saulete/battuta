import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { blobName, copyName, Deliverables, RECORDS_DIR, tray, versionName, type DeliverableRecord } from '../src/core/deliverables.ts';
import { Deliverables as Main } from './fixtures/deliverables-before-readable.ts';
import { Deliverables as BeforeVersions } from './fixtures/deliverables-before-versions.ts';
import { isFile, realPathNow } from '../src/system/fsinfo.ts';
import { placeVersion } from '../src/system/deliverable-files.ts';
import { tempDir } from './helpers.ts';

/**
 * Versions with a readable name: the date, the time only when the day's name is taken,
 * and « (n)» only if even that is; never over a file, and a content already kept is that file. The
 * versions named by their hash stay as they are. Main before this change, and the code before
 * versions, read what this one writes without setting a row aside or losing a copy.
 */

const at = (d: number, h: number, m: number) => new Date(2026, 10, d, h, m).getTime();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function world(o: { trash?: boolean } = {}) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  const bin = join(t.dir, 'trash');
  await mkdir(proj, { recursive: true });
  await mkdir(bin, { recursive: true });
  let now = at(16, 9, 12);
  let n = 0;
  const trash = new Map<string, { from: string; to: string }>();
  const d = new Deliverables({
    home, now: () => now,
    ...(o.trash ? {
      toTrash: async (abs: string) => { const id = `t-${++n}`; const to = join(bin, id); await rename(abs, to); trash.set(id, { from: abs, to }); return id; },
      fromTrash: async (id: string) => { const e = trash.get(id); if (!e) return false; await rename(e.to, e.from); return true; },
    } : {}),
  });
  await d.load();
  const show = async (name: string, content: string, sessionId = 's1') => {
    const file = join(proj, name);
    await writeFile(file, content);
    return d.keep({ path: file, sessionId, cwd: proj, projectPath: proj, caption: `el ${name}` });
  };
  const folder = join(home, 'deliverables', 'mi-proyecto');
  const names = () => readdir(folder).then((l) => l.filter((x) => !x.startsWith('.')).sort(), () => [] as string[]);
  const nameOf = (r: { record: DeliverableRecord }) => r.record.copy!.file.split('/')[1]!;
  return { ...t, home, proj, d, show, folder, names, nameOf, trash, at: (ms: number) => { now = ms; } };
}

test('the name of a version: the day, then the time, then « (n)»; copyName as it was', () => {
  const t = at(16, 11, 40);
  assert.equal(versionName('Informe final.docx', t, 1), '2026-11-16 informe-final.docx');
  assert.equal(versionName('Informe final.docx', t, 2), '2026-11-16 11.40 informe-final.docx');
  assert.equal(versionName('Informe final.docx', t, 3), '2026-11-16 11.40 informe-final (2).docx');
  assert.equal(versionName('Informe final.docx', t, 4), '2026-11-16 11.40 informe-final (3).docx');
  assert.equal(versionName('sin-extension', at(16, 8, 5), 2), '2026-11-16 08.05 sin-extension');
  assert.equal(copyName('Informe final.docx', t), '2026-11-16 informe-final.docx');
  assert.equal(copyName('Informe final.docx', t, 2), '2026-11-16 informe-final (2).docx');
});

test('a day, step by step: the first without the time, the next with it, « (2)» in the same minute, the same content its file', async () => {
  const w = await world();
  try {
    const a = await w.show('Informe final.docx', 'A');
    assert.equal(w.nameOf(a), '2026-11-16 informe-final.docx');
    w.at(at(16, 11, 40));
    const b = await w.show('Informe final.docx', 'B');
    assert.equal(w.nameOf(b), '2026-11-16 11.40 informe-final.docx');
    const c = await w.show('Informe final.docx', 'C');
    assert.equal(w.nameOf(c), '2026-11-16 11.40 informe-final (2).docx');
    w.at(at(16, 15, 3));
    const again = await w.show('Informe final.docx', 'A');
    assert.equal(again.kept, 'same');
    assert.equal(w.nameOf(again), '2026-11-16 informe-final.docx');
    w.at(at(17, 8, 30));
    const d = await w.show('Informe final.docx', 'D');
    assert.equal(w.nameOf(d), '2026-11-17 informe-final.docx');
    assert.deepEqual(await w.names(), ['2026-11-16 11.40 informe-final (2).docx', '2026-11-16 11.40 informe-final.docx', '2026-11-16 informe-final.docx', '2026-11-17 informe-final.docx']);
    for (const [name, content] of [['2026-11-16 informe-final.docx', 'A'], ['2026-11-16 11.40 informe-final.docx', 'B'], ['2026-11-16 11.40 informe-final (2).docx', 'C'], ['2026-11-17 informe-final.docx', 'D']]) {
      assert.equal(await readFile(join(w.folder, name!), 'utf8'), content);
    }
    // The same content twice in a day never makes the name with the time.
    w.at(at(17, 9, 0));
    await w.show('Informe final.docx', 'D', 's2');
    assert.equal((await w.names()).length, 4);
  } finally { await w.cleanup(); }
});

test('the day\'s name taken by a copy of before, by a file nobody keeps, or by a row in the trash: the time', async () => {
  const w = await world({ trash: true });
  try {
    // The project's folder made by a first version (one there before is never taken for it).
    await w.show('x.md', 'x');
    await writeFile(join(w.folder, '2026-11-16 informe.md'), 'ajeno');
    const a = await w.show('informe.md', 'uno');
    assert.equal(w.nameOf(a), '2026-11-16 09.12 informe.md');
    assert.equal(await readFile(join(w.folder, '2026-11-16 informe.md'), 'utf8'), 'ajeno', 'never over a file');
    // Next day: the first goes to the trash, and the day's name stays its own for its «Deshacer».
    w.at(at(17, 10, 0));
    const first = await w.show('otro.md', 'primero');
    assert.equal(w.nameOf(first), '2026-11-17 otro.md');
    const gone = await w.d.remove(first.record.id);
    assert.ok(gone?.trashId);
    w.at(at(17, 12, 30));
    const next = await w.show('otro.md', 'segundo');
    assert.equal(w.nameOf(next), '2026-11-17 12.30 otro.md');
    // «Deshacer»: back to its own name, with its content.
    const entry = w.trash.get(gone.trashId!)!;
    await rename(entry.to, entry.from);
    await w.d.restored(gone.trashId!);
    const back = w.d.marked().find((r) => r.id === first.record.id)!;
    assert.equal(back.removed, undefined);
    assert.equal(await readFile(w.d.copyPath(back)!, 'utf8'), 'primero');
    assert.equal(back.copy!.file, 'mi-proyecto/2026-11-17 otro.md');
  } finally { await w.cleanup(); }
});

test('two different contents at once in the same minute: one with the time, the other with « (2)», neither over the other', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'A');
    w.at(at(16, 11, 40));
    const [b, c] = await Promise.all([w.show('informe.md', 'B'), (async () => {
      const file = join(w.proj, 'copia', 'informe.md');
      await mkdir(join(w.proj, 'copia'), { recursive: true });
      await writeFile(file, 'C');
      return w.d.keep({ path: file, sessionId: 's2', cwd: w.proj, projectPath: w.proj, caption: '' });
    })()]);
    assert.deepEqual([w.nameOf(b), w.nameOf(c)].sort(), ['2026-11-16 11.40 informe (2).md', '2026-11-16 11.40 informe.md']);
    assert.notEqual(await readFile(w.d.copyPath(b.record)!, 'utf8'), await readFile(w.d.copyPath(c.record)!, 'utf8'));
  } finally { await w.cleanup(); }
});

test('reusing a version never opens or reads its file; one gone since the load, or not a plain file, makes a new version', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a file there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'A');
    // Unreadable: only its kind is looked at, so the same content still reuses it.
    await chmod(w.d.copyPath(a.record)!, 0o000);
    const again = await w.show('informe.md', 'A', 's2');
    assert.equal(again.kept, 'same');
    assert.equal(again.record.copy!.file, a.record.copy!.file);
    await chmod(w.d.copyPath(a.record)!, 0o600);
    // Removed by hand after the load: a new version, under a readable name, without failing.
    await rm(w.d.copyPath(a.record)!);
    w.at(at(16, 10, 0));
    const fresh = await w.show('informe.md', 'A', 's3');
    assert.equal(fresh.kept, 'saved');
    assert.equal(w.nameOf(fresh), '2026-11-16 10.00 informe.md', 'the day\'s name is still held by its row');
    assert.equal(await readFile(w.d.copyPath(fresh.record)!, 'utf8'), 'A');
    // A folder where the file was: not a plain file, a new version.
    await rm(w.d.copyPath(fresh.record)!);
    await mkdir(w.d.copyPath(fresh.record)!);
    w.at(at(16, 10, 1));
    const other = await w.show('informe.md', 'A', 's4');
    assert.equal(other.kept, 'saved');
    assert.equal(w.nameOf(other), '2026-11-16 10.01 informe.md');
  } finally { await w.cleanup(); }
});

test('the record of a version says its file; the name seen and downloaded is still the first day and the original name', async () => {
  const w = await world();
  try {
    w.at(at(13, 9, 0));
    await w.show('informe.md', 'A');
    w.at(at(13, 17, 45));
    const b = await w.show('informe.md', 'B');
    assert.equal(w.nameOf(b), '2026-11-13 17.45 informe.md');
    const records = join(w.home, 'deliverables', RECORDS_DIR, 'mi-proyecto');
    const ficha = JSON.parse(await readFile(join(records, `${sha('B')}.json`), 'utf8')) as { entries: { file?: string }[] };
    assert.equal(ficha.entries.at(-1)!.file, '2026-11-13 17.45 informe.md');
    const input = {
      marked: w.d.marked(), handedOut: [], routines: [], generated: async () => [],
      sessions: [{ id: 's1', name: 'mi-proyecto', cwd: w.proj, projectPath: w.proj, routineId: null, createdAt: 0 }],
      projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [w.home],
      copyOf: (r: DeliverableRecord) => w.d.copyOf(r),
    };
    const view = await tray(input);
    const row = view.delivered.find((r) => r.rel === 'informe.md')!;
    assert.equal(row.downloadName, '2026-11-13 informe.md');
    assert.equal(row.hashed, undefined, 'a readable version is shown in the file manager');
    for (const v of row.versions ?? []) assert.doesNotMatch(JSON.stringify(v), /17\.45 informe/);
  } finally { await w.cleanup(); }
});

test('versions named by their hash stay as they are, and a content they hold is that file', async () => {
  const w = await world();
  try {
    await mkdir(w.folder, { recursive: true });
    const old = blobName('informe.md', sha('viejo'));
    await writeFile(join(w.folder, old), 'viejo');
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({
      version: 1, folders: { [w.proj]: 'mi-proyecto' },
      items: [{ id: 'h', path: join(w.proj, 'informe.md'), sessionId: 's0', cwd: w.proj, projectPath: w.proj, at: at(14, 9, 0), caption: '', copy: { file: `mi-proyecto/${old}`, sha256: sha('viejo') } }],
    }));
    await w.d.load();
    const same = await w.show('otro.md', 'viejo');
    assert.equal(same.record.copy!.file, `mi-proyecto/${old}`);
    const fresh = await w.show('informe.md', 'nuevo');
    assert.equal(w.nameOf(fresh), '2026-11-16 informe.md');
    assert.deepEqual(await w.names(), ['2026-11-16 informe.md', old].sort());
    const input = {
      marked: w.d.marked(), handedOut: [], routines: [], generated: async () => [],
      sessions: [{ id: 's1', name: 'mi-proyecto', cwd: w.proj, projectPath: w.proj, routineId: null, createdAt: 0 }],
      projectOf: async () => null, realPath: realPathNow, isFile, forbidden: [w.home],
      copyOf: (r: DeliverableRecord) => w.d.copyOf(r),
    };
    const rows = (await tray(input)).delivered;
    assert.equal(rows.find((r) => r.rel === 'otro.md')!.hashed, true, 'by its hash: «Abrir la carpeta»');
    assert.equal(rows.find((r) => r.rel === 'informe.md')!.hashed, undefined);
  } finally { await w.cleanup(); }
});

test('a file two rows share leaves with neither one\'s expiry nor the removal of one document', async () => {
  const w = await world({ trash: true });
  try {
    const a = await w.show('informe.md', 'mismo');
    w.at(at(16, 10, 0));
    const b = await w.show('copia.md', 'mismo', 's2');
    assert.equal(a.record.copy!.file, b.record.copy!.file);
    const removed = await w.d.removeDocument(b.record.id);
    assert.ok(removed);
    assert.equal(await readFile(w.d.copyPath(a.record)!, 'utf8'), 'mismo', 'shared with another document: never left');
    assert.ok(w.d.marked().some((r) => r.id === a.record.id && !r.removed));
  } finally { await w.cleanup(); }
});

test('placing a version: a volume without links renames; a copy left without its row is taken, never a second one', async () => {
  const t = await tempDir();
  try {
    const dir = join(t.dir, 'copias');
    await mkdir(dir, { recursive: true });
    const aside = async (content: string) => { const tmp = join(dir, `.${sha(content).slice(0, 8)}-0000-0000-0000-000000000000.partial`); await writeFile(tmp, content); return { tmp, sha256: sha(content), size: Buffer.byteLength(content) }; };
    const nameOf = (step: number) => versionName('informe.md', at(16, 9, 12), step);
    // A link refused as FAT or a network share refuses it (any code but a taken name): renamed.
    for (const code of ['EISDIR', 'EPERM', 'ENOTSUP', 'EACCES']) {
      const c = await aside(`sin enlaces ${code}`);
      const refuse = async () => { throw Object.assign(new Error(code), { code }); };
      const r = await placeVersion(c, dir, nameOf, () => false, { link: refuse });
      assert.equal(r.kept, 'saved', code);
      assert.equal(await readFile(join(dir, r.name), 'utf8'), `sin enlaces ${code}`);
      await rm(join(dir, r.name));
    }
    // A link refused with the name taken by another content: the next name, the file there untouched.
    await writeFile(join(dir, nameOf(1)), 'ocupado');
    const refused = await placeVersion(await aside('nuevo'), dir, nameOf, () => false, { link: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } });
    assert.deepEqual(refused, { name: nameOf(2), kept: 'saved' });
    assert.equal(await readFile(join(dir, nameOf(1)), 'utf8'), 'ocupado');
    await rm(join(dir, nameOf(1)));
    await rm(join(dir, nameOf(2)));
    // A stop left the day's name holding this very content, with no row: that copy.
    await writeFile(join(dir, nameOf(1)), 'huérfana');
    const same = await placeVersion(await aside('huérfana'), dir, nameOf, () => false);
    assert.deepEqual(same, { name: nameOf(1), kept: 'same' });
    // Another content there: the next name, and the file there untouched.
    const other = await placeVersion(await aside('otra'), dir, nameOf, () => false);
    assert.deepEqual(other, { name: nameOf(2), kept: 'saved' });
    assert.equal(await readFile(join(dir, nameOf(1)), 'utf8'), 'huérfana');
    assert.deepEqual((await readdir(dir)).filter((n) => n.endsWith('.partial')), [], 'no temporary left');
  } finally { await t.cleanup(); }
});

test('a kept copy cut short (another size) is never reused: the content is kept again', async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'contenido entero');
    await writeFile(w.d.copyPath(a.record)!, 'cont');
    w.at(at(16, 10, 0));
    const again = await w.show('informe.md', 'contenido entero', 's2');
    assert.equal(again.kept, 'saved');
    assert.equal(await readFile(w.d.copyPath(again.record)!, 'utf8'), 'contenido entero');
  } finally { await w.cleanup(); }
});

// --- A previous Battuta reads what this one writes ---

/** A register with the three kinds of name: by hash, of the day, with the time. */
async function threeKinds(w: Awaited<ReturnType<typeof world>>) {
  await w.show('a.md', 'del día');
  w.at(at(16, 11, 40));
  await w.show('a.md', 'con hora');
  await mkdir(w.folder, { recursive: true });
  const old = blobName('h.md', sha('huella'));
  await writeFile(join(w.folder, old), 'huella');
  const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { items: { id: string; copy?: { file: string } }[] };
  const base = { sessionId: 's0', cwd: w.proj, projectPath: w.proj, caption: '' };
  raw.items.push({ ...base, id: 'hash', path: join(w.proj, 'h.md'), at: at(15, 9, 0), copy: { file: `mi-proyecto/${old}`, sha256: sha('huella') } } as never);
  await writeFile(join(w.home, 'deliverables.json'), JSON.stringify(raw));
  await w.d.load();
  return raw;
}
const copies = (raw: { items: { id: string; copy?: unknown }[] }) => Object.fromEntries(raw.items.map((r) => [r.id, r.copy]));

test('main before this change: no row set aside; by hash and of the day open, with the time the original; every copy kept on save', async () => {
  const w = await world();
  try {
    const raw = await threeKinds(w);
    const main = new Main({ home: w.home, now: () => at(16, 12, 0) });
    await main.load();
    assert.equal(main.marked().length, 3);
    const open = Object.fromEntries(main.marked().map((r) => [r.copy?.file.split('/')[1] ?? r.id, main.copyPath(r) !== null]));
    assert.equal(open['2026-11-16 a.md'], true, 'of the day');
    assert.equal(open[blobName('h.md', sha('huella'))], true, 'by hash');
    const timed = main.marked().find((r) => !r.copy);
    assert.ok(timed, 'the one with the time: its row stays, without its copy');
    assert.equal(main.copyPath(timed), null);
    await main.act({ ids: [timed.id] }, 'later');
    const again = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as typeof raw;
    assert.deepEqual(copies(again), copies(raw));
    assert.equal((await readdir(w.home)).some((n) => n.includes('.broken-')), false);
    await w.d.load();
    assert.deepEqual(w.d.marked().map((r) => w.d.copyPath(r) !== null), [true, true, true]);
  } finally { await w.cleanup(); }
});

test('main before this change: its dead-row pass, «Borrar» and cap never send a file another row uses to the trash', async () => {
  const w = await world();
  try {
    await threeKinds(w);
    // Two rows on the file with the time: main sees neither copy.
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { items: { id: string; path: string; copy?: { file: string; sha256: string } }[] };
    const timed = raw.items.find((r) => r.copy?.file.includes('11.40'))!;
    raw.items.push({ ...timed, id: 'twin', path: join(w.proj, 'twin.md') });
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify(raw));
    const trashed: string[] = [];
    const main = new Main({ home: w.home, now: () => at(26, 12, 0), toTrash: async (abs) => { trashed.push(abs); return 'trash-1'; } });
    await main.load();
    await main.pruneDead();
    await main.remove('twin');
    assert.ok(!trashed.some((f) => f.includes('11.40')), 'never the file with the time');
    assert.equal(await readFile(join(w.folder, '2026-11-16 11.40 a.md'), 'utf8'), 'con hora');
  } finally { await w.cleanup(); }
});

test('the code before versions reads the three kinds: no row set aside, every copy kept on save', async () => {
  const w = await world();
  try {
    const raw = await threeKinds(w);
    const old = new BeforeVersions({ home: w.home, now: () => at(16, 12, 0) });
    await old.load();
    assert.equal(old.marked().length, 3);
    await old.act({ ids: [old.marked()[0]!.id] }, 'later');
    const again = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as typeof raw;
    assert.deepEqual(copies(again), copies(raw));
  } finally { await w.cleanup(); }
});

test('the copy of main used above is the one on main before this change', (t) => {
  let published: string;
  try { published = execFileSync('git', ['show', 'b5940d1:src/core/deliverables.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { t.skip('that commit is not in this clone'); return; }
  return readFile(new URL('./fixtures/deliverables-before-readable.ts', import.meta.url), 'utf8').then((mine) => {
    const body = mine.split('\n').slice(3).join('\n').replace(/'\.\.\/\.\.\/src\/(system|shared)\//g, "'../$1/");
    assert.equal(body, published);
  });
});
