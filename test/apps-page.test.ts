import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildWeb, writeAppsStamp } from '../scripts/web-build.ts';
import { CHANGED_SINCE, NOT_IN_PAGE, pageApps, readBuildStamp } from '../src/system/build-stamp.ts';
import { buildsOwnPage, prepareApps } from '../src/wiring/apps.ts';
import type { AppState } from '../src/shared/api/state.ts';
import { startCore } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';

/**
 * An app's screens in the page (docs/spec.md, «Aplicaciones»): the build takes the apps the
 * installation names, with the page's own preact and its only door, leaves out one whose icon is not
 * Battuta's, and says in its stamp what it read of each. At start, an app the page served lacks (or
 * has old) does not start and its projects fail closed, unless Battuta builds its own page, which it
 * then does first.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));

/** The example app copied outside the repository, with a preact of its own that must never be bundled. */
async function exampleOutside(dir: string, name: string, manifest: (m: Record<string, unknown>) => Record<string, unknown> = (m) => m): Promise<string> {
  const folder = join(dir, name);
  await cp(EXAMPLE, folder, { recursive: true });
  const own = join(folder, 'node_modules', 'preact');
  await mkdir(own, { recursive: true });
  await writeFile(join(own, 'package.json'), JSON.stringify({ name: 'preact', version: '0.0.0', main: 'index.js', exports: { '.': './index.js', './jsx-runtime': './index.js', './hooks': './index.js' } }));
  await writeFile(join(own, 'index.js'), 'export const SECOND_PREACT_COPY = true; export const jsx = () => null, jsxs = () => null, Fragment = null, h = () => null;\n');
  const file = join(folder, 'battuta-app.json');
  await writeFile(file, JSON.stringify(manifest(JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>)));
  return realpath(folder);
}

test('the build: an installed app\'s screen with the page\'s own preact; one with an icon Battuta lacks, left out and said', async () => {
  const { dir, cleanup } = await tempDir('battuta-apps-page-');
  try {
    const good = await exampleOutside(dir, 'ejemplo');
    const badIcon = await exampleOutside(dir, 'otra', (m) => ({ ...m, id: 'otra-app', icon: 'unicorn', projectsFolder: 'Otras' }));
    // Made for contract 9, it takes `RailSub`, which draws nothing since 10: it is still in the page.
    const oldDoor = await exampleOutside(dir, 'puerta-vieja', (m) => ({ ...m, id: 'puerta-vieja', contract: 9, projectsFolder: 'Viejas' }));
    const oldPage = join(oldDoor, 'page', 'index.tsx');
    await writeFile(oldPage, `import { RailSub } from '@battuta/app-kit/web';\nconsole.log(RailSub);\n${await readFile(oldPage, 'utf8')}`);
    // One that takes a name the door never had: only it is out, never the page.
    const noPiece = await exampleOutside(dir, 'sin-pieza', (m) => ({ ...m, id: 'sin-pieza', projectsFolder: 'Sin-pieza' }));
    const noPage = join(noPiece, 'page', 'index.tsx');
    await writeFile(noPage, `import { NoSuchPiece } from '@battuta/app-kit/web';\nconsole.log(NoSuchPiece);\n${await readFile(noPage, 'utf8')}`);
    const out = join(dir, 'web');
    await mkdir(out);
    const r = await buildWeb({ root: ROOT, outdir: out, env: { ...process.env, BATTUTA_HOME: join(dir, 'datos'), BATTUTA_APP_PATHS: [good, badIcon, oldDoor, noPiece, 'relativa'].join(delimiter), BATTUTA_EXTENSION: undefined } });
    const app = await readFile(join(out, 'app.js'), 'utf8');
    assert.match(app, /example-screen/, 'its screen is in the page');
    const chunks = await Promise.all((await readdir(out)).filter((f) => f.endsWith('.js')).map((f) => readFile(join(out, f), 'utf8')));
    assert.ok(!chunks.some((c) => c.includes('SECOND_PREACT_COPY')), 'the app gets the page\'s preact, never its own');
    assert.deepEqual(r.built.map((b) => [b.id, b.folder]), [['example', good], ['puerta-vieja', oldDoor]]);
    assert.ok(r.built[0]!.files.includes(join(good, 'page', 'index.tsx')) && r.built[0]!.files.includes(join(good, 'battuta-app.json')));
    assert.ok(r.built[0]!.files.includes(join(good, 'templates', 'index.ts')) && r.built[0]!.files.includes(join(good, 'templates', 'views.tsx')), 'its templates and their views are in what the stamp watches');
    // Its template in the page (a page of it is its own) and in the box, with its view and only its words for pages.
    assert.match(app, /example-notes/);
    const box = await readFile(join(out, 'page-engine.js'), 'utf8');
    assert.match(box, /example-notes/);
    assert.match(box, /No hay notas en esta pesta/);
    assert.ok(!box.includes('Hola desde la aplicaci'), 'the box carries none of its other texts');
    assert.ok(!box.includes('SECOND_PREACT_COPY'));
    assert.ok(!r.built[0]!.files.some((f) => f.includes('node_modules')));
    assert.deepEqual(r.left.map((l) => l.folder).sort(), [badIcon, noPiece, 'relativa'].sort());
    assert.match(r.left.find((l) => l.folder === noPiece)!.problem, /page.index\.tsx.*NoSuchPiece/s, 'it says which name, and where');
    assert.match(r.left.find((l) => l.folder === badIcon)!.problem, /icon «unicorn» is not one of Battuta's/);
    const stamp = await readBuildStamp(out);
    assert.deepEqual(stamp?.apps, r.built);
    assert.deepEqual(stamp?.left, r.left);
    // The stamp alone (the test kit's) says the same as the build.
    const alone = join(dir, 'solo');
    await mkdir(alone);
    await writeAppsStamp(ROOT, alone, { BATTUTA_HOME: join(dir, 'datos'), BATTUTA_APP_PATHS: [good, badIcon, oldDoor].join(delimiter) });
    assert.deepEqual((await readBuildStamp(alone))?.apps, r.built);
  } finally { await cleanup(); }
});

test('the page served and an app\'s screens: built, not built, changed since, left out at build, and one no longer installed', async () => {
  const { dir, cleanup } = await tempDir('battuta-apps-page-');
  try {
    const app = await exampleOutside(dir, 'ejemplo');
    const web = join(dir, 'web');
    await mkdir(web);
    const want = [{ id: 'example', folder: app }];
    assert.deepEqual([...(await pageApps(web, want)).problems], [['example', NOT_IN_PAGE]], 'no stamp: a page built without it');
    await writeAppsStamp(ROOT, web, { BATTUTA_HOME: join(dir, 'datos'), BATTUTA_APP_PATHS: app });
    assert.deepEqual(await pageApps(web, want), { problems: new Map(), rebuild: false });
    assert.deepEqual(await pageApps(web, []), { problems: new Map(), rebuild: true }, 'the page has an app no longer installed');
    await writeFile(join(app, 'page', 'index.tsx'), `${await readFile(join(app, 'page', 'index.tsx'), 'utf8')}\n// changed\n`);
    assert.deepEqual(await pageApps(web, want), { problems: new Map([['example', CHANGED_SINCE]]), rebuild: true });
    const manifest = join(app, 'battuta-app.json');
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"dashboards"', '"unicorn"'));
    await writeAppsStamp(ROOT, web, { BATTUTA_HOME: join(dir, 'datos'), BATTUTA_APP_PATHS: app });
    const left = await pageApps(web, want);
    assert.match(left.problems.get('example')!, /built without it: its icon «unicorn»/);
    assert.equal(left.rebuild, false, 'left out, the same: building again would leave it out again');
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"unicorn"', '"dashboards"'));
    assert.equal((await pageApps(web, want)).rebuild, true, 'its manifest changed: building again may take it');
  } finally { await cleanup(); }
});

test('the build reads only what is inside an app\'s folder: a file elsewhere, a link that leads out, or a folder it may not be in leave it out; its own packages are in its stamp', async () => {
  const { dir, cleanup } = await tempDir('battuta-apps-page-');
  try {
    const page = async (folder: string, head: string) => {
      const file = join(folder, 'page', 'index.tsx');
      await writeFile(file, `${head}\n${await readFile(file, 'utf8')}`);
    };
    await mkdir(join(dir, 'shared'));
    await writeFile(join(dir, 'shared', 'out.ts'), 'export const out = 1;\n');
    // An app that imports a file beside its folder.
    const beside = await exampleOutside(dir, 'al-lado', (m) => ({ ...m, id: 'al-lado' }));
    await page(beside, `import { out } from '../../shared/out.ts';\nconsole.log(out);`);
    // An app with a file of its own that is a link to one outside.
    const linked = await exampleOutside(dir, 'enlazada', (m) => ({ ...m, id: 'enlazada' }));
    await symlink(join(dir, 'shared', 'out.ts'), join(linked, 'page', 'out.ts'));
    await page(linked, `import { out } from './out.ts';\nconsole.log(out);`);
    // An app with a package of its own, in its folder.
    const own = await exampleOutside(dir, 'propia', (m) => ({ ...m, id: 'propia' }));
    await mkdir(join(own, 'node_modules', 'fmt'), { recursive: true });
    await writeFile(join(own, 'node_modules', 'fmt', 'package.json'), JSON.stringify({ name: 'fmt', version: '1.0.0', main: 'index.js' }));
    await writeFile(join(own, 'node_modules', 'fmt', 'index.js'), 'export const fmt = (x) => String(x);\n');
    await page(own, `import { fmt } from 'fmt';\nconsole.log(fmt(1));`);
    // An app inside the projects folder: the start refuses it, so the build does too.
    const clones = join(dir, 'Proyectos');
    await mkdir(clones);
    const inProjects = await exampleOutside(clones, 'en-proyectos', (m) => ({ ...m, id: 'en-proyectos' }));
    // Templates that take the page's door (they also run on the server and in the box), and views
    // that take it (the box has no state and no requests): both left out.
    const prepend = async (file: string, head: string) => { await writeFile(file, `${head}\n${await readFile(file, 'utf8')}`); };
    const pageInTemplates = await exampleOutside(dir, 'plantillas-pagina', (m) => ({ ...m, id: 'plantillas-pagina' }));
    await prepend(join(pageInTemplates, 'templates', 'index.ts'), `import { go } from '@battuta/app-kit/web';\nconsole.log(go);`);
    const pageInViews = await exampleOutside(dir, 'vistas-pagina', (m) => ({ ...m, id: 'vistas-pagina' }));
    await prepend(join(pageInViews, 'templates', 'views.tsx'), `import { go } from '@battuta/app-kit/web';\nconsole.log(go);`);

    const web = join(dir, 'web');
    await mkdir(web);
    const env = { BATTUTA_HOME: join(dir, 'datos'), BATTUTA_CLONE_DIR: clones, BATTUTA_APP_PATHS: [beside, linked, own, inProjects, pageInTemplates, pageInViews].join(delimiter) };
    await writeAppsStamp(ROOT, web, env);
    const stamp = (await readBuildStamp(web))!;
    assert.deepEqual(stamp.apps.map((a) => a.id), ['propia']);
    const fmt = join(own, 'node_modules', 'fmt', 'index.js');
    assert.ok(stamp.apps[0]!.files.includes(fmt), 'its own package is in its stamp');
    const why = new Map(stamp.left.map((l) => [l.folder, l.problem]));
    assert.match(why.get(beside)!, /screens read .*shared.out\.ts, outside its folder/);
    assert.match(why.get(linked)!, /screens read .*shared.out\.ts, outside its folder/);
    assert.match(why.get(inProjects)!, /inside the data folder or the projects folder/);
    assert.match(why.get(pageInTemplates)!, /@battuta\/app-kit\/web/);
    assert.match(why.get(pageInViews)!, /@battuta\/app-kit\/web/);
    // The one left out for a file beside it: building again would leave it out, until its page changes.
    const both = [{ id: 'propia', folder: own }, { id: 'al-lado', folder: beside }];
    assert.equal((await pageApps(web, both)).rebuild, false);
    await writeFile(join(beside, 'page', 'index.tsx'), (await readFile(join(beside, 'page', 'index.tsx'), 'utf8')).split('\n').slice(2).join('\n'));
    assert.equal((await pageApps(web, both)).rebuild, true);
    // A change in its package: the page has old screens.
    await writeFile(fmt, 'export const fmt = (x) => `#${x}`;\n');
    assert.equal((await pageApps(web, both)).problems.get('propia'), CHANGED_SINCE);
  } finally { await cleanup(); }
});

test('Battuta builds the page it serves at start only from source, alone, without an extension and serving its own', () => {
  for (const install of ['source', 'app', 'container'] as const) {
    for (const extension of [false, true]) {
      for (const tenancy of [false, true]) {
        for (const webRoot of [false, true]) {
          const want = install === 'source' && !extension && !tenancy && !webRoot;
          assert.equal(buildsOwnPage({ install, extension, tenancy, webRoot }), want, JSON.stringify({ install, extension, tenancy, webRoot }));
        }
      }
    }
  }
});

test('at start: a page without its screens, given to Battuta, leaves the app not ready and its projects closed', async () => {
  const { dir, cleanup } = await tempDir('battuta-apps-page-');
  let c = await startCore(dir, { apps: [EXAMPLE], modulesOn: ['example'] });
  try {
    const made = await c.post('/api/example/projects', { title: 'Caso', folder: 'caso-1' });
    assert.equal(made.status, 201);
    const { path: own } = (await made.json()) as { path: string };
    await c.close();
    c = await startCore(dir, { apps: [EXAMPLE], again: true, pageWithoutApps: true });
    const s = (await (await c.get('/api/state')).json()) as AppState;
    assert.deepEqual(s.apps?.installed.map((a) => [a.id, a.state, a.problem]), [['example', 'failed', NOT_IN_PAGE]], 'Estado says why');
    const refused = await c.post('/api/sessions', { cwd: own, text: 'Hola', permissionMode: 'default' });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: string }).error, 'app-unknown');
    assert.equal((await c.get('/api/example/hello')).status, 404, 'its routes are not there');
  } finally {
    await c.close();
    await cleanup();
  }
});

test('at start: Battuta that builds its own page builds it first with the app; one that does not, never', async () => {
  const { dir, cleanup } = await tempDir('battuta-apps-page-');
  try {
    const app = await exampleOutside(dir, 'ejemplo');
    // A folder the start refuses (inside its data folder): the build it asks for never gets it.
    const refused = await exampleOutside(join(dir, 'data'), 'rechazada', (m) => ({ ...m, id: 'rechazada' }));
    const web = join(dir, 'web');
    // A checkout whose page build only writes the stamp of the apps it is given (the real one takes longer, and the same stamp).
    const self = join(dir, 'checkout');
    await mkdir(join(self, 'scripts'), { recursive: true });
    await writeFile(join(self, 'scripts', 'build-web.ts'), [
      `import { mkdir, writeFile } from 'node:fs/promises';`,
      // As a file:// URL: an import of a Windows path would be read as a URL whose scheme is its drive.
      `import { writeAppsStamp } from ${JSON.stringify(pathToFileURL(join(ROOT, 'scripts', 'web-build.ts')).href)};`,
      `await mkdir(${JSON.stringify(web)}, { recursive: true });`,
      `await writeFile(${JSON.stringify(join(dir, 'given.json'))}, JSON.stringify([process.env.BATTUTA_APP_PATHS, process.env.BATTUTA_EXTENSION]));`,
      `await writeAppsStamp(${JSON.stringify(ROOT)}, ${JSON.stringify(web)}, { BATTUTA_HOME: ${JSON.stringify(join(dir, 'datos'))}, BATTUTA_APP_PATHS: process.env.BATTUTA_APP_PATHS });`,
    ].join('\n'));
    const prepare = (mayBuild: boolean) => prepareApps({ env: { BATTUTA_HOME: join(dir, 'datos'), BATTUTA_APP_PATHS: [app, refused].join(delimiter) }, extensionApps: [], outside: [join(dir, 'data')], extensionRoutes: [], page: { webRoot: web, selfRoot: self, mayBuild } });
    assert.equal((await prepare(false)).found[0]?.pageProblem, NOT_IN_PAGE, 'not its own page: never built at start');
    assert.equal(await readBuildStamp(web), null);
    assert.equal((await prepare(true)).found[0]?.pageProblem, undefined, 'its own page: built first');
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'given.json'), 'utf8')), [app, ''], 'only the folders the start took, and no extension');
    assert.deepEqual((await readBuildStamp(web))?.apps.map((a) => a.id), ['example']);
  } finally { await cleanup(); }
});
