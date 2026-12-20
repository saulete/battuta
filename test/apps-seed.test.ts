import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AppRecord, FORMER_BUILT_IN, seedFormerApps } from '../src/core/apps/index.ts';
import { formerAppProjects } from '../src/system/app-folders.ts';
import { tempDir } from './helpers.ts';

/**
 * The seed (docs/spec.md, «Aplicaciones»): Inteligencia came with Battuta before the app contract, so a
 * data folder that has used it has cases (`<data>/inteligencia/<case>/project`) and no entry for it in
 * apps.json. At every start, before the apps are mounted, such a folder gets its entry and a claim on
 * each case's project, in one write of apps.json and nothing else; one apps.json that cannot be read
 * is never written. All invented.
 */

const APPS = 'apps.json';

/** A data folder and a projects folder, with the cases given (each case's id and its project's path, or none). */
async function folders(dir: string, cases: Record<string, string | null> | null) {
  const data = join(dir, 'data');
  const projects = join(dir, 'proyectos');
  await mkdir(data, { recursive: true });
  await mkdir(projects, { recursive: true });
  if (cases) {
    const base = join(data, 'inteligencia');
    for (const [id, project] of Object.entries(cases)) {
      await mkdir(join(base, id, 'pruebas'), { recursive: true });
      await writeFile(join(base, id, 'pruebas', 'a'.repeat(64)), 'un documento');
      if (project !== null) {
        await writeFile(join(base, id, 'project'), project);
        await mkdir(project, { recursive: true });
        await writeFile(join(project, 'notas.md'), 'del caso');
      }
    }
    // What lives beside the cases: the erase journals.
    await mkdir(join(base, '.borrados'), { recursive: true });
    await writeFile(join(base, '.borrados', 'uno.json'), '{}');
  }
  return { data, projects };
}

/** One start: apps.json read again, then the seed. */
async function start(data: string, projects: string) {
  const record = new AppRecord(data, () => projects);
  await record.load();
  await seedFormerApps(record, (id) => formerAppProjects(data, id));
  return record;
}

/** Every file under a folder, with what it holds and when it was written: the same after, or something was written. */
async function snapshot(root: string): Promise<Record<string, string>> {
  if (!existsSync(root)) return {};
  const out: Record<string, string> = {};
  for (const rel of (await readdir(root, { recursive: true })).sort()) {
    const at = join(root, rel);
    const s = await stat(at);
    out[rel] = s.isDirectory() ? `dir ${s.mtimeMs}` : `${createHash('sha256').update(await readFile(at)).digest('hex')} ${s.mtimeMs} ${s.mode}`;
  }
  return out;
}

const fileOf = async (data: string) => JSON.parse(await readFile(join(data, APPS), 'utf8')) as { apps: Record<string, unknown>; projects: Record<string, string> };

test('Inteligencia is the one app that came with Battuta: its id and its projects folder', () => {
  assert.deepEqual(FORMER_BUILT_IN.map((a) => [a.id, a.projectsFolder]), [['inteligencia', 'Inteligencia']]);
});

test('a fresh install, or one that never opened a case: nothing to seed, apps.json is not written', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, null);
    const record = await start(data, projects);
    assert.equal(existsSync(join(data, APPS)), false);
    assert.equal(record.entry('inteligencia'), undefined);
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'algo')), undefined);
  } finally { await cleanup(); }
});

test('cases and no apps.json: one write, its folder and every case\'s project its own, even one outside it; nothing else is written', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const inFolder = join(projects, 'Inteligencia', 'caso-uno-abc123');
    const outside = join(projects, 'caso-antiguo');
    await folders(dir, { abc123: inFolder, def456: outside, sinproyecto: null });
    // A project file that is not a path is never claimed.
    await mkdir(join(data, 'inteligencia', 'roto'), { recursive: true });
    await writeFile(join(data, 'inteligencia', 'roto', 'project'), 'relativa/ruta');
    await mkdir(join(data, 'inteligencia', 'dos-lineas'), { recursive: true });
    await writeFile(join(data, 'inteligencia', 'dos-lineas', 'project'), `${join(projects, 'a')}\n${join(projects, 'b')}`);
    const before = { cases: await snapshot(join(data, 'inteligencia')), folder: await snapshot(join(projects, 'Inteligencia')), outside: await snapshot(outside) };

    const record = await start(data, projects);
    assert.deepEqual(record.entry('inteligencia'), { projectsFolder: 'Inteligencia', limits: true });
    assert.equal(record.ownerOf(inFolder), 'inteligencia');
    assert.equal(record.ownerOf(outside), 'inteligencia', 'a case\'s project outside its folder');
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'otro-nuevo')), 'inteligencia', 'anything in its folder');
    assert.equal(record.ownerOf(join(projects, 'tienda')), undefined, 'a plain project stays plain');

    // Read back as the next start reads it.
    const file = await fileOf(data);
    assert.deepEqual(file.apps, { inteligencia: { projectsFolder: 'Inteligencia', limits: true } });
    assert.deepEqual(Object.keys(file.projects).sort(), [inFolder, outside].sort());
    assert.ok(Object.values(file.projects).every((id) => id === 'inteligencia'));

    // Only apps.json was written: the cases, their folder and the project outside are as they were.
    assert.deepEqual(await snapshot(join(data, 'inteligencia')), before.cases);
    assert.deepEqual(await snapshot(join(projects, 'Inteligencia')), before.folder);
    assert.deepEqual(await snapshot(outside), before.outside);
    assert.deepEqual((await readdir(data)).sort(), [APPS, 'inteligencia']);
  } finally { await cleanup(); }
});

test('apps.json without its entry (another app installed): added, the others and their projects kept', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const caso = join(projects, 'Inteligencia', 'caso');
    await folders(dir, { abc123: caso });
    const theirs = join(projects, 'suelto');
    await writeFile(join(data, APPS), JSON.stringify({ version: 1, apps: { example: { projectsFolder: 'Ejemplos', limits: true } }, projects: { [theirs]: 'example' } }));
    const record = await start(data, projects);
    const file = await fileOf(data);
    assert.deepEqual(file.apps, { example: { projectsFolder: 'Ejemplos', limits: true }, inteligencia: { projectsFolder: 'Inteligencia', limits: true } });
    assert.deepEqual(file.projects, { [theirs]: 'example', [caso]: 'inteligencia' });
    assert.equal(record.ownerOf(join(projects, 'Ejemplos', 'uno')), 'example');
  } finally { await cleanup(); }
});

test('a case naming a project another app already claimed: that claim stays the other app\'s', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const theirs = join(projects, 'suelto');
    await folders(dir, { abc123: theirs });
    await writeFile(join(data, APPS), JSON.stringify({ version: 1, apps: { example: { projectsFolder: 'Ejemplos', limits: true } }, projects: { [theirs]: 'example' } }));
    const record = await start(data, projects);
    assert.equal(record.ownerOf(theirs), 'example');
    assert.equal((await fileOf(data)).projects[theirs], 'example');
  } finally { await cleanup(); }
});

test('apps.json unreadable: never written, and the cases\' projects fail closed, also one outside the projects folder', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const caso = join(projects, 'Inteligencia', 'caso');
    const outside = join(dir, 'en-otro-sitio', 'caso-fuera');
    await folders(dir, { abc123: caso, def456: outside });
    await writeFile(join(data, APPS), '{ roto');
    const record = await start(data, projects);
    assert.equal(await readFile(join(data, APPS), 'utf8'), '{ roto');
    assert.notEqual(record.problem(), null);
    assert.equal(record.entry('inteligencia'), undefined, 'nothing held either: until it is repaired, the file says nothing');
    // Asked to seed all the same, the record itself refuses.
    await record.seed('inteligencia', { projectsFolder: 'Inteligencia', limits: true }, [caso]);
    assert.equal(record.entry('inteligencia'), undefined);
    assert.equal(await readFile(join(data, APPS), 'utf8'), '{ roto');
    assert.throws(() => record.ownerOf(caso), /apps-record/);
    assert.throws(() => record.ownerOf(outside), /apps-record/, 'a case outside the projects folder fails closed too');
    assert.equal(record.ownerOf(join(dir, 'en-otro-sitio', 'tienda')), undefined, 'a plain project there stays plain');
  } finally { await cleanup(); }
});

test('the data folder itself cannot be looked at: no entry written, its folder its own for this start, the next start seeds it', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, null);
    const base = join(data, 'inteligencia');
    // A link to itself: looking at it fails, and not because it is missing (as EACCES or EIO would).
    await symlink(base, base);
    const record = await start(data, projects);
    assert.equal(existsSync(join(data, APPS)), false);
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'caso')), 'inteligencia', 'held for this start');
    await rm(base);
    const caso = join(projects, 'caso-fuera');
    await folders(dir, { abc123: caso });
    assert.equal((await start(data, projects)).ownerOf(caso), 'inteligencia');
  } finally { await cleanup(); }
});

test('one case cannot be read: nothing written, its folder its own for this start, and the next start claims every case', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a file or a folder unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const { data, projects } = await folders(dir, {});
  const one = join(data, 'inteligencia', 'abc123', 'project');
  try {
    const a = join(projects, 'caso-a');
    const b = join(projects, 'caso-b');
    await folders(dir, { abc123: a, def456: b });
    await chmod(one, 0o000);
    let record = await start(data, projects);
    assert.equal(existsSync(join(data, APPS)), false, 'not written: an entry without one case\'s project would hide it');
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'x')), 'inteligencia');
    await chmod(one, 0o600);
    // Its folder cannot be looked into either: the same.
    await chmod(dirname(one), 0o000);
    await start(data, projects);
    await chmod(dirname(one), 0o700);
    assert.equal(existsSync(join(data, APPS)), false);
    record = await start(data, projects);
    assert.equal(record.ownerOf(a), 'inteligencia');
    assert.equal(record.ownerOf(b), 'inteligencia');

    // With the entry written, a case that cannot be read at a later start: nothing written, nothing lost.
    const written = await snapshot(data);
    await chmod(one, 0o000);
    record = await start(data, projects);
    await chmod(one, 0o600);
    assert.deepEqual(await snapshot(data), written);
    assert.equal(record.ownerOf(a), 'inteligencia');
  } finally {
    await chmod(dirname(one), 0o700).catch(() => {});
    await chmod(one, 0o600).catch(() => {});
    await cleanup();
  }
});

test('one case cannot be read, another outside can (first start after the update): the readable one is its own and held that start', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a file unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const { data, projects } = await folders(dir, {});
  const one = join(data, 'inteligencia', 'abc123', 'project');
  try {
    const hidden = join(projects, 'caso-ilegible');
    const readable = join(projects, 'caso-legible');
    await folders(dir, { abc123: hidden, def456: readable });
    await chmod(one, 0o000);
    let record = await start(data, projects);
    assert.equal(existsSync(join(data, APPS)), false, 'nothing written while one case cannot be read');
    assert.equal(record.ownerOf(readable), 'inteligencia', 'the case that could be read keeps its limits');
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'x')), 'inteligencia');
    // A known limit (docs/spec.md): the project of the case that cannot be read is not known, so not held.
    assert.equal(record.ownerOf(hidden), undefined);

    // With apps.json unreadable too: the readable case's project fails closed, nothing is written.
    await writeFile(join(data, APPS), '{ roto');
    record = await start(data, projects);
    assert.throws(() => record.ownerOf(readable), /apps-record/);
    assert.equal(await readFile(join(data, APPS), 'utf8'), '{ roto');
  } finally {
    await chmod(one, 0o600).catch(() => {});
    await cleanup();
  }
});

test('held without its projects for one start, then written by something else that start: the next start claims them', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const { data, projects } = await folders(dir, {});
  const base = join(data, 'inteligencia');
  try {
    const outside = join(projects, 'caso-fuera');
    await folders(dir, { abc123: outside });
    await chmod(base, 0o000);
    const record = await start(data, projects);
    // A new case that start: its project claimed, and the held entry written with it.
    await record.claim('inteligencia', join(projects, 'Inteligencia', 'nuevo'));
    assert.ok((await fileOf(data)).apps.inteligencia);
    assert.equal((await fileOf(data)).projects[outside], undefined);
    await chmod(base, 0o700);
    assert.equal((await start(data, projects)).ownerOf(outside), 'inteligencia');
  } finally {
    await chmod(base, 0o700).catch(() => {});
    await cleanup();
  }
});

test('twice in a row, and an entry already there (a later start, a new copy restored): nothing is written again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    await folders(dir, { abc123: join(projects, 'Inteligencia', 'caso') });
    await start(data, projects);
    const first = await snapshot(data);
    await start(data, projects);
    assert.deepEqual(await snapshot(data), first, 'the second start writes nothing');

    // A copy from after the contract: its entry is there, with every case's project claimed already.
    const later = join(projects, 'otro-fuera');
    await folders(dir, { def456: later });
    const entry = { inteligencia: { projectsFolder: 'Inteligencia', limits: true } };
    await writeFile(join(data, APPS), JSON.stringify({ version: 1, apps: entry, projects: { [join(projects, 'Inteligencia', 'caso')]: 'inteligencia', [later]: 'inteligencia' } }));
    const written = await snapshot(data);
    const record = await start(data, projects);
    assert.deepEqual(await snapshot(data), written);
    assert.equal(record.ownerOf(later), 'inteligencia');
  } finally { await cleanup(); }
});

test('the entry there but a case\'s project not claimed: claimed at the next start, the entry as it was, once', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const outside = join(projects, 'caso-fuera');
    const theirs = join(projects, 'suelto');
    await folders(dir, { abc123: outside, def456: theirs });
    // Its entry as the record has it (whatever it says, the seed only adds the claims).
    await writeFile(join(data, APPS), JSON.stringify({ version: 1, apps: { inteligencia: { projectsFolder: 'Casos', limits: true }, example: { projectsFolder: null, limits: false } }, projects: { [theirs]: 'example' } }));
    const record = await start(data, projects);
    assert.equal(record.ownerOf(outside), 'inteligencia');
    assert.equal(record.ownerOf(theirs), 'example', 'another app\'s claim is never taken');
    const file = await fileOf(data);
    assert.deepEqual(file.apps.inteligencia, { projectsFolder: 'Casos', limits: true }, 'the entry there is never changed');
    assert.deepEqual(file.projects, { [theirs]: 'example', [outside]: 'inteligencia' });
    const written = await snapshot(data);
    await start(data, projects);
    assert.deepEqual(await snapshot(data), written, 'nothing missing: nothing written');
  } finally { await cleanup(); }
});

test('only case folders: a folder not shaped as a case id, or a link, is not read', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const caso = join(projects, 'caso');
    await folders(dir, { abc123: caso });
    const base = join(data, 'inteligencia');
    await mkdir(join(base, 'no es un caso'), { recursive: true });
    await writeFile(join(base, 'no es un caso', 'project'), join(projects, 'espacios'));
    await mkdir(join(dir, 'fuera', 'zz1'), { recursive: true });
    await writeFile(join(dir, 'fuera', 'zz1', 'project'), join(projects, 'enlazado'));
    await symlink(join(dir, 'fuera', 'zz1'), join(base, 'zz1'));
    await writeFile(join(base, 'zz2'), 'un fichero, no una carpeta');
    assert.deepEqual(await formerAppProjects(data, 'inteligencia'), { projects: [caso], failure: null });
  } finally { await cleanup(); }
});

test('an old copy restored over a used one: the live apps.json stays, and the copy\'s cases are claimed in it', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const live = join(projects, 'caso-vivo');
    await folders(dir, { abc123: live });
    await start(data, projects);
    assert.equal((await fileOf(data)).projects[live], 'inteligencia');

    // The restore puts back the copy's data folder (its cases) and keeps the apps.json it finds
    // (src/system/restore-apply.ts, partsOf: a copy from before the contract has none to bring).
    await rm(join(data, 'inteligencia'), { recursive: true });
    const old = join(projects, 'caso-de-la-copia');
    await folders(dir, { zz9999: old });
    const record = await start(data, projects);
    assert.equal(record.ownerOf(old), 'inteligencia');
    assert.equal(record.ownerOf(live), 'inteligencia', 'a claim is never dropped');
    assert.deepEqual(Object.keys((await fileOf(data)).projects).sort(), [live, old].sort());
  } finally { await cleanup(); }
});

test('an old copy restored with no apps.json, or one without the entry: seeded again from the copy\'s cases', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const old = join(projects, 'caso-de-la-copia');
    await folders(dir, { zz9999: old });
    let record = await start(data, projects);
    assert.equal(record.ownerOf(old), 'inteligencia');

    // A copy with an apps.json of its own, from before Inteligencia had an entry in it.
    await writeFile(join(data, APPS), JSON.stringify({ version: 1, apps: { example: { projectsFolder: 'Ejemplos', limits: true } }, projects: {} }));
    record = await start(data, projects);
    assert.equal(record.ownerOf(old), 'inteligencia');
    assert.equal(record.ownerOf(join(projects, 'Ejemplos', 'x')), 'example');
  } finally { await cleanup(); }
});

test('a case whose project moved or is gone: the path it names is claimed, nothing is made there', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const { data, projects } = await folders(dir, {});
    const gone = join(projects, 'ya-no-esta');
    await folders(dir, { abc123: gone });
    await rm(gone, { recursive: true });
    const record = await start(data, projects);
    assert.equal(record.ownerOf(gone), 'inteligencia', 'a plain project made there later is never a case\'s without limits');
    assert.equal(existsSync(gone), false);
    // Moved by hand elsewhere: the new place is not the case's (its case does not name it), as before.
    assert.equal(record.ownerOf(join(projects, 'movido')), undefined);
  } finally { await cleanup(); }
});

test('its data cannot be read: its folder is its own for this start, nothing is written, and the next start reads it', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder unreadable there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const { data, projects } = await folders(dir, {});
  const base = join(data, 'inteligencia');
  try {
    const outside = join(projects, 'caso-fuera');
    await folders(dir, { abc123: outside });
    await chmod(base, 0o000);
    const record = await start(data, projects);
    assert.equal(record.ownerOf(join(projects, 'Inteligencia', 'caso')), 'inteligencia');
    assert.equal(existsSync(join(data, APPS)), false, 'not written: an entry without its projects would be the truth from then on');
    await chmod(base, 0o700);
    assert.equal((await start(data, projects)).ownerOf(outside), 'inteligencia');
  } finally {
    await chmod(base, 0o700).catch(() => {});
    await cleanup();
  }
});

test('apps.json cannot be written: this start holds the seed, and the next one writes it', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot make a folder read-only there' : process.getuid?.() === 0 ? 'root writes everywhere' : false }, async () => {
  const { dir, cleanup } = await tempDir();
  const { data, projects } = await folders(dir, {});
  try {
    const caso = join(projects, 'Inteligencia', 'caso');
    await folders(dir, { abc123: caso });
    await chmod(data, 0o500);
    const record = await start(data, projects);
    assert.equal(record.ownerOf(caso), 'inteligencia', 'its cases are its own (and held) all the same');
    assert.equal(existsSync(join(data, APPS)), false);
    await chmod(data, 0o700);
    await start(data, projects);
    assert.equal((await fileOf(data)).projects[caso], 'inteligencia');
  } finally {
    await chmod(data, 0o700).catch(() => {});
    await cleanup();
  }
});
