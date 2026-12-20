import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lstat, mkdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { HttpError } from '../src/server/http.ts';
import { dashboardRoutes } from '../src/server/routes/dashboards.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import type { DashboardItem, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Paneles» over HTTP: a page a session makes is listed with its sheet and when it was read;
 * «Nuevo panel» opens a session whose first message Battuta writes, in the project, with no worktree.
 */
async function open(dir: string) {
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const work = join(await realpath(dir), 'tienda');
  const web = join(dir, 'web');
  for (const d of [home, claude, work, web]) await mkdir(d, { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: web, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  return { app, engine, work, get, post };
}

const CSV = 'fecha,importe\n2026-03-02,150\n2026-12-14,80\n';

test('a panel a session makes is in Paneles: its title, its sheet, when it was read; a sheet gone is said', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await writeFile(join(c.work, 'ventas.csv'), CSV);
    await writeFile(join(c.work, 'notas.md'), '# hola');
    assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
    assert.deepEqual(await (await c.get('/api/dashboards')).json(), { dashboards: [] });
    assert.equal((await c.post('/api/sessions', { cwd: c.work, text: 'Hola', permissionMode: 'default' })).status, 201);
    await until(() => c.engine.sessions.length === 1, 'the session started');
    const tool = c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!;
    await tool.run({ path: 'ventas.page.json', recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'text', text: 'Hola' }] }] } });
    const list = async () => ((await (await c.get('/api/dashboards')).json()) as { dashboards: DashboardItem[] }).dashboards;
    await until(async () => (await list()).length === 1, 'the panel listed');
    const [d] = await list();
    assert.equal(d!.title, 'Ventas');
    assert.equal(d!.file, 'ventas.csv');
    assert.equal(d!.row.projectPath, c.work);
    assert.ok(d!.readAt && !Number.isNaN(Date.parse(d!.readAt)));
    assert.equal(d!.sourceFound, true);
    assert.ok(d!.row.open, 'the reader can open it');
    await rm(join(c.work, 'ventas.csv'));
    assert.equal((await list())[0]!.sourceFound, false);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the sheets of a project: only spreadsheets, only of a project of this person', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await mkdir(join(c.work, 'datos'));
    await writeFile(join(c.work, 'datos', 'ventas.xlsx'), 'x');
    await writeFile(join(c.work, 'caja.csv'), CSV);
    await writeFile(join(c.work, 'notas.md'), '# hola');
    assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
    const r = await c.get(`/api/dashboards/sheets?project=${encodeURIComponent(c.work)}`);
    assert.deepEqual(await r.json(), { sheets: ['caja.csv', 'datos/ventas.xlsx'] });
    assert.equal((await c.get(`/api/dashboards/sheets?project=${encodeURIComponent(join(dir, 'otro'))}`)).status, 404);
    assert.equal((await c.get('/api/dashboards/sheets')).status, 400);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Nuevo panel» opens a session in the project, named so, its first message the person\'s words and Battuta\'s instructions after them', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await writeFile(join(c.work, 'ventas.csv'), CSV);
    await writeFile(join(c.work, 'notas.md'), '# hola');
    assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
    const made = await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'sheet', file: 'ventas.csv' }, want: 'ventas por mes' });
    assert.equal(made.status, 201);
    const { id } = (await made.json()) as { id: string };
    await until(() => c.engine.sessions.length === 1, 'the session started');
    const s = c.engine.sessions[0]!;
    assert.equal(s.opts.cwd, c.work, 'in the project itself: no worktree');
    const first = s.received[0] ?? s.delivered[0] ?? '';
    assert.match(shownUserText(first), /ventas\.csv: ventas por mes$/);
    assert.match(first, /create_page \{guide: "panel"\}/);
    const summary = ((await (await c.get('/api/sessions')).json()) as SessionSummary[]).find((x) => x.id === id)!;
    assert.match(summary.name, /· tienda$/, 'a clear name, not the first message');
    assert.equal(summary.battutaContext, true, 'the chat paints only the person\'s words');
    // Without a source, or a sheet not chosen yet: still a session, which asks.
    assert.equal((await c.post('/api/dashboards/new', { project: c.work })).status, 201);
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'sheet' } })).status, 201);
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'erp' } })).status, 400, 'a kind of source Battuta does not read yet');
    // A connected service (one of theirs, or not chosen yet), and a web or API (named or not).
    for (const source of [{ kind: 'connector', connector: 'analytics' }, { kind: 'connector' }, { kind: 'web', service: 'Holded' }, { kind: 'web' }]) {
      assert.equal((await c.post('/api/dashboards/new', { project: c.work, source })).status, 201, JSON.stringify(source));
    }
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'connector', connector: '../x' } })).status, 400, 'a connector\'s name, as connectors have them');
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'web', service: 'x'.repeat(81) } })).status, 400);
    // What is refused before any session.
    assert.equal((await c.post('/api/dashboards/new', { project: join(dir, 'otro') })).status, 404);
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'sheet', file: 'notas.md' } })).status, 400);
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'sheet', file: '../fuera.csv' } })).status, 400);
    assert.equal((await c.post('/api/dashboards/new', { project: c.work, source: { kind: 'sheet', file: 'no-esta.csv' } })).status, 400);
    assert.equal(c.engine.sessions.length, 7, "three of a file or none, four of a service or a web; nothing refused started one");
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a session in another project changes a panel by its title: a new version of the same panel, never over a change by hand', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const other = join(dir, 'otro');
    await mkdir(other);
    await writeFile(join(c.work, 'ventas.csv'), CSV);
    for (const p of [c.work, other]) assert.equal((await c.post('/api/projects', { path: p })).ok, true);
    assert.equal((await c.post('/api/sessions', { cwd: c.work, text: 'Hola', permissionMode: 'default' })).status, 201);
    await until(() => c.engine.sessions.length === 1, 'the first session');
    const blocks = (form: string) => [{ id: 'r', title: 'Resumen', blocks: [{ type: 'chart', title: 'Por mes', form, by: 'month', measure: { op: 'sum', column: 'importe' } }] }];
    await c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!.run({ path: 'ventas.page.json', recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: blocks('columns') } });
    const list = async () => ((await (await c.get('/api/dashboards')).json()) as { dashboards: DashboardItem[] }).dashboards;
    await until(async () => (await list()).length === 1, 'the panel listed');
    // Another session, in another project.
    assert.equal((await c.post('/api/sessions', { cwd: other, text: 'Hola', permissionMode: 'default' })).status, 201);
    await until(() => c.engine.sessions.length === 2, 'the second session');
    const tool = c.engine.sessions[1]!.opts.tools!.find((t) => t.name === 'create_page')!;
    const text = (r: Awaited<ReturnType<typeof tool.run>>) => (typeof r === 'string' ? r : r.text);
    const opened = text(await tool.run({ open: 'ventas' }));
    const id = /page: "([^"]+)"/.exec(opened)?.[1];
    assert.ok(id, opened);
    assert.ok(opened.includes(join(c.work, 'ventas.page.json')));
    const written = text(await tool.run({ page: id, recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: blocks('lines') }, replace: true }));
    assert.match(written, /new version of the same page/);
    await until(async () => ((await list())[0]?.row.versions?.length ?? 0) === 1, 'a second version of the same panel');
    const [d] = await list();
    assert.equal(d!.row.path, join(c.work, 'ventas.page.json'), 'the same panel, not a new one');
    assert.match(await readFile(join(c.work, 'ventas.page.json'), 'utf8'), /"form":"lines"/);
    // Changed by hand, then asked again: refused, the hand's change stays.
    const byHand = (await readFile(join(c.work, 'ventas.page.json'), 'utf8')).replace('"Ventas"', '"Ventas a mano"');
    await writeFile(join(c.work, 'ventas.page.json'), byHand);
    const refused = await tool.run({ page: d!.row.id, recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: blocks('bars') }, replace: true });
    assert.equal(typeof refused === 'string' ? false : refused.isError, true);
    assert.match(text(refused), /changed by hand/);
    assert.equal(await readFile(join(c.work, 'ventas.page.json'), 'utf8'), byHand);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Cambiar este panel» opens a session in the panel\'s project, named by it, with Battuta\'s context; an unknown panel is 404', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await writeFile(join(c.work, 'ventas.csv'), CSV);
    assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
    assert.equal((await c.post('/api/sessions', { cwd: c.work, text: 'Hola', permissionMode: 'default' })).status, 201);
    await until(() => c.engine.sessions.length === 1, 'the session started');
    await c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!.run({ path: 'ventas.page.json', recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: [{ id: 'r', title: 'R', blocks: [{ type: 'text', text: 'Hola' }] }] } });
    const list = async () => ((await (await c.get('/api/dashboards')).json()) as { dashboards: DashboardItem[] }).dashboards;
    await until(async () => (await list()).length === 1, 'the panel listed');
    const [d] = await list();
    const made = await c.post('/api/dashboards/change', { id: d!.row.id, want: 'la gráfica a todo el ancho' });
    assert.equal(made.status, 201);
    const { id } = (await made.json()) as { id: string };
    await until(() => c.engine.sessions.length === 2, 'the session started');
    const s = c.engine.sessions[1]!;
    assert.equal(s.opts.cwd, c.work, 'in the panel\'s project, no worktree');
    const first = s.received[0] ?? s.delivered[0] ?? '';
    assert.match(shownUserText(first), /«Ventas»: la gráfica a todo el ancho$/);
    assert.ok(first.includes(`create_page {open: "${d!.row.id}"}`), first);
    const summary = ((await (await c.get('/api/sessions')).json()) as SessionSummary[]).find((x) => x.id === id)!;
    assert.match(summary.name, /· Ventas$/);
    assert.equal(summary.battutaContext, true);
    assert.equal((await c.post('/api/dashboards/change', { id: 'no-existe' })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

/** A panel made by a session, listed: what «Borrar el panel» starts from. */
async function madePanel(c: Awaited<ReturnType<typeof open>>) {
  await writeFile(join(c.work, 'ventas.csv'), CSV);
  assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
  assert.equal((await c.post('/api/sessions', { cwd: c.work, text: 'Hola', permissionMode: 'default' })).status, 201);
  await until(() => c.engine.sessions.length === 1, 'the session started');
  await c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!.run({ path: 'ventas.page.json', recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: [{ id: 'r', title: 'R', blocks: [{ type: 'text', text: 'Hola' }] }] } });
  const list = async () => ((await (await c.get('/api/dashboards')).json()) as { dashboards: DashboardItem[] }).dashboards;
  await until(async () => (await list()).length === 1, 'the panel listed');
  return { list, panel: (await list())[0]! };
}

test('«Borrar el panel»: its file to Battuta\'s trash, out of Paneles and Entregables; restoring that entry brings it back whole', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { list, panel } = await madePanel(c);
    const file = join(c.work, 'ventas.page.json');
    const delivered = async () => ((await (await c.get('/api/deliverables?group=1')).json()) as { delivered: { id: string }[] }).delivered;
    assert.equal((await delivered()).length, 1);
    const r = await c.post('/api/dashboards/remove', { id: panel.row.id });
    assert.equal(r.status, 200);
    const { trashIds } = (await r.json()) as { trashIds: string[] };
    assert.equal(trashIds.length, 1, 'one entry: the panel\'s file');
    assert.deepEqual(await list(), []);
    assert.deepEqual(await delivered(), [], 'out of Entregables too');
    await assert.rejects(readFile(file), 'its file is in the trash, not in the project');
    const trash = (await (await c.get('/api/trash')).json()) as { id: string; kind: string; moved: { from: string }[] }[];
    const entry = trash.find((e) => e.id === trashIds[0]);
    assert.equal(entry?.kind, 'file', 'a file of the trash, as one deleted in Ficheros');
    assert.equal(entry?.moved[0]?.from, file);
    // «Deshacer» and Ajustes › Papelera both restore that entry.
    assert.equal((await c.post(`/api/trash/${trashIds[0]}/restore`, {})).status, 200);
    assert.match(await readFile(file, 'utf8'), /"Ventas"/);
    await until(async () => (await list()).length === 1, 'the panel back in Paneles');
    assert.equal((await delivered()).length, 1, 'and in Entregables');
    assert.equal((await c.post('/api/dashboards/remove', { id: 'no-existe' })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Borrar el panel» whose file is a link: the link goes to the trash, never the file it points to', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { list, panel } = await madePanel(c);
    const file = join(c.work, 'ventas.page.json');
    // The page's file turned into a link to another file of the project, with the same content.
    await mkdir(join(c.work, 'data'));
    const target = join(c.work, 'data', 'clientes.json');
    await rename(file, target);
    await symlink(join('data', 'clientes.json'), file);
    const r = await c.post('/api/dashboards/remove', { id: panel.row.id });
    assert.equal(r.status, 200);
    const { trashIds } = (await r.json()) as { trashIds: string[] };
    assert.match(await readFile(target, 'utf8'), /"Ventas"/, 'the file it pointed to stays where it was');
    await assert.rejects(lstat(file), 'the link itself left the project');
    assert.deepEqual(await list(), []);
    assert.equal((await c.post(`/api/trash/${trashIds[0]}/restore`, {})).status, 200);
    assert.equal((await lstat(file)).isSymbolicLink(), true, 'restored, it is the link again');
    assert.equal(await readlink(file), join('data', 'clientes.json'));
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Borrar el panel» names the routines that bring it up to date by name: they will not find it', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { panel } = await madePanel(c);
    const named = async () => ((await (await c.get(`/api/dashboards/routines?id=${encodeURIComponent(panel.row.id)}`)).json()) as { routines: string[] }).routines;
    assert.deepEqual(await named(), []);
    await c.app.routines.add({ name: 'Ventas al día', kind: 'script', command: ['battuta', 'page-refresh', 'Ventas'], schedule: '0 7 * * *', projectPath: c.work, notify: 'problems', missed: 'skip' });
    await c.app.routines.add({ name: 'Otra cosa', kind: 'script', command: ['battuta', 'page-refresh', 'Caja'], schedule: '0 7 * * *', projectPath: c.work, notify: 'problems', missed: 'skip' });
    await c.app.routines.add({ name: 'Por su fichero', kind: 'script', command: ['battuta', 'page-refresh', 'ventas.page.json'], schedule: '0 7 * * *', projectPath: c.work, notify: 'problems', missed: 'skip' });
    assert.deepEqual((await named()).sort(), ['Por su fichero', 'Ventas al día']);
    assert.equal((await c.get('/api/dashboards/routines?id=no-existe')).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Paneles off: its routes answer as a module that is off', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    assert.equal((await c.post('/api/modules', { id: 'dashboards', on: false })).status, 200);
    const off = await c.get('/api/dashboards');
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { error: 'module_disabled', module: 'dashboards' });
    assert.equal((await c.post('/api/dashboards/new', { project: c.work })).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a request of another person finds no panels, deletes none and opens no session', async () => {
  let made = 0;
  const routes = dashboardRoutes({
    list: async () => [], sheets: async () => [], create: async () => { made++; return 's'; }, change: async () => { made++; return 's'; },
    remove: async () => { made++; return { trashIds: ['t'] }; }, routines: async () => ['r'], owns: async () => false,
  });
  const call = async (method: string, path: string, body: unknown = {}, query = '') => {
    const route = routes.find((r) => r.method === method && r.path === path)!;
    let status = 0;
    const res = { headersSent: false, writeHead(s: number) { status = s; return this; }, setHeader() {}, end() {} } as unknown as ServerResponse;
    try {
      await route.handler({ req: {} as IncomingMessage, res, url: new URL(`http://x${path}${query}`), params: {}, body: async (s) => s.parse(body), raw: async () => Buffer.alloc(0) });
    } catch (e) {
      if (e instanceof HttpError) return e.status;
      throw e;
    }
    return status;
  };
  assert.equal(await call('GET', '/api/dashboards'), 404);
  assert.equal(await call('GET', '/api/dashboards/sheets', {}, '?project=/p'), 404);
  assert.equal(await call('POST', '/api/dashboards/new', { project: '/p' }), 404);
  assert.equal(await call('POST', '/api/dashboards/change', { id: 'x' }), 404);
  assert.equal(await call('POST', '/api/dashboards/remove', { id: 'x' }), 404, 'another person never deletes a panel');
  assert.equal(await call('GET', '/api/dashboards/routines', {}, '?id=x'), 404);
  assert.equal(made, 0);
});
