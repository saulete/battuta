import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppRecord, appStore, checkManifest, makeKit, reservedIds, routesProblem, type KitServices } from '../src/core/apps/index.ts';
import { HttpError, octetStream, sendEmpty, sendJson } from '../src/server/http.ts';
import { BATTUTA_TOOLS } from '../src/shared/mcp-tools.ts';
import { CONTRACT_VERSION } from '../src/core/extension.ts';
import { prepareApps } from '../src/wiring/apps.ts';
import type { AppState } from '../src/shared/api/state.ts';
import type { DataStore } from '../src/core/data-store.ts';
import { startCore } from './app-kit/index.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * The app contract (docs/spec.md, «Aplicaciones»), end to end with the example app of
 * test/fixtures/apps/example: installed by the installation only, its route behind the person's
 * sign-in and its module, its tools and note only for the sessions of the projects it owns, which it
 * holds to its limits; with the app gone its projects fail closed and nothing of its data is touched,
 * and installed again it picks everything up. All the data is invented.
 */

const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));
const manifest = async () => JSON.parse(await readFile(join(EXAMPLE, 'battuta-app.json'), 'utf8')) as Record<string, unknown>;
const text = (out: unknown) => (typeof out === 'string' ? out : (out as { text: string }).text);

test('an app\'s tool never takes the name of a core tool, to say how far it reaches or to go without a card', () => {
  const core = new Set(BATTUTA_TOOLS);
  assert.equal(routesProblem('example', { reach: { example_note: 'inside' }, freeTools: ['example_note'] }, core), null);
  assert.match(routesProblem('example', { reach: { create_task: 'inside' } }, core)!, /name of one of Battuta's own/);
  assert.match(routesProblem('example', { reach: { example_note: 'inside' }, freeTools: ['send_to_session'] }, core)!, /name of one of Battuta's own/);
});

test('the kit an app gets and the door of core/apps: their names are fixed (a removed or renamed one needs a new contract)', async () => {
  const services = Object.fromEntries(['session', 'startSession', 'projectsChanged', 'keep', 'versions', 'eraseVersions', 'eraser', 'documentText', 'convert', 'pageFrame', 'fetch', 'mail', 'http'].map((k) => [k, k === 'mail' ? { accounts: () => [], leaveDraft: async () => ({}) } : () => null])) as unknown as KitServices;
  const kit = makeKit({
    manifest: (await manifest()) as never, person: { id: 'p', name: 'P' }, dataRoot: '/d', store: null, record: new AppRecord('/d', () => '/p'), projectsFolder: () => '/p',
    makeProject: async () => ({ path: '/p/x', id: 'x' }), publish: () => {}, on: () => true, limitsChanged: () => {}, services: { ...services, http: { HttpError, sendJson, sendEmpty, octetStream } },
  });
  assert.deepEqual(Object.keys(kit).sort(), [
    'checkPage', 'contract', 'convert', 'dataFolder', 'deliverables', 'documentText', 'erase', 'fetch', 'http', 'id', 'langOf', 'limitsChanged', 'mail', 'now', 'on', 'pageFile', 'pdf', 'person',
    'projects', 'publish', 'sessions', 'store', 't', 'z',
  ]);
  assert.deepEqual(Object.keys(kit.projects).sort(), ['changed', 'create', 'owned']);
  assert.deepEqual(Object.keys(kit.sessions).sort(), ['start', 'view']);
  assert.deepEqual(Object.keys(kit.deliverables).sort(), ['erase', 'keep', 'versions']);
  assert.deepEqual(Object.keys(kit.mail).sort(), ['accounts', 'leaveDraft']);
  assert.deepEqual(Object.keys(kit.http).sort(), ['HttpError', 'octetStream', 'sendEmpty', 'sendJson']);
  const door = await import('../src/core/apps/index.ts');
  assert.deepEqual(Object.keys(door).sort(), ['API_SEGMENTS', 'APPS_FILE', 'APP_CONTRACT_OLDEST', 'APP_ID', 'APP_MANIFEST', 'AppRecord', 'AppRegistry', 'AppUnknown', 'FORMER_BUILT_IN', 'PAGE_SCREENS', 'PROJECTS_FOLDER', 'appStore', 'checkManifest', 'makeKit', 'reservedIds', 'routesProblem', 'seedFormerApps', 'toolActivity']);
});

test('after a prepared restart, a session of an app\'s project resumes once its app has started, however slowly; it is never closed for it', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await startCore(dir, { apps: [EXAMPLE], modulesOn: ['example'] });
  let id = '';
  try {
    const { path: own } = (await (await c.post('/api/example/projects', { title: 'Caso', folder: 'caso-r' })).json()) as { path: string };
    ({ id } = (await (await c.post('/api/sessions', { cwd: own, text: 'Hola', permissionMode: 'default' })).json()) as { id: string });
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === id), 'its session started');
    run.release();
    await until(async () => ((await (await c.get(`/api/sessions/${id}`)).json()) as { summary: { state: string } }).summary.state === 'idle', 'idle');
  } finally { await c.close(); }
  // As a prepared restart leaves it: marked to go on by itself; and the app slow to start.
  const file = join(dir, 'home', 'sessions.json');
  const saved = JSON.parse(await readFile(file, 'utf8')) as { restartDone?: unknown; sessions: Record<string, unknown>[] };
  saved.restartDone = { id: 'r1', at: Date.now() - 60_000 };
  for (const s of saved.sessions) if (s.id === id) Object.assign(s, { interruptedByRestart: true, stoppedForRestart: true, resumeAfterRestart: { id: 'r1' } });
  await writeFile(file, JSON.stringify(saved));
  await mkdir(join(dir, 'home', 'example'), { recursive: true });
  await writeFile(join(dir, 'home', 'example', 'start-slowly'), '');
  c = await startCore(dir, { apps: [EXAMPLE], again: true });
  try {
    // The app starts in 1.5 s: a short cap says it failed rather than waiting the whole minute.
    await until(() => c.engine.sessions.find((s) => s.opts.sessionId === id), 'resumed once its app started', 20_000);
    const v = (await (await c.get(`/api/sessions/${id}`)).json()) as { summary: { status: string } };
    assert.equal(v.summary.status, 'open', 'never closed for it');
  } finally { await c.close(); await cleanup(); }
});

test('a manifest: its id is not one of Battuta\'s names, its contract is one this core speaks, its folder name is fixed', async () => {
  const reserved = reservedIds();
  const m = await manifest();
  assert.equal(typeof checkManifest(m, reserved), 'object');
  for (const id of ['sessions', 'trash', 'mail', 'dashboards', 'design', 'chats', 'page-frame']) assert.match(String(checkManifest({ ...m, id }, reserved)), /one of Battuta's own names/, id);
  // The app that came with Battuta before the contract is no core name: an installed one takes its id.
  assert.equal(reserved.has('inteligencia'), false);
  assert.equal(typeof checkManifest({ ...m, id: 'inteligencia', projectsFolder: 'Inteligencia' }, reserved), 'object');
  // A description up to 400 characters, a name up to 200.
  const long = 'x'.repeat(300);
  assert.equal(typeof checkManifest({ ...m, descriptions: { es: long, en: long } }, reserved), 'object');
  assert.match(String(checkManifest({ ...m, descriptions: { es: 'x'.repeat(401), en: 'y' } }, reserved)), /descriptions\.es/);
  assert.match(String(checkManifest({ ...m, names: { es: long, en: 'y' } }, reserved)), /names\.es/);
  assert.match(String(checkManifest({ ...m, id: 'Ejemplo' }, reserved)), /lower-case/);
  assert.match(String(checkManifest({ ...m, contract: 99 }, reserved)), /update Battuta/);
  // 9 adds the kit's `pdf` and `pageFile`: an app made for 8 still loads with what it had.
  assert.equal(CONTRACT_VERSION, 10);
  assert.equal(m.contract, 8);
  assert.equal(typeof checkManifest({ ...m, contract: 9 }, reserved), 'object');
  assert.equal(typeof checkManifest({ ...m, contract: 10 }, reserved), 'object');
  assert.match(String(checkManifest({ ...m, contract: 11 }, reserved)), /made for contract 11; this Battuta speaks contract 10/);
  assert.match(String(checkManifest({ ...m, contract: 7 }, reserved)), /before apps existed/);
  assert.match(String(checkManifest({ ...m, projectsFolder: '../fuera' }, reserved)), /projects folder/);
  assert.match(String(checkManifest({ ...m, server: '../outside.ts' }, reserved)), /not valid/);
  assert.match(String(checkManifest({ ...m, extra: 1 }, reserved)), /not valid/);
});

test('apps.json: missing is empty; unreadable is never replaced, and every project in a subfolder of the projects folder fails closed', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const projects = join(dir, 'proyectos');
    const r = new AppRecord(dir, () => projects);
    await r.load();
    assert.equal(r.problem(), null);
    assert.equal(r.ownerOf(join(projects, 'Ejemplos', 'uno')), undefined);
    await r.remember('example', { projectsFolder: 'Ejemplos', limits: true });
    await r.claim('example', join(projects, 'suelto'));
    assert.equal(r.ownerOf(join(projects, 'Ejemplos', 'uno')), 'example');
    assert.equal(r.ownerOf(join(projects, 'suelto')), 'example');
    assert.equal(r.ownerOf(join(projects, 'otro')), undefined);

    await writeFile(join(dir, 'apps.json'), '{ not json');
    const broken = new AppRecord(dir, () => projects);
    await broken.load();
    assert.notEqual(broken.problem(), null);
    assert.throws(() => broken.ownerOf(join(projects, 'Ejemplos', 'uno')), /apps-record/);
    assert.throws(() => broken.ownerOf(join(projects, 'Cualquiera', 'dos')), /apps-record/);
    assert.equal(broken.ownerOf(join(projects, 'otro')), undefined, 'a plain project goes on');
    await assert.rejects(broken.remember('example', { projectsFolder: 'Ejemplos', limits: true }), /not written until it is repaired/);
    assert.equal(await readFile(join(dir, 'apps.json'), 'utf8'), '{ not json', 'never replaced with an empty one');
  } finally { await cleanup(); }
});

test('an app\'s store is only its own spaces', async () => {
  const calls: string[] = [];
  const store = { kind: 'sqlite', backups: 'core', open: async (s: { name: string }) => { calls.push(s.name); }, find: async () => [], batch: async () => [] } as unknown as DataStore;
  const mine = appStore(store, 'example');
  await mine.open({ name: 'app.example.notes', fields: {} });
  await assert.rejects(mine.open({ name: 'tasks.items', fields: {} }), /not under app\.example\./);
  await assert.rejects(mine.find({ person: { id: 'p', name: 'P' }, actor: { kind: 'app', id: 'example' } }, 'app.other.rows'), /not under/);
  await assert.rejects(mine.batch({ person: { id: 'p', name: 'P' }, actor: { kind: 'app', id: 'example' } }, [{ op: 'find', space: 'mail.messages' }]), /not under/);
  assert.deepEqual(calls, ['app.example.notes']);
});

test('folders named for apps: relative, reserved, inside the data folder or brought twice are refused; an extension route under an app\'s path stops the start', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const data = join(dir, 'data');
    const inData = join(data, 'apps', 'example');
    await mkdir(inData, { recursive: true });
    await cp(EXAMPLE, inData, { recursive: true });
    const reservedApp = join(dir, 'mail-app');
    await cp(EXAMPLE, reservedApp, { recursive: true });
    await writeFile(join(reservedApp, 'battuta-app.json'), JSON.stringify({ ...(await manifest()), id: 'mail', projectsFolder: 'Correos' }));
    // The id of the app that came with Battuta before the contract is free: installed, it is taken.
    const former = join(dir, 'inteligencia-app');
    await cp(EXAMPLE, former, { recursive: true });
    await writeFile(join(former, 'battuta-app.json'), JSON.stringify({ ...(await manifest()), id: 'inteligencia', projectsFolder: 'Inteligencia', messages: undefined }));
    const twice = join(dir, 'twice');
    await cp(EXAMPLE, twice, { recursive: true });
    const p = await prepareApps({ env: { BATTUTA_APP_PATHS: ['relativa/app', reservedApp, former, inData, EXAMPLE, twice].join(process.platform === 'win32' ? ';' : ':') }, extensionApps: [], outside: [data, join(dir, 'proyectos')], extensionRoutes: [] });
    assert.deepEqual(p.found.map((f) => f.manifest.id), ['inteligencia', 'example'], 'in the order named');
    const why = Object.fromEntries(p.refused.map((r) => [r.folder, r.problem]));
    assert.match(why['relativa/app']!, /not an absolute path/);
    assert.match(why[reservedApp]!, /one of Battuta's own names/, 'an external app named like a core module is refused, and nothing is closed for it');
    assert.match(why[inData]!, /inside the data folder/);
    assert.match(why[twice]!, /already brings the app «example»/);
    await assert.rejects(prepareApps({ env: { BATTUTA_APP_PATHS: EXAMPLE }, extensionApps: [], outside: [data], extensionRoutes: [{ method: 'GET', path: '/api/example/x', access: 'session', handler: async () => {} }] }), /under the app «example»/);
  } finally { await cleanup(); }
});

test('the example app end to end: its route, its projects, its tools and limits; gone, its projects close and its data stays; back, it picks everything up', async () => {
  const { dir, cleanup } = await tempDir();
  let c = await startCore(dir, { apps: [EXAMPLE], modulesOn: ['example'] });
  try {
    // Its route, for the signed-in person, and the core's sign-in in front of it.
    const hello = await c.get('/api/example/hello');
    assert.equal(hello.status, 200);
    assert.deepEqual(await hello.json(), { hello: 'Hello from the example app', person: c.app.principal.id, on: true });
    assert.equal((await fetch(`${c.base}/api/example/hello`)).status, 401);
    const state = (await (await c.get('/api/state')).json()) as AppState;
    assert.deepEqual(state.apps?.installed.map((a) => [a.id, a.state]), [['example', 'ready']]);

    // A project it owns: in its own folder, known as its own.
    const made = await c.post('/api/example/projects', { title: 'Caso de prueba', folder: 'caso-1' });
    assert.equal(made.status, 201);
    const { path: own } = (await made.json()) as { path: string };
    assert.equal(own, join(c.clones, 'Ejemplos', 'caso-1'));
    const listed = (await (await c.get('/api/projects')).json()) as { path: string; app?: string }[];
    assert.equal(listed.find((p) => p.path === own)?.app, 'example');
    assert.equal((await c.post('/api/example/notes', { text: 'nota uno' })).status, 201);

    // Its session gets its tools and note, and is held to its limits on Battuta's tools too.
    const other = join(c.clones, 'otro');
    await mkdir(other, { recursive: true });
    assert.equal((await c.post('/api/projects', { path: other })).ok, true);
    assert.equal((await c.post('/api/defaults', { model: 'claude/haiku' })).status, 200);
    const inApp = (await (await c.post('/api/sessions', { cwd: own, text: 'Hola', permissionMode: 'default' })).json()) as { id: string };
    const plain = (await (await c.post('/api/sessions', { cwd: other, text: 'Hola', permissionMode: 'default' })).json()) as { id: string };
    const run = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === inApp.id), 'its session started');
    const plainRun = await until(() => c.engine.sessions.find((s) => s.opts.sessionId === plain.id), 'the other started');
    assert.deepEqual(run.opts.limits, { web: false, model: null }, 'the engine keeps its limits');
    // Launched with no model (the page sends none for an app's project): limits without a list of models keep the person's default.
    assert.ok(plainRun.opts.model, 'the default reaches a plain session');
    assert.equal(run.opts.model, plainRun.opts.model, 'and the app\'s session the same');
    assert.match(run.opts.startContext ?? '', /a project of the example app/);
    const tool = (name: string) => c.toolsOf(inApp.id).find((t) => t.name === name);
    assert.match(text(await tool('example_note')!.run({})), /example project/);
    assert.equal(text(await tool('example_fetch')!.run({ url: 'https://example.com' })), 'fetched https://example.com', 'a held tool runs inside its limits');
    assert.match(text(await tool('mail_draft')!.run({ to: ['a@example.com'], subject: 'x', body: 'y' })), /would take its text out/);
    assert.match(text(await tool('create_task')!.run({ text: 'x', project: other })), /stay in its own project/);
    assert.equal(c.toolsOf(plain.id).some((t) => t.name.startsWith('example_')), false, 'another project\'s session has none of its tools');

    // Its module off: its route and tools go; its limits still hold.
    assert.equal((await c.post('/api/modules', { id: 'example', on: false })).ok, true);
    const off = await c.get('/api/example/hello');
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'example' });
    assert.match(text(await tool('example_note')!.run({})), /turned off/);
    await c.close();

    // Gone: its projects fail closed; nothing of its data is touched.
    c = await startCore(dir, { again: true });
    const s2 = (await (await c.get('/api/state')).json()) as AppState;
    assert.deepEqual(s2.apps?.missing, ['example']);
    const refused = await c.post('/api/sessions', { cwd: own, text: 'Hola', permissionMode: 'default' });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: string }).error, 'app-unknown');
    assert.deepEqual(await readdir(join(c.clones, 'Ejemplos')), ['caso-1']);
    assert.equal((await c.get('/api/example/hello')).status, 404);
    await c.close();

    // Back: everything as it was.
    c = await startCore(dir, { apps: [EXAMPLE], again: true });
    assert.equal((await c.post('/api/modules', { id: 'example', on: true })).ok, true);
    assert.deepEqual(((await (await c.get('/api/example/notes')).json()) as { notes: string[] }).notes, ['nota uno']);
    assert.equal((await c.post('/api/sessions', { cwd: own, text: 'Hola', permissionMode: 'default' })).ok, true);
  } finally {
    await c.close();
    await cleanup();
  }
});
