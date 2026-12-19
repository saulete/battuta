import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appCopiesRoot, copyAppFolder, CopyRefused } from '../src/system/app-copies.ts';
import type { AppState } from '../src/shared/api/state.ts';
import { startCore } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';

/**
 * Installing an app from Ajustes › Módulos (docs/spec.md, «Aplicaciones»): a copy of a folder of this
 * machine, read first as the start reads it, loaded at the next start next to `BATTUTA_APP_PATHS`,
 * updated from its folder again and removed with its projects kept, closed. Never with an extension.
 * All the data is invented.
 */

const PROBE = fileURLToPath(new URL('./fixtures/apps/probe', import.meta.url));
const HELD = fileURLToPath(new URL('./fixtures/apps/held', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));
const posix = process.platform !== 'win32';

type Core = Awaited<ReturnType<typeof startCore>>;
const appsOf = async (c: Core) => ((await (await c.get('/api/state')).json()) as AppState).apps!;
const install = async (c: Core, folder: string) => { const r = await c.post('/api/apps/install', { folder }); return { status: r.status, body: (await r.json()) as { id?: string; error?: string; vars?: Record<string, unknown>; restart?: unknown } }; };
const exists = (p: string) => lstat(p).then(() => true, () => false);

/** An app folder of its own, to change: the probe app with `change` applied to its manifest. */
async function appFolder(at: string, change: (m: Record<string, unknown>) => void = () => {}, from = PROBE): Promise<string> {
  await cp(from, at, { recursive: true });
  const file = join(at, 'battuta-app.json');
  const m = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  change(m);
  await writeFile(file, JSON.stringify(m));
  return at;
}

test('installed from the page: copied, loaded at the next start with BATTUTA_APP_PATHS, updated from its folder, removed with its projects kept closed', async () => {
  const { dir, cleanup } = await tempDir();
  const source = await appFolder(join(dir, 'fuente', 'sonda'));
  let c = await startCore(dir, { apps: [HELD] });
  try {
    const r = await install(c, source);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.id, 'probe');
    assert.ok('restart' in r.body, 'it says how the page restarts Battuta');
    const v = await appsOf(c);
    assert.equal(v.installs?.installable, true);
    assert.deepEqual(v.installs?.copies.map((x) => [x.id, x.source]), [['probe', await realpath(source)]]);
    assert.deepEqual(v.installs?.pending, ['probe'], 'it applies at the next start');
    assert.ok(!v.installed.some((a) => a.id === 'probe'), 'not loaded before a restart');
    const copy = join(appCopiesRoot(c.home), 'probe');
    assert.ok(await exists(join(copy, 'battuta-app.json')), 'a copy, in Battuta\'s own folder');
    assert.equal((await lstat(copy)).isSymbolicLink(), false, 'never a link');
    assert.equal((await install(c, source)).body.error, 'already', 'installed once');
  } finally { await c.close(); }

  c = await startCore(dir, { apps: [HELD], again: true });
  let project = '';
  try {
    const v = await appsOf(c);
    assert.deepEqual(v.installed.map((a) => [a.id, a.state]).sort(), [['held', 'ready'], ['probe', 'ready']], 'the copy loads next to BATTUTA_APP_PATHS');
    assert.deepEqual(v.installs?.pending, []);
    assert.equal((await c.post('/api/modules', { id: 'probe', on: true })).status, 200);
    ({ path: project } = (await (await c.post('/api/probe/projects', { title: 'Caso', folder: 'caso-1' })).json()) as { path: string });
    assert.ok(project);
    // Its folder gone: said, nothing changes.
    await rename(source, `${source}-movida`);
    const gone = await c.post('/api/apps/probe/update', {});
    assert.equal(gone.status, 400);
    assert.equal(((await gone.json()) as { error: string }).error, 'source-gone');
    await rename(`${source}-movida`, source);
    // Changed there: copied again.
    const file = join(source, 'battuta-app.json');
    const m = JSON.parse(await readFile(file, 'utf8')) as { descriptions: { es: string } };
    m.descriptions.es = 'Una sonda cambiada en su carpeta.';
    await writeFile(file, JSON.stringify(m));
    assert.equal((await c.post('/api/apps/probe/update', {})).status, 200);
    assert.deepEqual((await appsOf(c)).installs?.pending, ['probe']);
  } finally { await c.close(); }

  c = await startCore(dir, { apps: [HELD], again: true });
  try {
    const v = await appsOf(c);
    assert.equal(v.installed.find((a) => a.id === 'probe')?.descriptions?.es, 'Una sonda cambiada en su carpeta.', 'the update loaded');
    assert.equal((await c.post('/api/apps/probe/uninstall', {})).status, 200);
    assert.equal(await exists(join(appCopiesRoot(c.home), 'probe')), false, 'the copy is removed');
    assert.equal(await exists(source), true, 'its folder stays where it was');
    assert.equal((await c.post('/api/apps/probe/uninstall', {})).status, 404);
  } finally { await c.close(); }

  c = await startCore(dir, { apps: [HELD], again: true });
  try {
    const v = await appsOf(c);
    assert.ok(!v.installed.some((a) => a.id === 'probe'));
    assert.deepEqual(v.missing, ['probe'], 'this data folder had it: its projects stay closed');
    assert.equal((await stat(project)).isDirectory(), true, 'its project stays');
    const s = await c.post('/api/sessions', { cwd: project, text: 'Hola', permissionMode: 'default' });
    assert.equal(s.status, 409, 'its project starts no session while it is not installed');
  } finally { await c.close(); await cleanup(); }
});

test('each refusal is said when installing, and nothing is copied', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await startCore(dir, { apps: [HELD] });
  try {
    const at = (name: string) => join(dir, 'fuentes', name);
    const refused = async (folder: string, error: string, why: string) => {
      const r = await install(c, folder);
      assert.equal(r.body.error, error, `${why}: ${JSON.stringify(r.body)}`);
      assert.equal(r.status, 400, why);
      return r.body.vars ?? {};
    };
    await refused('fuentes/sonda', 'not-there', 'a relative path');
    await refused(at('no-existe'), 'not-there', 'a folder that is not there');
    await mkdir(at('vacia'), { recursive: true });
    await refused(at('vacia'), 'no-manifest', 'a folder without battuta-app.json');
    const newer = await refused(await appFolder(at('nueva'), (m) => { m.contract = 99; }), 'newer-contract', 'made for a newer contract');
    assert.equal(newer.contract, 99);
    const own = await refused(await appFolder(at('nombre'), (m) => { m.id = 'tasks'; }), 'invalid', 'an id of the core');
    assert.match(String(own.detail), /Battuta's own names/);
    const named = await refused(await appFolder(at('retenida'), () => {}, HELD), 'already', 'already named in BATTUTA_APP_PATHS');
    assert.equal(named.how, 'named');
    await refused(await appFolder(at('choque'), (m) => { m.id = 'other'; m.projectsFolder = 'Retenidos'; }), 'invalid', 'another app keeps its projects there');
    await refused(await appFolder(join(c.home, 'dentro')), 'inside-battuta', 'inside the data folder');
    await writeFile(join(dir, 'battuta-app.json'), await readFile(join(PROBE, 'battuta-app.json')));
    await refused(dir, 'inside-battuta', 'a folder that holds the projects folder and the data folder');
    await refused(EXAMPLE, 'needs-page-build', 'screens, where Battuta does not build its own page');
    if (posix) {
      const outside = join(dir, 'fuera.ts');
      await writeFile(outside, 'export {};\n');
      const entry = await appFolder(at('entrada'));
      await rm(join(entry, 'server', 'index.ts'));
      await symlink(outside, join(entry, 'server', 'index.ts'));
      await refused(entry, 'invalid', 'an entry that leads outside its folder');
      const link = await appFolder(at('enlace'));
      await symlink(outside, join(link, 'notas.ts'));
      const v = await refused(link, 'link', 'a link that leads outside its folder');
      assert.equal(v.path, 'notas.ts');
    }
    for (const id of ['__proto__', 'constructor', 'held']) {
      assert.equal((await c.post(`/api/apps/${id}/uninstall`, {})).status, 404, `${id}: only a copy is removed`);
      assert.equal((await c.post(`/api/apps/${id}/update`, {})).status, 404, `${id}: only a copy is updated`);
    }
    assert.deepEqual((await readdir(appCopiesRoot(c.home)).catch(() => [] as string[])).filter((n) => !n.startsWith('.')), [], 'nothing copied');
    assert.deepEqual((await appsOf(c)).installs?.copies, []);
  } finally { await c.close(); await cleanup(); }
});

test('with an extension, the page installs nothing: refused on the server', async () => {
  const { dir, cleanup } = await tempDir();
  const ext = join(dir, 'extension.mjs');
  // One person behind a minimal multi-user layer, as test/api-close.test.ts has it.
  await writeFile(ext, `export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: { identity: { current: () => me }, data: { forPrincipal: () => ctx.env.EXT_HOME }, launcher: { launch: async () => ({ code: 0 }) }, audit: { record: async () => {} } },
    auth: { people: async () => me, onePersonSignIn: true },
  };
}
`);
  const c = await startCore(dir, { env: { BATTUTA_EXTENSION: ext, EXT_HOME: join(dir, 'people', 'p1') } });
  try {
    assert.equal((await appsOf(c)).installs?.installable, false);
    const r = await install(c, await appFolder(join(dir, 'fuente', 'sonda')));
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'extension');
    assert.equal(await exists(join(appCopiesRoot(c.home), 'probe')), false);
  } finally { await c.close(); await cleanup(); }
});

test('a data folder from before, or an installed.json that cannot be read: the installation\'s apps load as before', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await startCore(dir, { apps: [HELD] });
  try {
    const v = await appsOf(c);
    assert.deepEqual(v.installs?.copies, []);
    assert.deepEqual(v.refused, []);
    assert.equal(await exists(appCopiesRoot(c.home)), false, 'nothing made until something is installed');
  } finally { await c.close(); }
  await mkdir(appCopiesRoot(join(dir, 'home')), { recursive: true });
  await writeFile(join(appCopiesRoot(join(dir, 'home')), 'installed.json'), '{ roto');
  c = await startCore(dir, { apps: [HELD], again: true });
  try {
    const v = await appsOf(c);
    assert.deepEqual(v.installed.map((a) => a.id), ['held']);
    assert.match(v.refused[0]?.problem ?? '', /installed\.json cannot be read/, 'Estado says it');
    const r = await install(c, await appFolder(join(dir, 'fuente', 'sonda')));
    assert.equal(r.body.error, 'record', 'never written over until it is repaired');
    assert.equal(await readFile(join(appCopiesRoot(c.home), 'installed.json'), 'utf8'), '{ roto');
  } finally { await c.close(); await cleanup(); }
});

test('the copy holds no link: one to a file inside becomes the file, any other refuses it; .git stays out', { skip: !posix }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const src = await appFolder(join(dir, 'src'));
    await mkdir(join(src, '.git'));
    await writeFile(join(src, '.git', 'HEAD'), 'ref: x\n');
    await symlink(join(src, 'battuta-app.json'), join(src, 'copia.json'));
    await copyAppFolder(src, join(dir, 'a'));
    assert.equal((await lstat(join(dir, 'a', 'copia.json'))).isFile(), true, 'a link to a file inside: the file');
    assert.equal(await exists(join(dir, 'a', '.git')), false);
    await symlink(join(src, 'server'), join(src, 'carpeta'));
    await assert.rejects(copyAppFolder(src, join(dir, 'b')), (e) => e instanceof CopyRefused && e.code === 'link' && e.path === 'carpeta');
    assert.equal(await exists(join(dir, 'b')), false, 'a refused copy leaves nothing');
    await assert.rejects(copyAppFolder(await appFolder(join(dir, 'grande')), join(dir, 'c'), { files: 1, bytes: 1e9 }), (e) => e instanceof CopyRefused && e.code === 'too-big');
  } finally { await cleanup(); }
});
