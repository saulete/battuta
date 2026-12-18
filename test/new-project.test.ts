import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readdir, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DETAIL_MAX, Projects, type NewProjectPlace } from '../src/core/projects.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { NewFolderError, projectsFolderState } from '../src/system/new-folder.ts';
import { tempDir } from './helpers.ts';

// Never the machine's git config nor its identity: a made-up home with its own (empty) .gitconfig.
let gitconfig = '';
before(async () => {
  const { dir } = await tempDir('battuta-newproj-home-');
  const home = await realpath(dir);
  gitconfig = join(home, '.gitconfig');
  await writeFile(gitconfig, '');
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = gitconfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_DIR', 'GIT_WORK_TREE']) delete process.env[k];
});

async function world(dirOf: (base: string) => string = (b) => join(b, 'projects'), extraForbidden: (base: string) => string[] = () => [], init?: NewProjectPlace['init']) {
  const t = await tempDir();
  const base = await realpath(t.dir);
  const secret = join(base, 'secret');
  await mkdir(secret);
  const forbidden = [secret, ...extraForbidden(base)];
  const p = new Projects({ reader: localConversationReader(join(base, 'claude')), home: join(base, 'home'), place: { dir: () => dirOf(base), forbidden, ...(init ? { init } : {}) } });
  await p.load();
  return { ...t, base, secret, p };
}

/** The refusal a create must end in (it fails the test if it was made). */
const refusal = async (run: Promise<unknown>): Promise<NewFolderError> => {
  try { await run; } catch (e) { if (e instanceof NewFolderError) return e; throw e; }
  throw new Error('made, but a refusal was expected');
};
const codeOf = async (run: Promise<unknown>) => { try { await run; return 'ok'; } catch (e) { if (e instanceof NewFolderError) return e.code; throw e; } };

test('«Nuevo» makes the folder from the typed name, one level inside the projects folder, and keeps the name', async () => {
  const w = await world();
  try {
    await mkdir(join(w.base, 'projects'));
    const r = await w.p.create('  Consultas Q4 & docs ');
    assert.equal(r.project.path, join(w.base, 'projects', 'consultas-q4-docs'));
    assert.equal(r.project.name, 'Consultas Q4 & docs');
    assert.equal(r.git, null);
    assert.ok((await lstat(r.project.path)).isDirectory());
    assert.deepEqual(await readdir(r.project.path), [], 'empty: nothing written in it');
    // Remembered: another Battuta reading projects.json sees the same project and name.
    await w.p.flush();
    const again = new Projects({ reader: localConversationReader(join(w.base, 'claude')), home: join(w.base, 'home') });
    await again.load();
    assert.equal((await again.scan()).find((x) => x.path === r.project.path)?.name, 'Consultas Q4 & docs');
    // Nothing usable in the name: refused, nothing made.
    assert.equal(await codeOf(w.p.create('🚀✨')), 'bad-name');
    assert.equal(await codeOf(w.p.create('x', { folder: '../x' })), 'bad-name');
    assert.equal(await codeOf(w.p.create('x', { folder: 'Upper' })), 'bad-name');
    assert.deepEqual(await readdir(join(w.base, 'projects')), ['consultas-q4-docs']);
  } finally { await w.cleanup(); }
});

test('a parent given to create: parent/slug, resolved through .. and links; a bad name leaves nothing', async () => {
  const w = await world();
  try {
    // A missing parent: refused, unless the guide asks for it (`ensureParent`).
    assert.equal(await codeOf(w.p.create('Uno', { parent: join(w.base, 'a', 'b') })), 'bad-parent');
    await assert.rejects(lstat(join(w.base, 'a')));
    // With ensureParent: made, but only once the name and folder are good: a refused one leaves nothing.
    let e = await refusal(w.p.create('   ', { parent: join(w.base, 'ok2', 'deep'), ensureParent: true }));
    assert.equal(e.code, 'bad-name');
    await assert.rejects(lstat(join(w.base, 'ok2')));
    e = await refusal(w.p.create('X', { folder: '../x', parent: join(w.base, 'ok2', 'deep'), ensureParent: true }));
    assert.equal(e.code, 'bad-name');
    await assert.rejects(lstat(join(w.base, 'ok2')));
    let r = await w.p.create('Dentro', { parent: join(w.base, 'ok2', 'deep'), ensureParent: true });
    assert.equal(r.project.path, join(w.base, 'ok2', 'deep', 'dentro'));

    // `..` resolves: the folder goes where it really is.
    const other = join(w.base, 'other');
    await mkdir(other);
    r = await w.p.create('Punto', { parent: join(w.base, 'ok2', 'deep', '..', '..', 'other') });
    assert.equal(r.project.path, join(other, 'punto'));

    // NFD: the folder is made and its path is there.
    const nfd = join(w.base, 'café');
    await mkdir(nfd);
    r = await w.p.create('Acento', { parent: nfd });
    assert.ok((await lstat(r.project.path)).isDirectory());

    // A link above the parent: it resolves to where it really leads.
    const real = join(w.base, 'real-parent');
    await mkdir(join(real, 'child'), { recursive: true });
    await symlink(real, join(w.base, 'link-parent'));
    r = await w.p.create('Enlace', { parent: join(w.base, 'link-parent', 'child') });
    assert.equal(r.project.path, join(real, 'child', 'enlace'));
    assert.deepEqual(await readdir(join(real, 'child')), ['enlace']);

    // A file or a link at the parent: refused, never followed; a relative path or a forbidden place too.
    await writeFile(join(w.base, 'afile'), 'x');
    assert.equal(await codeOf(w.p.create('F', { parent: join(w.base, 'afile'), ensureParent: true })), 'bad-parent');
    assert.equal(await codeOf(w.p.create('L', { parent: join(w.base, 'link-parent'), ensureParent: true })), 'bad-parent');
    assert.equal(await codeOf(w.p.create('T', { parent: '~/Battuta', ensureParent: true })), 'bad-parent');
    assert.equal(await codeOf(w.p.create('S', { parent: w.secret })), 'forbidden');
  } finally { await w.cleanup(); }
});

test('a name already there: 409-style `exists` with the next free one; a link there is never followed', async () => {
  const w = await world();
  try {
    const dir = join(w.base, 'projects');
    await mkdir(dir);
    await mkdir(join(dir, 'informe'));
    await mkdir(join(dir, 'informe-2'));
    let e = await refusal(w.p.create('Informe'));
    assert.ok(e instanceof NewFolderError);
    assert.equal(e.code, 'exists');
    assert.equal(e.suggestion, 'informe-3');
    assert.equal(e.existingPath, join(dir, 'informe'), 'a real folder: «Abrir la que hay»');
    // The offered name, with the typed name kept.
    const r = await w.p.create('Informe', { folder: 'informe-3' });
    assert.equal(r.project.path, join(dir, 'informe-3'));
    assert.equal(r.project.name, 'Informe');
    // A link planted at the name (to a folder elsewhere): refused as taken, nothing made through it.
    const elsewhere = join(w.base, 'elsewhere');
    await mkdir(elsewhere);
    await symlink(elsewhere, join(dir, 'notas'));
    e = await refusal(w.p.create('Notas'));
    assert.equal(e.code, 'exists');
    assert.equal(e.existingPath, null, 'a link is not offered to open');
    assert.equal(e.suggestion, 'notas-2');
    assert.deepEqual(await readdir(elsewhere), []);
    // A broken link counts as there too.
    await symlink(join(w.base, 'nowhere'), join(dir, 'roto'));
    assert.equal(await codeOf(w.p.create('roto')), 'exists');
    // And a file.
    await writeFile(join(dir, 'fichero'), 'x');
    e = await refusal(w.p.create('fichero'));
    assert.equal(e.code, 'exists');
    assert.equal(e.existingPath, null);
  } finally { await w.cleanup(); }
});

test('two creates of the same name at once: one made, the other told it exists, with the next free one', async () => {
  const w = await world();
  try {
    await mkdir(join(w.base, 'projects'));
    const both = await Promise.allSettled([w.p.create('Carrera'), w.p.create('Carrera')]);
    const ok = both.filter((x) => x.status === 'fulfilled');
    const no = both.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
    assert.equal(ok.length, 1);
    assert.equal(no.length, 1);
    assert.equal((no[0]!.reason as NewFolderError).code, 'exists');
    assert.equal((no[0]!.reason as NewFolderError).suggestion, 'carrera-2');
    // A folder that appears between the look and the create is someone else's: not taken over.
    const dir = join(w.base, 'projects');
    const e = await refusal(w.p.create('Tarde', { beforeMkdir: async (p) => { if (p === join(dir, 'tarde')) await mkdir(p); } }));
    assert.equal(e.code, 'exists');
    assert.equal((await w.p.scan()).some((x) => x.path === join(dir, 'tarde')), false, 'not added as a project');
    // Nor a link that appears there then.
    const elsewhere = join(w.base, 'elsewhere');
    await mkdir(elsewhere);
    assert.equal(await codeOf(w.p.create('Enlace', { beforeMkdir: async (p) => { if (p === join(dir, 'enlace')) await symlink(elsewhere, p); } })), 'exists');
    assert.deepEqual(await readdir(elsewhere), []);
  } finally { await w.cleanup(); }
});

test('the projects folder in a forbidden place, or reached through a link into one: refused, nothing made', async () => {
  // Inside a forbidden place, and not there yet.
  let w = await world((b) => join(b, 'secret', 'projects'));
  try {
    assert.deepEqual(await w.p.newPlace(), { dir: join(w.base, 'secret', 'projects'), realDir: null, exists: false, refused: 'forbidden', gitIdentity: false, insideRepo: false });
    assert.equal(await codeOf(w.p.create('Uno')), 'forbidden');
    assert.deepEqual(await readdir(w.secret), [], 'not even the projects folder');
  } finally { await w.cleanup(); }
  // The forbidden place itself, there already.
  w = await world((b) => join(b, 'secret'));
  try {
    assert.equal(await codeOf(w.p.create('Uno')), 'forbidden');
    assert.deepEqual(await readdir(w.secret), []);
  } finally { await w.cleanup(); }
  // A link whose name looks harmless, pointing into the forbidden place: realpath tells.
  w = await world((b) => join(b, 'harmless'));
  try {
    await symlink(w.secret, join(w.base, 'harmless'));
    assert.equal((await w.p.newPlace()).refused, 'forbidden');
    assert.equal(await codeOf(w.p.create('Uno')), 'forbidden');
    assert.deepEqual(await readdir(w.secret), []);
  } finally { await w.cleanup(); }
  // A forbidden place spelt with other capitals (case-insensitive disks): refused all the same.
  w = await world((b) => join(b, 'SECRET', 'projects'));
  try {
    assert.equal(await codeOf(w.p.create('Uno')), 'forbidden');
  } finally { await w.cleanup(); }
  // Not usable: a file, or a broken link.
  w = await world((b) => join(b, 'afile'));
  try {
    await writeFile(join(w.base, 'afile'), 'x');
    assert.equal((await w.p.newPlace()).refused, 'bad-parent');
    assert.equal(await codeOf(w.p.create('Uno')), 'bad-parent');
    assert.deepEqual(await projectsFolderState('relative/dir', { forbidden: [] }), { exists: false, refused: 'bad-parent', realDir: null, nearest: null });
  } finally { await w.cleanup(); }
});

test('a projects folder not there yet (a fresh install) is made, level by level; a link above it is resolved', async () => {
  let w = await world((b) => join(b, 'new-home', 'Mis proyectos', 'work'));
  try {
    assert.deepEqual(await w.p.newPlace(), { dir: join(w.base, 'new-home', 'Mis proyectos', 'work'), realDir: join(w.base, 'new-home', 'Mis proyectos', 'work'), exists: false, refused: null, gitIdentity: false, insideRepo: false });
    const r = await w.p.create('Primero');
    assert.equal(r.project.path, join(w.base, 'new-home', 'Mis proyectos', 'work', 'primero'));
    for (const level of ['new-home', join('new-home', 'Mis proyectos'), join('new-home', 'Mis proyectos', 'work')]) {
      const s = await lstat(join(w.base, level));
      assert.ok(s.isDirectory() && !s.isSymbolicLink(), level);
    }
    assert.equal((await w.p.newPlace()).exists, true);
  } finally { await w.cleanup(); }
  // A home reached through a link: fine, the folder goes where the link really points.
  w = await world((b) => join(b, 'linked-home', 'projects'));
  try {
    await mkdir(join(w.base, 'real-home'));
    await symlink(join(w.base, 'real-home'), join(w.base, 'linked-home'));
    const r = await w.p.create('Segundo');
    assert.equal(r.project.path, join(w.base, 'real-home', 'projects', 'segundo'));
  } finally { await w.cleanup(); }
});

test('a missing level that appears as a link between the look and the mkdir is refused, never followed', async () => {
  const w = await world((b) => join(b, 'a', 'b', 'projects'));
  try {
    const elsewhere = join(w.base, 'elsewhere');
    await mkdir(elsewhere);
    const planted = join(w.base, 'a', 'b');
    const e = await refusal(w.p.create('Uno', { beforeMkdir: async (p) => { if (p === planted) await symlink(elsewhere, p); } }));
    assert.ok(e instanceof NewFolderError);
    assert.equal(e.code, 'bad-parent');
    assert.deepEqual(await readdir(elsewhere), [], 'nothing made through the link');
    assert.ok((await lstat(planted)).isSymbolicLink(), 'the link is left as it is');
    // One that appears as a real folder meanwhile is fine: it is just a level of that path.
    const w2 = await world((b) => join(b, 'c', 'projects'));
    try {
      const r = await w2.p.create('Dos', { beforeMkdir: async (p) => { if (p === join(w2.base, 'c')) await mkdir(p); } });
      assert.equal(r.project.path, join(w2.base, 'c', 'projects', 'dos'));
    } finally { await w2.cleanup(); }
  } finally { await w.cleanup(); }
});

test('«Iniciar git» after «Nuevo»: a first commit with an author; without one the project stays, with no .git', async () => {
  const w = await world();
  try {
    await mkdir(join(w.base, 'projects'));
    // No author in git: the project is made, git is not, and it says why.
    await writeFile(gitconfig, '');
    assert.equal((await w.p.newPlace({ git: true })).gitIdentity, false, 'said before creating');
    let r = await w.p.create('Sin autor', { git: true });
    assert.equal(r.git, 'no-identity');
    assert.ok((await lstat(r.project.path)).isDirectory());
    assert.deepEqual(await readdir(r.project.path), [], 'no half repository: no .git, no .gitignore');
    // With an author: a repository on main with the basic .gitignore and its first commit.
    await writeFile(gitconfig, '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n');
    assert.equal((await w.p.newPlace({ git: true })).gitIdentity, true);
    r = await w.p.create('Con git', { git: true });
    assert.equal(r.git, 'ok');
    assert.equal(execFileSync('git', ['log', '--format=%s %an'], { cwd: r.project.path }).toString().trim(), 'Initial commit Ana Prueba');
    assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: r.project.path }).toString().trim(), 'main');
    // Without asking for it: no git.
    r = await w.p.create('Sin git');
    assert.equal(r.git, null);
    assert.deepEqual(await readdir(r.project.path), []);
  } finally {
    await writeFile(gitconfig, '');
    await w.cleanup();
  }
});

test('«Iniciar git» that throws: the project is still made and listed, git not started, with why', async () => {
  const w = await world(undefined, undefined, async () => { throw new Error('EIO: i/o error, read'); });
  try {
    await mkdir(join(w.base, 'projects'));
    const r = await w.p.create('Roto', { git: true });
    assert.equal(r.git, 'git');
    assert.equal(r.gitDetail, 'EIO: i/o error, read');
    assert.equal(r.project.name, 'Roto');
    assert.ok((await w.p.scan()).some((x) => x.path === r.project.path), 'in the list: a retry is not needed');
    // A retry would say it exists: the project is there, not lost.
    assert.equal(await codeOf(w.p.create('Roto')), 'exists');
  } finally { await w.cleanup(); }
});

test('the projects folder swapped for a link into a forbidden place between its check and the mkdir: refused, nothing left there', async () => {
  const w = await world();
  try {
    const dir = join(w.base, 'projects');
    await mkdir(dir);
    const e = await refusal(w.p.create('Uno', {
      beforeMkdir: async (p) => { if (p === join(dir, 'uno')) { await rename(dir, join(w.base, 'moved')); await symlink(w.secret, dir); } },
    }));
    assert.equal(e.code, 'bad-parent');
    assert.deepEqual(await readdir(w.secret), [], 'the folder made through the link is taken back');
    assert.equal((await w.p.scan()).some((x) => x.path.endsWith('uno')), false);
  } finally { await w.cleanup(); }
});

test('two levels of the projects folder to make, the first swapped for a link into a forbidden place between the mkdirs: the level made there is taken back', async () => {
  const w = await world((b) => join(b, 'projects', 'inner'));
  try {
    const first = join(w.base, 'projects');
    // The hook compares the path the product hands over: same folder, whatever its case or spelling.
    const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const e = await refusal(w.p.create('Uno', {
      beforeMkdir: async (p) => {
        if (same(p, join(first, 'inner'))) {
          await rename(first, join(w.base, 'moved'));
          await symlink(w.secret, first, 'dir');
        }
      },
    }));
    assert.equal(e.code, 'bad-parent');
    assert.deepEqual(await readdir(w.secret), [], 'no empty folder left in the forbidden place');
    // The link is not the folder this call made: it is left alone, and nothing of its target touched.
    assert.ok((await lstat(first)).isSymbolicLink(), 'the link is not ours: it stays');
  } finally { await w.cleanup(); }
});

test('a name that lands on a forbidden place inside an allowed projects folder: forbidden, there or not', async () => {
  // As ~/.config with «gh»: the projects folder is fine, its child `gh` is a forbidden place.
  const w = await world((b) => join(b, 'conf'), (b) => [join(b, 'conf', 'gh')]);
  try {
    await mkdir(join(w.base, 'conf'));
    assert.equal(await codeOf(w.p.create('GH')), 'forbidden', 'not there yet');
    await assert.rejects(lstat(join(w.base, 'conf', 'gh')), 'nothing made');
    await mkdir(join(w.base, 'conf', 'gh'));
    assert.equal(await codeOf(w.p.create('gh')), 'forbidden', 'there already: not «exists», never offered to open');
    assert.deepEqual(await readdir(join(w.base, 'conf', 'gh')), []);
    // Its neighbours are fine.
    assert.equal((await w.p.create('gh notas')).project.path, join(w.base, 'conf', 'gh-notas'));
  } finally { await w.cleanup(); }
});

test('git is asked about the projects folder only with Control de versiones on; an exception\'s detail is capped', async () => {
  const w = await world((b) => join(b, 'repo', 'projects'), undefined, async () => { throw new Error('x'.repeat(5000)); });
  try {
    // A projects folder inside a repository, with an author in git: the two things git would say.
    const repo = join(w.base, 'repo');
    await mkdir(join(repo, 'projects'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await writeFile(gitconfig, '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n');
    const on = await w.p.newPlace({ git: true });
    assert.equal(on.insideRepo, true, 'said before creating');
    assert.equal(on.gitIdentity, true);
    // Off: nothing is asked, both false.
    const off = await w.p.newPlace();
    assert.equal(off.insideRepo, false);
    assert.equal(off.gitIdentity, false);
    assert.equal(off.exists, true);
    // An initRepo that throws a long text: capped as git's own detail is.
    const r = await w.p.create('Largo', { git: true });
    assert.equal(r.git, 'git');
    assert.equal(r.gitDetail?.length, DETAIL_MAX);
  } finally {
    await writeFile(gitconfig, '');
    await w.cleanup();
  }
});

test('a projects folder inside a repository: told before, and «Iniciar git» then refuses inside-repo with the project made', async () => {
  const w = await world((b) => join(b, 'repo', 'work'));
  try {
    const repo = join(w.base, 'repo');
    await mkdir(repo);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    await writeFile(gitconfig, '[user]\n\tname = Ana Prueba\n\temail = ana@example.invalid\n');
    // Not made yet: asked of the nearest folder that is there (the repository itself).
    assert.equal((await w.p.newPlace({ git: true })).insideRepo, true);
    const r = await w.p.create('Dentro', { git: true });
    assert.equal(r.git, 'inside-repo');
    assert.deepEqual(await readdir(r.project.path), []);
    // Outside any repository: false.
    const w2 = await world();
    try {
      await mkdir(join(w2.base, 'projects'));
      assert.equal((await w2.p.newPlace({ git: true })).insideRepo, false);
    } finally { await w2.cleanup(); }
  } finally {
    await writeFile(gitconfig, '');
    await w.cleanup();
  }
});
