import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { DashboardItem } from '../src/shared/api.ts';
import type { PageFile } from '../src/shared/pages/types.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A panel changed outside any session (its file written by hand or by another program): Paneles picks
 * the change up as Entregables does when it is opened, and «Poner al día» and `battuta page-refresh`
 * bring the panel up to date from what its file holds, never from an older kept copy.
 */
async function open(dir: string) {
  const home = join(dir, 'home');
  const work = join(await realpath(dir), 'tienda');
  for (const d of [home, join(dir, 'claude'), work, join(dir, 'web')]) await mkdir(d, { recursive: true });
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: join(dir, 'web'), engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const post = (path: string, body: unknown, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { app, engine, work, get, post };
}

const recipe = (title: string, text: string) => ({ template: 'panel', title, source: { file: 'ventas.csv' }, date: 'fecha', tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'text', text }] }] });

/** The page file rewritten from outside, its time a little later than the copy's. */
async function rewrite(path: string, change: (p: PageFile) => PageFile): Promise<void> {
  const p = JSON.parse(await readFile(path, 'utf8')) as PageFile;
  await writeFile(path, JSON.stringify(change(p)));
  const later = new Date(Date.now() + 5000);
  await utimes(path, later, later);
}

test('a panel changed outside a session: Paneles shows the change when opened, and page-refresh brings it up to date from the file', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await writeFile(join(c.work, 'ventas.csv'), 'fecha,importe\n2026-03-02,150\n');
    assert.equal((await c.post('/api/projects', { path: c.work })).ok, true);
    assert.equal((await c.post('/api/sessions', { cwd: c.work, text: 'Hola', permissionMode: 'default' })).status, 201);
    await until(() => c.engine.sessions.length === 1, 'the session started');
    const tool = c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!;
    await tool.run({ path: 'ventas.page.json', recipe: recipe('Ventas', 'Hola') });
    const list = async () => ((await (await c.get('/api/dashboards')).json()) as { dashboards: DashboardItem[] }).dashboards;
    await until(async () => (await list())[0]?.title === 'Ventas', 'the panel listed');
    const file = (await list())[0]!.row.path;

    // 1. Written by hand: the next listing of Paneles keeps it, and the list after it shows it.
    await rewrite(file, (p) => ({ ...p, recipe: recipe('Ventas nuevas', 'Escrito a mano') as PageFile['recipe'] }));
    await until(async () => (await list())[0]?.title === 'Ventas nuevas', 'Paneles shows the panel as its file is now');
    const shown = (await list())[0]!;
    const o = shown.row.open as { kind: string; id: string; path: string };
    const page = await (await c.get(`/api/panel/${o.kind}/${o.id}/fs/raw?path=${encodeURIComponent(o.path)}`)).text();
    assert.match(page, /Escrito a mano/, 'the panel opened is the new one');

    // 2. Changed again, and its spreadsheet too: page-refresh takes the file's recipe, then reads the sheet.
    await rewrite(file, (p) => ({ ...p, recipe: recipe('Ventas nuevas', 'Otra vez a mano') as PageFile['recipe'] }));
    await writeFile(join(c.work, 'ventas.csv'), 'fecha,importe\n2026-03-02,150\n2026-12-14,80\n');
    const later = new Date(Date.now() + 10_000);
    await utimes(join(c.work, 'ventas.csv'), later, later);
    const r = await c.post('/api/pages/refresh-named', { q: 'Ventas nuevas' }, { 'x-battuta-token': c.app.token });
    const said = (await r.json()) as { ok: boolean; text: string };
    assert.equal(said.ok, true, said.text);
    const now = JSON.parse(await readFile(file, 'utf8')) as PageFile & { data: { sheet: { rows: unknown[] } } };
    assert.match(JSON.stringify(now.recipe), /Otra vez a mano/, 'the recipe written by hand stays');
    assert.match(JSON.stringify(now.data), /2026-12-14/, 'brought up to date from it: the new row read');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
