import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

// A project's description, in Markdown, kept in the person's projects.json (never in the
// project's folder), read on its own so the list of projects stays light.

test('a description is saved, read, emptied and limited; it lives in Battuta\'s data, not in the folder', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const home = join(base, 'home');
  const app = await createApp({ env: { HOME: join(base, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), PATH: process.env.PATH }, port: 0, webRoot: base, engine: new FakeEngine() });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const description = async (id: string) => ((await (await fetch(`${url}/api/projects/${id}/description`, { headers: h })).json()) as { description: string | null }).description;
  try {
    await mkdir(join(base, 'work', 'tienda'), { recursive: true });
    const made = (await (await post('/api/projects', { path: join(base, 'work', 'tienda') })).json()) as { id: string; path: string };
    assert.equal(await description(made.id), null, 'none until one is written');
    assert.equal((await post(`/api/projects/${made.id}`, { description: '# Tienda\n\nLos **pedidos** de la tienda.' })).status, 204);
    assert.equal(await description(made.id), '# Tienda\n\nLos **pedidos** de la tienda.');
    // In the person's projects.json, never a file in the project's folder.
    assert.match(await readFile(join(home, 'projects.json'), 'utf8'), /Los \*\*pedidos\*\*/);
    // Not in the list: it stays light.
    const list = (await (await fetch(`${url}/api/projects`, { headers: h })).json()) as Record<string, unknown>[];
    assert.equal('description' in list.find((p) => p.id === made.id)!, false);
    // Emptied: kept as empty (a Mi Espacio or a demo emptied stays empty, not back to its default).
    assert.equal((await post(`/api/projects/${made.id}`, { description: '' })).status, 204);
    assert.equal(await description(made.id), '');
    // Over the limit: refused, the old one kept.
    assert.equal((await post(`/api/projects/${made.id}`, { description: 'x'.repeat(4001) })).status, 400);
    assert.equal(await description(made.id), '');
    assert.equal((await fetch(`${url}/api/projects/nope/description`, { headers: h })).status, 404);
  } finally {
    await app.close();
    await cleanup();
  }
});
