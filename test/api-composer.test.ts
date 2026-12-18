import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { MAX_ATTACHMENT } from '../src/system/attachments.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('the box: models and sign-in from Claude Code, the session’s commands, @ files, drafts, attachments; a closed queue becomes a draft', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(join(work, 'src'), { recursive: true });
  await writeFile(join(work, 'src', 'carrito.ts'), 'x');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;

    assert.deepEqual(await get('/api/catalog'), { models: [], account: null }, 'nothing known before a process starts');
    // Ajustes › General.
    assert.equal((await post('/api/settings/general', { theme: 'dark', language: 'en' })).status, 204);
    const g = await get<{ theme: string; language: string; dataDir: string }>('/api/settings/general');
    assert.deepEqual([g.theme, g.language, g.dataDir], ['dark', 'en', join(dir, 'home')]);
    assert.equal((await get<{ lang: string }>('/api/state')).lang, 'en');
    assert.equal((await post('/api/settings/general', { cloneDir: 'relative/dir' })).status, 400);
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await get<{ models: unknown[] }>('/api/catalog')).models.length > 0);
    const cat = await get<{ models: { value: string; efforts: string[] }[]; account: Record<string, unknown> }>('/api/catalog');
    assert.deepEqual(cat.account, { apiKeySource: null, apiProvider: 'firstParty' }, 'where it signs in, never the plan');
    // The session's «/» menu: what Battuta knows plus what its process reports, each name once.
    const menu = (await get<{ name: string; group: string }[]>(`/api/sessions/${id}/commands`));
    assert.ok(['compact', 'review'].every((n) => menu.some((c) => c.name === n && c.group === 'assistant')));
    assert.equal(menu.length, new Set(menu.map((c) => c.name)).size);
    assert.deepEqual(await get(`/api/sessions/${id}/find?q=carr`), ['src/carrito.ts']);
    // «@» follows Ficheros: dot names and what git ignores only when what is typed starts with a dot.
    await mkdir(join(work, '.github'), { recursive: true });
    await mkdir(join(work, 'dist'), { recursive: true });
    await writeFile(join(work, '.github', 'ci.yml'), 'x');
    await writeFile(join(work, '.env'), 'A=1');
    await writeFile(join(work, '.gitignore'), 'dist/\n.env\n');
    await writeFile(join(work, 'dist', 'carrito.js'), 'x');
    await new Promise((r) => setTimeout(r, 5100)); // the list is kept a few seconds per folder
    assert.deepEqual(await get(`/api/sessions/${id}/find?q=carr`), ['src/carrito.ts'], 'not what git ignores');
    assert.deepEqual(await get(`/api/sessions/${id}/find?q=ci`), [], 'not a dot folder');
    assert.deepEqual(await get(`/api/sessions/${id}/find?q=.github`), ['.github/ci.yml'], 'typed with a dot: the hidden ones too');
    assert.deepEqual(await get(`/api/sessions/${id}/find?q=.env`), ['.env'], 'even one git ignores');
    assert.equal((await fetch(`${base}/api/sessions/nope/find?q=x`, { headers: h })).status, 404);

    assert.equal((await post(`/api/drafts/${id}`, { text: 'a medias' })).status, 204);
    assert.deepEqual(await get('/api/drafts'), { [id]: 'a medias' });
    await post(`/api/drafts/${id}`, { text: '' });
    assert.deepEqual(await get('/api/drafts'), {});

    const up = await fetch(`${base}/api/sessions/${id}/attachments?name=${encodeURIComponent('../../evil name.png')}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2, 3]) });
    assert.equal(up.status, 201);
    const { path } = (await up.json()) as { path: string };
    assert.ok(path.startsWith(join(dir, 'home', 'attachments', id)), path);
    assert.ok(!path.includes('..'));
    assert.deepEqual([...(await readFile(path))], [1, 2, 3]);
    assert.equal((await fetch(`${base}/api/sessions/${id}/attachments?name=x`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array(MAX_ATTACHMENT + 1) })).status, 413);
    assert.equal((await fetch(`${base}/api/sessions/${id}/attachments?name=x`, { method: 'POST', headers: h, body: '{}' })).status, 415);
    // The box that starts a session attaches before the session exists.
    const early = await fetch(`${base}/api/attachments?name=${encodeURIComponent('../captura.png')}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array([4, 5]) });
    assert.equal(early.status, 201);
    const first = ((await early.json()) as { path: string }).path;
    assert.ok(first.startsWith(join(dir, 'home', 'attachments', 'new')), first);
    assert.deepEqual([...(await readFile(first))], [4, 5]);
    assert.equal((await fetch(`${base}/api/attachments?name=x`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array([1]) })).status, 401);

    // The fake turn is held: a message «after» waits in the queue; closing returns it to the box.
    await post(`/api/sessions/${id}/messages`, { text: 'luego esto', mode: 'after' });
    await post(`/api/sessions/${id}/close`);
    await until(async () => (await get<Record<string, string>>('/api/drafts'))[id] === 'luego esto');
  } finally {
    await app.close();
    await cleanup();
  }
});
