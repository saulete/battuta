import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

test('Ajustes › Papelera over HTTP: a file whose place is taken says so, and comes back as a copy next to it', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'docs'), { recursive: true });
  await writeFile(join(work, 'docs', 'acta.txt'), 'v1');
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  await mkdir(proj, { recursive: true });
  await writeFile(join(proj, '6b6b6b6b-0000-4000-8000-000000000001.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', cwd: work, entrypoint: 'cli', message: { role: 'user', content: 'Hola' } }) + '\n');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const pid = (await get<{ id: string; path: string }[]>('/api/projects')).find((p) => p.path === work)!.id;
    const panel = `/api/panel/project/${pid}`;
    const replace = async (text: string) => {
      const { etag } = await get<{ etag: string }>(`${panel}/fs/file?path=docs/acta.txt`);
      const r = await fetch(`${base}${panel}/fs/replace?path=docs/acta.txt&etag=${encodeURIComponent(etag)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new TextEncoder().encode(text) });
      return ((await r.json()) as { id: string }).id;
    };
    type Item = { id: string; kind: string; taken: boolean };

    // A deleted file whose place is free: «Restaurar», as always.
    const { id: gone } = (await (await post(`${panel}/fs/remove`, { path: 'docs/acta.txt' })).json()) as { id: string };
    assert.equal((await get<Item[]>('/api/trash')).find((x) => x.id === gone)?.taken, false);
    assert.equal((await post(`/api/trash/${gone}/restore`)).status, 200);
    assert.equal(await readFile(join(work, 'docs', 'acta.txt'), 'utf8'), 'v1');

    // «Reemplazar»: the previous version is in the trash, its place taken by the new one.
    const v1 = await replace('v2');
    const v2 = await replace('v3');
    const list = await get<Item[]>('/api/trash');
    assert.deepEqual(list.filter((x) => x.id === v1 || x.id === v2).map((x) => [x.kind, x.taken]), [['file', true], ['file', true]]);
    const clash = await post(`/api/trash/${v1}/restore`);
    assert.equal(clash.status, 409);
    assert.equal(((await clash.json()) as { error: string }).error, 'exists');

    // «Restaurar como copia»: next to it, the next one with the next name; never over anything.
    const a = await post(`/api/trash/${v1}/restore`, { asCopy: true });
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json(), { id: null, path: 'docs/acta (anterior).txt' });
    assert.deepEqual(await (await post(`/api/trash/${v2}/restore`, { asCopy: true })).json(), { id: null, path: 'docs/acta (anterior 2).txt' });
    assert.equal(await readFile(join(work, 'docs', 'acta.txt'), 'utf8'), 'v3');
    assert.equal(await readFile(join(work, 'docs', 'acta (anterior).txt'), 'utf8'), 'v1');
    assert.equal(await readFile(join(work, 'docs', 'acta (anterior 2).txt'), 'utf8'), 'v2');
    assert.equal((await get<Item[]>('/api/trash')).some((x) => x.id === v1 || x.id === v2), false, 'out of the trash');
    assert.equal((await post(`/api/trash/${v1}/restore`, { asCopy: true })).status, 404, 'once');
    assert.equal((await post(`/api/trash/x/restore`, { asCopy: 'yes' })).status, 400);
  } finally {
    await app.close();
    await cleanup();
  }
});
