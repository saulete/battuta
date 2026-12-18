import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Páginas» over HTTP: a session makes a page with create_page, Entregables keeps it, the box is
 * served closed, and an opened page whose spreadsheet changed becomes a new version of the same row.
 */
async function open(dir: string) {
  const home = join(dir, 'home');
  const claude = join(dir, 'claude');
  const work = join(await realpath(dir), 'work');
  const web = join(dir, 'web');
  for (const d of [home, claude, work, web]) await mkdir(d, { recursive: true });
  // The engine as the page build leaves it: one script and one style sheet.
  await writeFile(join(web, 'page-engine.js'), 'document.title = "</script>";');
  await writeFile(join(web, 'page-engine.css'), 'body { margin: 0 }');
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: web, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  return { app, engine, work, base, h: { 'x-battuta-session': session, 'content-type': 'application/json' } };
}

const CSV = 'fecha,importe\n2026-03-02,150\n2026-12-14,80\n';

test('the box is served closed: its own script only, sandboxed, no network, framed only by Battuta', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const r = await fetch(`${c.base}/page-frame`);
    assert.equal(r.status, 200);
    const csp = r.headers.get('content-security-policy') ?? '';
    for (const part of ['sandbox allow-scripts', "default-src 'none'", "connect-src 'none'", "frame-ancestors 'self'"]) assert.ok(csp.includes(part), part);
    assert.ok(!csp.includes('allow-same-origin'));
    assert.equal(r.headers.get('x-frame-options'), null);
    const html = await r.text();
    assert.match(html, /<div id="page-root"><\/div>/);
    assert.ok(!html.includes('"</script>"'), 'the script cannot close its own tag');
    // Another site cannot pull it in.
    const cross = await fetch(`${c.base}/page-frame`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' } });
    assert.equal(cross.status, 403);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a session makes a page; opened after its sheet changed, it is a new version of the same deliverable', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await writeFile(join(c.work, 'ventas.csv'), CSV);
    assert.equal((await fetch(`${c.base}/api/projects`, { method: 'POST', headers: c.h, body: JSON.stringify({ path: c.work }) })).ok, true);
    const created = await fetch(`${c.base}/api/sessions`, { method: 'POST', headers: c.h, body: JSON.stringify({ cwd: c.work, text: 'Hola', permissionMode: 'default' }) });
    assert.equal(created.status, 201);
    await until(() => c.engine.sessions.length === 1, 'the session started');
    const tool = c.engine.sessions[0]!.opts.tools!.find((t) => t.name === 'create_page')!;
    const answer = await tool.run({
      path: 'panel.page.json',
      recipe: { template: 'panel', title: 'Ventas', source: { file: 'ventas.csv' }, date: 'fecha', tabs: [{ id: 'r', title: 'Resumen', blocks: [{ type: 'text', text: 'Hola' }] }] },
    });
    assert.match(typeof answer === 'string' ? answer : answer.text, /^shown: /);
    const rowOf = async () => {
      const v = (await (await fetch(`${c.base}/api/deliverables?group=1&brief=1`, { headers: c.h })).json()) as { delivered: { id: string; path: string; auto?: true; versions?: unknown[] }[] };
      return v.delivered.find((r) => r.path.endsWith('panel.page.json'));
    };
    await until(async () => !!(await rowOf()), 'the page kept in Entregables');
    const row = (await rowOf())!;
    const refresh = async (id: string) => (await fetch(`${c.base}/api/deliverables/page-refresh`, { method: 'POST', headers: c.h, body: JSON.stringify({ id }) }));
    assert.deepEqual(await (await refresh(row.id)).json(), { state: 'fresh' });
    await writeFile(join(c.work, 'ventas.csv'), `${CSV}2026-12-15,20\n`);
    assert.deepEqual(await (await refresh(row.id)).json(), { state: 'refreshed' });
    await until(async () => ((await rowOf())?.versions?.length ?? 0) === 1, 'a second version of the same row');
    // An automatic version: within Entregables' budgets, and it expires as they do.
    assert.equal((await rowOf())?.auto, true);
    assert.equal((await refresh('no-such-row')).status, 404);
    // Without a session, nothing.
    assert.equal((await fetch(`${c.base}/api/deliverables/page-refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: row.id }) })).status, 401);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
