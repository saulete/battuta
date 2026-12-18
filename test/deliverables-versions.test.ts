import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { blobName, copyName, Deliverables, RECORDS_DIR, versionName } from '../src/core/deliverables.ts';
import { Deliverables as Before } from './fixtures/deliverables-before-versions.ts';
import { tempDir } from './helpers.ts';

/**
 * Versions by content: every version kept from now on is a file named by its
 * content's hash in the project's folder of copies, with a hidden record beside it, and a previous
 * Battuta (main before this change, and v0.2.1) reads what this one writes without losing a row or a
 * copy, nor sending one of these files to the trash.
 */

const NOON = Date.UTC(2026, 10, 16, 12);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function world() {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  const proj = join(t.dir, 'work', 'mi-proyecto');
  await mkdir(proj, { recursive: true });
  let now = NOON;
  const d = new Deliverables({ home, now: () => now });
  await d.load();
  const show = async (name: string, content: string, sessionId = 's1') => {
    const file = join(proj, name);
    await writeFile(file, content);
    return d.keep({ path: file, sessionId, cwd: proj, projectPath: proj, caption: `el ${name}` });
  };
  const folder = join(home, 'deliverables', 'mi-proyecto');
  const names = () => readdir(folder).then((l) => l.sort(), () => [] as string[]);
  return { ...t, home, proj, d, show, folder, names, tick: (ms: number) => { now += ms; } };
}

test('the name of a version: its hash and the extension cleaned as a copy name cleans it', () => {
  const h = sha('x');
  assert.equal(blobName('Informe Final.MD', h), `${h}.md`);
  assert.equal(blobName('datos.tar.gz', h), `${h}.gz`);
  assert.equal(blobName('raro.ex t!', h), `${h}.ext`);
  assert.equal(blobName('sin-extension', h), h);
  assert.equal(blobName('.env', h), h, 'a name that is only an extension has none, as copyName says');
  assert.equal(copyName('.env', NOON).endsWith('env'), true);
});

test('show_file keeps each content once, found by its hash, under a readable name', async () => {
  const w = await world();
  try {
    const a = await w.show('informe.md', 'uno');
    assert.equal(a.kept, 'saved');
    assert.equal(a.record.copy?.file, `mi-proyecto/${versionName('informe.md', NOON, 1)}`);
    w.tick(60_000);
    const b = await w.show('informe.md', 'dos');
    assert.equal(b.record.copy?.file, `mi-proyecto/${versionName('informe.md', NOON + 60_000, 2)}`);
    w.tick(60_000);
    // The first content again, by another session: the same file.
    const c = await w.show('informe.md', 'uno', 's2');
    assert.equal(c.kept, 'same');
    assert.equal(c.record.copy?.file, a.record.copy?.file);
    // Another name with a content already kept in this project: that file too.
    const d = await w.show('otro.md', 'dos');
    assert.equal(d.record.copy?.file, b.record.copy?.file);
    const visible = (await w.names()).filter((n) => !n.startsWith('.'));
    assert.deepEqual(visible, [versionName('informe.md', NOON, 1), versionName('informe.md', NOON + 60_000, 2)].sort());
    assert.equal(await readFile(join(w.folder, versionName('informe.md', NOON, 1)), 'utf8'), 'uno');
  } finally { await w.cleanup(); }
});

test('each version has a record apart, written aside and renamed, with every time it was kept; never in the folder of copies', async () => {
  const w = await world();
  try {
    await w.show('informe.md', 'uno');
    w.tick(1000);
    await w.show('informe.md', 'uno', 's2');
    assert.deepEqual(await w.names(), [versionName('informe.md', NOON, 1)], 'the viewer of the copies sees only the copy');
    const records = join(w.home, 'deliverables', RECORDS_DIR, 'mi-proyecto');
    const all = await readdir(records);
    assert.deepEqual(all, [`${sha('uno')}.json`], 'nothing half written is left');
    const rec = all[0]!;
    const ficha = JSON.parse(await readFile(join(records, rec), 'utf8')) as { version: number; sha256: string; entries: { path: string; sessionId: string; projectPath: string; at: number; shown: boolean }[] };
    assert.equal(ficha.version, 1);
    assert.equal(ficha.sha256, sha('uno'));
    assert.deepEqual(ficha.entries.map((e) => [e.sessionId, e.shown, e.path === join(w.proj, 'informe.md'), e.projectPath === w.proj]), [['s1', true, true, true], ['s2', true, true, true]]);
    if (process.platform !== 'win32') {
      const register = (await stat(join(w.home, 'deliverables.json'))).mode & 0o777;
      assert.equal((await stat(join(records, rec))).mode & 0o777, register, 'the same permissions as the register');
    }
  } finally { await w.cleanup(); }
});

test('copies kept before stay where they are and open as versions; a new content of that path is a new version', async () => {
  const w = await world();
  try {
    await mkdir(w.folder, { recursive: true });
    const legacy = '2026-11-13 informe.md';
    await writeFile(join(w.folder, legacy), 'viejo');
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({
      version: 1,
      folders: { [w.proj]: 'mi-proyecto' },
      items: [{ id: 'old', path: join(w.proj, 'informe.md'), sessionId: 's0', cwd: w.proj, projectPath: w.proj, at: NOON - 86_400_000, caption: 'antes', copy: { file: `mi-proyecto/${legacy}`, sha256: sha('viejo') } }],
    }));
    await w.d.load();
    assert.equal(w.d.copyPath(w.d.marked()[0]!), join(w.folder, legacy));
    // The same content shown again uses the copy already kept, under its old name.
    const same = await w.show('informe.md', 'viejo');
    assert.equal(same.record.copy?.file, `mi-proyecto/${legacy}`);
    const next = await w.show('informe.md', 'nuevo');
    assert.equal(next.record.copy?.file, `mi-proyecto/${versionName('informe.md', NOON, 1)}`);
    assert.equal(await readFile(join(w.folder, legacy), 'utf8'), 'viejo', 'never touched');
  } finally { await w.cleanup(); }
});

// --- A previous Battuta reads what this one writes ---

/** Everything new at once: versions by hash, automatic ones, who changed them, a worktree followed, superseded. */
async function everythingNew(w: Awaited<ReturnType<typeof world>>) {
  await mkdir(w.folder, { recursive: true });
  for (const c of ['uno', 'dos', 'tres']) {
    await writeFile(join(w.folder, `${sha(c)}.md`), c);
    await mkdir(join(w.home, 'deliverables', RECORDS_DIR, 'mi-proyecto'), { recursive: true });
    await writeFile(join(w.home, 'deliverables', RECORDS_DIR, 'mi-proyecto', `${sha(c)}.json`), JSON.stringify({ version: 1, sha256: sha(c), entries: [] }));
  }
  await writeFile(join(w.proj, 'informe.md'), 'tres');
  const base = { sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: 'el informe' };
  const raw = {
    version: 1,
    folders: { [w.proj]: 'mi-proyecto' },
    items: [
      { ...base, id: 'auto', path: join(w.proj, 'informe.md'), at: NOON, copy: { file: `mi-proyecto/${sha('tres')}.md`, sha256: sha('tres') }, auto: true, by: 'outside', size: 4, checkedMtime: NOON },
      { ...base, id: 'moved', path: join(w.proj, 'informe.md'), at: NOON - 1000, copy: { file: `mi-proyecto/${sha('dos')}.md`, sha256: sha('dos') }, from: join(w.proj, '.claude', 'worktrees', 'x', 'informe.md'), wt: true },
      { ...base, id: 'shown', path: join(w.proj, 'otro.md'), at: NOON - 2000, copy: { file: `mi-proyecto/${sha('uno')}.md`, sha256: sha('uno') }, by: 's1' },
    ],
    states: { [sha('tres')]: { s: 'new', at: NOON } },
    superseded: { [join(w.proj, 'otro.md')]: { by: join(w.proj, 'informe.md'), at: NOON } },
    discarded: { [join(w.proj, 'informe.md')]: [{ sha256: sha('cuatro'), size: 6, mtimeMs: NOON }] },
  };
  await writeFile(join(w.home, 'deliverables.json'), JSON.stringify(raw));
  return raw;
}

const copiesOf = (raw: { items: { id: string; copy?: unknown }[] }) => Object.fromEntries(raw.items.map((r) => [r.id, r.copy]));

test('main before this change loads, saves and loads again the same rows and copies', async () => {
  const w = await world();
  try {
    const raw = await everythingNew(w);
    const old = new Before({ home: w.home, now: () => NOON + 1000 });
    await old.load();
    assert.equal(old.marked().length, 3, 'the register is not set aside');
    // A save of the old code: a state moved on.
    await old.act({ ids: ['shown'] }, 'later');
    const again = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as typeof raw;
    assert.deepEqual(again.items.map((r) => r.id), ['auto', 'moved', 'shown']);
    assert.deepEqual(copiesOf(again), copiesOf(raw));
    const reread = new Before({ home: w.home });
    await reread.load();
    assert.equal(reread.marked().length, 3);
    assert.equal((await readdir(w.home)).some((n) => n.includes('.broken-')), false);
    // And this version reads it back with its copies.
    await w.d.load();
    assert.deepEqual(w.d.marked().map((r) => w.d.copyPath(r) !== null), [true, true, true]);
  } finally { await w.cleanup(); }
});

test('main before this change: its dead-row pass and «Borrar» never send a version by hash or its record to the trash', async () => {
  const w = await world();
  try {
    await everythingNew(w);
    const trashed: string[] = [];
    const old = new Before({ home: w.home, now: () => NOON + 30 * 86_400_000, toTrash: async (abs) => { trashed.push(abs); return 'trash-1'; } });
    await old.load();
    await old.pruneDead();
    assert.equal(old.marked().length, 3, 'rows with a version by hash are not dead');
    await old.remove('auto');
    await old.remove('moved');
    assert.deepEqual(trashed, []);
    const files = await w.names();
    for (const c of ['uno', 'dos', 'tres']) {
      assert.ok(files.includes(`${sha(c)}.md`), c);
      assert.ok((await readdir(join(w.home, 'deliverables', RECORDS_DIR, 'mi-proyecto'))).includes(`${sha(c)}.json`), `record of ${c}`);
    }
  } finally { await w.cleanup(); }
});

test('main before this change: past its cap, a row with a version by hash leaves without its file going to the trash', async () => {
  const w = await world();
  try {
    await everythingNew(w);
    const raw = JSON.parse(await readFile(join(w.home, 'deliverables.json'), 'utf8')) as { items: unknown[] };
    const base = { sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' };
    // 20 000 rows in all: the next one pushes out the oldest, which have versions by hash.
    const filler = Array.from({ length: 20_000 - raw.items.length }, (_, n) => ({ ...base, id: `f${n}`, path: join(w.proj, `f${n}.md`), at: NOON + 1000 + n }));
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify({ ...raw, items: [...filler.reverse(), ...raw.items] }));
    const trashed: string[] = [];
    const old = new Before({ home: w.home, now: () => NOON + 10_000_000, toTrash: async (abs) => { trashed.push(abs); return 'trash-1'; } });
    await old.load();
    await old.mark({ path: join(w.proj, 'nuevo.md'), sessionId: 's1', cwd: w.proj, projectPath: w.proj, caption: '' });
    assert.deepEqual(trashed, []);
    for (const c of ['uno', 'dos', 'tres']) assert.ok((await w.names()).includes(`${sha(c)}.md`), c);
  } finally { await w.cleanup(); }
});

test('v0.2.1 parses the new register (it knows no copies, so it loses nothing it knew)', async () => {
  const w = await world();
  try {
    const raw = await everythingNew(w);
    const V021 = z.object({
      version: z.literal(1),
      items: z.array(z.object({
        id: z.string().min(1).max(80), path: z.string().min(1).max(4096), sessionId: z.string().min(1).max(80),
        cwd: z.string().min(1).max(4096), projectPath: z.string().min(1).max(4096), routineId: z.string().max(80).optional(),
        at: z.number(), caption: z.string().max(300),
      })),
    });
    const parsed = V021.safeParse(raw);
    assert.ok(parsed.success);
    assert.equal(parsed.data.items.length, 3);
  } finally { await w.cleanup(); }
});

test('a field of a later shape in a new field never sets the register aside', async () => {
  const w = await world();
  try {
    const raw = await everythingNew(w);
    const odd = { ...raw, superseded: 'otra forma', discarded: [1, 2], items: raw.items.map((r) => ({ ...r, auto: 'sí', by: 7, from: {}, wt: 'x', size: 'grande' })) };
    await writeFile(join(w.home, 'deliverables.json'), JSON.stringify(odd));
    await w.d.load();
    assert.equal(w.d.marked().length, 3);
    assert.equal((await readdir(w.home)).some((n) => n.includes('.broken-')), false);
  } finally { await w.cleanup(); }
});

test('the copy of main used above is the one on main before this change', (t) => {
  let published: string;
  try { published = execFileSync('git', ['show', 'd638a0b:src/core/deliverables.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { t.skip('that commit is not in this clone'); return; }
  return readFile(new URL('./fixtures/deliverables-before-versions.ts', import.meta.url), 'utf8').then((mine) => {
    // Without its three lines of header.
    const body = mine.split('\n').slice(3).join('\n')
      .replace(/'\.\.\/\.\.\/src\/(system|shared)\//g, "'../$1/");
    assert.equal(body, published);
  });
});
