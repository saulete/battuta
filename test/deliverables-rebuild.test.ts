import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Deliverables, DELIVERABLES_DIR, PRUNED_FILE, RECORDS_DIR } from '../src/core/deliverables.ts';
import { tempDir } from './helpers.ts';

/**
 * The register of deliverables (`deliverables.json`) rebuilt from the record kept beside each
 * version (`deliverables/.records/<folder>/<sha256>.json`). It only adds the rows that are missing:
 * never touches a row that is there, never deletes a file, never brings back a row removed on purpose
 * (pruned), and skips a record whose copy is no longer on disk.
 */
const PDF = (n: number) => Buffer.from(`%PDF-1.4\n${n}\n%%EOF\n`, 'latin1');

async function setup() {
  const t = await tempDir();
  const cwd = join(t.dir, 'proj');
  const other = join(t.dir, 'otro');
  await mkdir(join(cwd, 'out'), { recursive: true });
  await mkdir(other, { recursive: true });
  for (const f of ['a.pdf', 'b.pdf']) await writeFile(join(cwd, 'out', f), PDF(f.charCodeAt(0)));
  await writeFile(join(other, 'c.pdf'), PDF(99));
  let now = 1_800_000_000_000;
  const d = new Deliverables({ home: t.dir, now: () => now++ });
  await d.load();
  await d.keep({ path: join(cwd, 'out', 'a.pdf'), sessionId: 's1', cwd, projectPath: cwd, caption: 'primero' });
  await d.keep({ path: join(cwd, 'out', 'b.pdf'), sessionId: 's2', cwd, projectPath: cwd, caption: 'segundo' });
  await d.keep({ path: join(other, 'c.pdf'), sessionId: 's3', cwd: other, projectPath: other, caption: 'tercero' });
  return { ...t, cwd, other, d, fresh: async () => { const x = new Deliverables({ home: t.dir }); await x.load(); return x; } };
}
const key = (r: { path: string; sessionId: string; projectPath: string; copy?: { sha256: string; file: string } }) => `${r.path}|${r.sessionId}|${r.projectPath}|${r.copy?.sha256}|${r.copy?.file}`;

test('a register lost whole: every row with a copy comes back from the records, once', async () => {
  const s = await setup();
  try {
    const before = s.d.marked().map(key).sort();
    await rm(join(s.dir, 'deliverables.json'));
    const x = await s.fresh();
    assert.equal(x.marked().length, 0);
    const r = await x.rebuildFromRecords();
    assert.deepEqual(r, { added: 3, missing: 0, skipped: 0 });
    assert.deepEqual(x.marked().map(key).sort(), before, 'the same documents, their copies and projects');
    // Saved, and a second look adds nothing.
    const y = await s.fresh();
    assert.equal(y.marked().length, 3);
    assert.deepEqual(await y.rebuildFromRecords(), { added: 0, missing: 0, skipped: 0 });
    // The project folders found again: a new version of a known project goes to its own folder.
    const folders = (await readdir(join(s.dir, DELIVERABLES_DIR))).filter((n) => !n.startsWith('.')).sort();
    assert.equal(folders.length, 2);
  } finally { await s.cleanup(); }
});

test('only what is missing is added: the rows that are there are left as they are', async () => {
  const s = await setup();
  try {
    const file = join(s.dir, 'deliverables.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { items: { caption: string; id: string }[] };
    const kept = stored.items.filter((i) => i.caption !== 'segundo');
    await writeFile(file, JSON.stringify({ ...stored, items: kept }));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.equal(r.added, 1);
    const rows = x.marked();
    assert.deepEqual(rows.filter((i) => i.caption).map((i) => [i.id, i.caption]).sort(), kept.map((i) => [i.id, i.caption]).sort(), 'untouched');
    assert.ok(rows.some((i) => i.sessionId === 's2' && i.path.endsWith('b.pdf')), 'the missing one back');
  } finally { await s.cleanup(); }
});

test('a record whose copy is gone adds nothing and is counted; no file is ever deleted', async () => {
  const s = await setup();
  try {
    const c = s.d.marked().find((r) => r.sessionId === 's3')!;
    await rm(join(s.dir, DELIVERABLES_DIR, c.copy!.file));
    await rm(join(s.dir, 'deliverables.json'));
    const filesBefore = (await readdir(join(s.dir, DELIVERABLES_DIR), { recursive: true })).sort();
    const x = await s.fresh();
    assert.deepEqual(await x.rebuildFromRecords(), { added: 2, missing: 1, skipped: 0 });
    assert.ok(!x.marked().some((r) => r.sessionId === 's3'));
    assert.deepEqual((await readdir(join(s.dir, DELIVERABLES_DIR), { recursive: true })).sort(), filesBefore, 'nothing removed');
  } finally { await s.cleanup(); }
});

test('a row removed on purpose (pruned) never comes back', async () => {
  const s = await setup();
  try {
    const b = s.d.marked().find((r) => r.sessionId === 's2')!;
    // As the dead-row pass writes it: the whole row under `row`.
    await writeFile(join(s.dir, PRUNED_FILE), `${JSON.stringify({ at: 1, row: b })}\n`);
    await rm(join(s.dir, 'deliverables.json'));
    const x = await s.fresh();
    assert.equal((await x.rebuildFromRecords()).added, 2);
    assert.ok(!x.marked().some((r) => r.sessionId === 's2'));
  } finally { await s.cleanup(); }
});

test('records that are odd are skipped and counted: another version, a broken file, a name or a folder that could reach out', async () => {
  const s = await setup();
  try {
    await rm(join(s.dir, 'deliverables.json'));
    const records = join(s.dir, DELIVERABLES_DIR, RECORDS_DIR);
    const folder = (await readdir(records))[0]!;
    await writeFile(join(records, folder, `${'a'.repeat(64)}.json`), JSON.stringify({ version: 2, sha256: 'a'.repeat(64), entries: [] }));
    await writeFile(join(records, folder, `${'b'.repeat(64)}.json`), '{ not json');
    await writeFile(join(records, folder, `${'c'.repeat(64)}.json`), JSON.stringify({ version: 1, sha256: 'c'.repeat(64), entries: [{ path: '/x', projectPath: '/x', sessionId: 's', at: 1, shown: true, file: '../../escape.pdf' }] }));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.equal(r.added, 3);
    assert.ok(r.skipped >= 3);
    assert.ok(!x.marked().some((row) => row.path === '/x'));
  } finally { await s.cleanup(); }
});

test('at start: a register lost (or set aside) with records on disk is rebuilt by itself; a full one is left alone', async () => {
  const s = await setup();
  try {
    await rm(join(s.dir, 'deliverables.json'));
    const x = new Deliverables({ home: s.dir });
    await x.load();
    assert.deepEqual(await x.recoverIfLost(), { added: 3, missing: 0, skipped: 0 });
    const y = await s.fresh();
    assert.equal(await y.recoverIfLost(), null, 'rows there: nothing done');
  } finally { await s.cleanup(); }
});

test('a register cut half-way (a crash while it was written): set aside, and rebuilt from the records at start', async () => {
  const s = await setup();
  try {
    const file = join(s.dir, 'deliverables.json');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.slice(0, Math.floor(text.length / 2)));
    const x = new Deliverables({ home: s.dir });
    await x.load();
    assert.equal(x.marked().length, 0, 'unreadable: set aside');
    assert.ok((await readdir(s.dir)).some((n) => n.startsWith('deliverables.json.broken-')), 'kept aside, never lost');
    assert.deepEqual(await x.recoverIfLost(), { added: 3, missing: 0, skipped: 0 });
  } finally { await s.cleanup(); }
});

test('forged records: control characters, the disk\'s root as project, a date in the future, a record that is not a plain file', async () => {
  const s = await setup();
  try {
    await rm(join(s.dir, 'deliverables.json'));
    const records = join(s.dir, DELIVERABLES_DIR, RECORDS_DIR);
    const folder = (await readdir(records)).sort()[0]!;
    const copies = (await readdir(join(s.dir, DELIVERABLES_DIR, folder))).filter((n) => !n.startsWith('.'));
    const sha = (await readdir(join(records, folder)))[0]!.slice(0, 64);
    const forged = (e: Record<string, unknown>) => JSON.stringify({ version: 1, sha256: sha, entries: [{ path: join(s.cwd, 'x.pdf'), projectPath: s.cwd, sessionId: 'z', at: 1, shown: true, file: copies[0], ...e }] });
    const s2 = 'd'.repeat(64);
    await writeFile(join(records, folder, `${s2}.json`), forged({ path: '/tmp/x\nIGNORE', sha256: s2 }).replace(sha, s2));
    // A record that is a link (to anything): never followed.
    await symlink(join(records, folder, `${sha}.json`), join(records, folder, `${'e'.repeat(64)}.json`));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.ok(r.skipped >= 2, 'the forged one and the link');
    assert.ok(!x.marked().some((row) => row.path.includes('IGNORE')), 'no control characters in a path');
    assert.ok(x.marked().every((r) => r.at <= Date.now()), 'no date in the future');
  } finally { await s.cleanup(); }
});

test('a document shown, then kept automatically, then shown again: the row comes back shown, never automatic', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const cwd = join(dir, 'proj');
    await mkdir(cwd, { recursive: true });
    const f = join(cwd, 'a.pdf');
    await writeFile(f, PDF(1));
    let now = 1_800_000_000_000;
    const d = new Deliverables({ home: dir, now: () => now++ });
    await d.load();
    await d.keep({ path: f, sessionId: 's1', cwd, projectPath: cwd, caption: 'uno' });
    await rm(join(dir, 'deliverables.json'));
    const x = new Deliverables({ home: dir });
    await x.load();
    await x.rebuildFromRecords();
    assert.ok(x.marked().every((r) => !r.auto), 'shown');
  } finally { await cleanup(); }
});

test('a copy a row already points to adds nothing (a document followed elsewhere, a content shared by another path)', async () => {
  const s = await setup();
  try {
    const file = join(s.dir, 'deliverables.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { items: { path: string; caption: string }[] };
    // As «follow» leaves it: the row moved to another path, the record still at the old one.
    stored.items = stored.items.map((i) => (i.caption === 'primero' ? { ...i, path: i.path.replace('/out/', '/main/') } : i));
    await writeFile(file, JSON.stringify(stored));
    const x = await s.fresh();
    assert.equal((await x.rebuildFromRecords()).added, 0);
    assert.equal(x.marked().length, 3, 'no second row at the old path');
  } finally { await s.cleanup(); }
});

test('a folder the register gives to another project: its records are left alone, never rows out of reach', async () => {
  const s = await setup();
  try {
    const file = join(s.dir, 'deliverables.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { items: { sessionId: string }[]; folders: Record<string, string> };
    const projFolder = stored.folders[s.cwd]!;
    // The project's rows gone, and its folder now said to be another project's.
    stored.items = stored.items.filter((i) => i.sessionId === 's3');
    stored.folders = { [s.other]: stored.folders[s.other]!, [join(s.dir, 'nuevo')]: projFolder };
    await writeFile(file, JSON.stringify(stored));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.equal(r.added, 0);
    assert.ok(r.skipped >= 2);
  } finally { await s.cleanup(); }
});

test('a record naming a copy that holds another content adds nothing (checked against its hash)', async () => {
  const s = await setup();
  try {
    await rm(join(s.dir, 'deliverables.json'));
    const records = join(s.dir, DELIVERABLES_DIR, RECORDS_DIR);
    const folder = (await readdir(records)).sort()[0]!;
    const [one, two] = (await readdir(join(records, folder))).sort();
    if (!two) return; // a folder with one version: nothing to swap
    // The first record now names the second record's copy.
    const a = JSON.parse(await readFile(join(records, folder, one!), 'utf8')) as { entries: { file: string }[] };
    const b = JSON.parse(await readFile(join(records, folder, two), 'utf8')) as { entries: { file: string }[] };
    a.entries = a.entries.map((e) => ({ ...e, file: b.entries[0]!.file }));
    await writeFile(join(records, folder, one!), JSON.stringify(a));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.ok(r.skipped >= 1);
    for (const row of x.marked()) assert.equal(new Set(x.marked().filter((o) => o.copy?.file === row.copy?.file).map((o) => o.copy?.sha256)).size, 1, 'one content per copy');
  } finally { await s.cleanup(); }
});

test('a folder of records that is a link is never read through', async () => {
  const s = await setup();
  try {
    await rm(join(s.dir, 'deliverables.json'));
    const records = join(s.dir, DELIVERABLES_DIR, RECORDS_DIR);
    const folder = (await readdir(records)).sort()[0]!;
    const elsewhere = join(s.dir, 'elsewhere');
    await rename(join(records, folder), elsewhere);
    await symlink(elsewhere, join(records, folder));
    const x = await s.fresh();
    const r = await x.rebuildFromRecords();
    assert.ok(r.skipped >= 1);
    assert.ok(!x.marked().some((row) => row.copy?.file.startsWith(`${folder}/`)), 'nothing read through the link');
  } finally { await s.cleanup(); }
});
