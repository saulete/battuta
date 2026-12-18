import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeDocx } from '../scripts/demo-office.ts';
import { tempDir } from './helpers.ts';

async function open(dir: string) {
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, home, base, post, get };
}

test('Documental over HTTP: a pass in the worker, hits of a project that open in Ficheros, Estado; checked queries; off answers module_disabled', async () => {
  const { dir, cleanup } = await tempDir();
  await mkdir(join(dir, 'informes', 'documentos'), { recursive: true });
  const folder = await realpath(join(dir, 'informes'));
  await writeFile(join(folder, 'documentos', 'acta.docx'), makeDocx([{ h: 1, text: 'Acta de la reunión' }, { p: ['Adelantar la campaña de abrigos.'] }]));
  await writeFile(join(folder, 'ventas.md'), '# Ventas\n\nLos abrigos se venden bien en otoño.\n');
  await writeFile(join(folder, '.env'), 'TOKEN=MARCADOR-API-SECRETO\n');
  await mkdir(join(dir, 'home'), { recursive: true });
  // A settings file of before Módulos: Desarrollo, with Documental on.
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1 }));
  const c = await open(dir);
  try {
    assert.equal((await fetch(`${c.base}/api/search/documents?q=abrigos`)).status, 401);
    const p = (await (await c.post('/api/projects', { path: folder })).json()) as { id: string; path: string };
    await c.app.documents.pass();
    const hits = (await (await c.get('/api/search/documents?q=abrigo')).json()) as { projectId: string; path: string; name: string; snippet: string; hits: number }[];
    assert.deepEqual(hits.map((x) => [x.projectId, x.path, x.name]).sort(), [[p.id, 'documentos/acta.docx', 'acta.docx'], [p.id, 'ventas.md', 'ventas.md']]);
    assert.ok(hits.every((x) => /\u0002abrigos\u0003/.test(x.snippet)));
    // The same rules as the conversations: two letters at least, 500 at most, a sane limit.
    const short = await c.get('/api/search/documents?q=a');
    assert.equal(short.status, 200);
    assert.deepEqual(await short.json(), []);
    assert.equal((await c.get(`/api/search/documents?q=${'a'.repeat(501)}`)).status, 400);
    assert.equal(((await (await c.get('/api/search/documents?q=abrigos&limit=1')).json()) as unknown[]).length, 1);
    const st = (await (await c.get('/api/search/documents/status')).json()) as { documents: number; bytes: number; lastPass: number | null };
    assert.equal(st.documents, 2);
    assert.ok(st.bytes > 0 && st.lastPass! > 0);
    // In BATTUTA_HOME, apart from the conversations' index; never with what is hidden.
    const file = join(c.home, 'docs.sqlite');
    assert.ok(existsSync(file));
    assert.ok(!(await readFile(file)).includes('MARCADOR-API-SECRETO'));
    // Off: its routes answer module_disabled, and no pass runs.
    assert.equal((await c.post('/api/modules', { id: 'documents', on: false })).status, 200);
    for (const path of ['/api/search/documents?q=abrigos', '/api/search/documents/status']) {
      const r = await c.get(path);
      assert.equal(r.status, 404);
      assert.deepEqual(await r.json(), { error: 'module_disabled', module: 'documents' });
    }
    await writeFile(join(folder, 'nuevo.md'), 'abrigos nuevos\n');
    await c.app.documents.pass();
    assert.equal(c.app.documents.status().documents, 2, 'nothing read while off');
    // Conversations' search is Núcleo: it stays.
    assert.equal((await c.get('/api/search?q=abrigos')).status, 200);
    // On again: what was kept is there, and the next pass reads what changed meanwhile.
    assert.equal((await c.post('/api/modules', { id: 'documents', on: true })).status, 200);
    await c.app.documents.pass();
    assert.equal(c.app.documents.status().documents, 3);
  } finally {
    await c.app.close();
    await cleanup();
  }
});
