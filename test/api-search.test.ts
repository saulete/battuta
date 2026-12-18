import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('over HTTP: search across conversations, ⌘K files and branches, Uso, Remote Control', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'tienda');
  await mkdir(join(work, 'src'), { recursive: true });
  await writeFile(join(work, 'src', 'carrito.ts'), 'export {}\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
  const claude = join(dir, 'claude');
  const slug = join(claude, 'projects', '-tienda');
  await mkdir(slug, { recursive: true });
  const outside = '44444444-4444-4444-8444-444444444444';
  const L = (o: Record<string, unknown>) => JSON.stringify(o);
  await writeFile(join(slug, `${outside}.jsonl`), [
    L({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'El cupón de otoño falla en el carrito' } }),
    L({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: work, timestamp: new Date().toISOString(), message: { id: 'm1', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Lo miro' }], usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
  ].join('\n') + '\n');
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;

    assert.equal((await fetch(`${base}/api/search?q=otono`)).status, 401);
    // The master token reaches the context and usage of a session too: unknown ids are 404, not 401.
    const master = { 'x-battuta-token': app.token };
    for (const path of ['/api/sessions/nope/context', '/api/sessions/nope/usage']) {
      assert.notEqual((await fetch(`${base}${path}`, { headers: master })).status, 401, path);
    }
    // Before the first whole pass: searches and Uso say what they lack, never a silent nothing.
    assert.equal((await get<{ indexing: boolean }>('/api/search?q=otono')).indexing, true);
    assert.equal((await get<{ partial?: boolean }>('/api/usage?range=week')).partial, true);
    await app.reindex();
    const found = await get<{ hits: { sessionId: string; kind: string; snippet: string; projectPath: string }[]; indexing: boolean }>(`/api/search?q=${encodeURIComponent('otono carr')}`);
    assert.equal(found.indexing, false, 'a whole pass ended');
    const hits = found.hits;
    assert.deepEqual(hits.map((x) => [x.sessionId, x.kind]), [[outside, 'outside']]);
    assert.match(hits[0]!.snippet, /otoño/);
    assert.deepEqual(await get('/api/search?q=o'), { hits: [], indexing: false }, 'two letters at least');

    const projects = await get<{ id: string; path: string }[]>('/api/projects');
    const pid = projects.find((p) => p.path.endsWith('tienda'))!.id;
    assert.deepEqual(await get(`/api/projects/${pid}/find?q=carr`), { files: ['src/carrito.ts'], branches: [] });
    // Ficheros: find by name, upload (never over a file), download as bytes; nothing outside.
    assert.deepEqual(await get(`/api/panel/project/${pid}/fs/find?q=carr`), ['src/carrito.ts']);
    const up = (path: string, body: Uint8Array<ArrayBuffer>) => fetch(`${base}/api/panel/project/${pid}/fs/upload?path=${encodeURIComponent(path)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body });
    assert.equal((await up('docs/a.bin', new Uint8Array([7, 8]))).status, 201);
    assert.equal((await up('docs/a.bin', new Uint8Array([9]))).status, 409);
    assert.equal((await up('../escape.bin', new Uint8Array([1]))).status, 403);
    assert.equal((await up('docs/../../escape.bin', new Uint8Array([1]))).status, 403);
    assert.equal((await up('.git/config', new Uint8Array([1]))).status, 403);
    assert.equal((await up('.GIT/config', new Uint8Array([1]))).status, 403);
    assert.equal((await up('grande.bin', new Uint8Array(50 * 1024 * 1024 + 1))).status, 413, 'the same limit as «Reemplazar»');
    // «Reemplazar»: over the file that was opened (its tag), the previous one to the trash, Deshacer.
    const replace = (path: string, etag: string, body: Uint8Array<ArrayBuffer>) => fetch(`${base}/api/panel/project/${pid}/fs/replace?path=${encodeURIComponent(path)}&etag=${encodeURIComponent(etag)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body });
    const opened = await get<{ etag: string }>(`/api/panel/project/${pid}/fs/file?path=docs/a.bin`);
    assert.equal((await fetch(`${base}/api/panel/project/${pid}/fs/replace?path=docs/a.bin`, { method: 'POST', headers: { 'x-battuta-session': session }, body: new Uint8Array([1]) })).status, 400, 'no tag, no replace');
    assert.equal((await replace('docs/a.bin', opened.etag, new Uint8Array([1]))).status === 200, true);
    const clash = (await (await replace('docs/a.bin', opened.etag, new Uint8Array([2]))).json()) as { conflict?: boolean };
    assert.equal(clash.conflict, true, 'the tag no longer matches');
    const now = await get<{ etag: string }>(`/api/panel/project/${pid}/fs/file?path=docs/a.bin`);
    assert.equal((await replace('docs/nope.bin', now.etag, new Uint8Array([1]))).status, 404, 'never creates');
    assert.equal((await replace('../escape.bin', now.etag, new Uint8Array([1]))).status, 403);
    // An outside session is read only: it can be read and downloaded, never replaced.
    const outsideOpened = await fetch(`${base}/api/panel/outside/${outside}/fs/file?path=docs/a.bin`, { headers: h });
    assert.equal(outsideOpened.status, 200, 'the outside session sees the same folder');
    const ro = await fetch(`${base}/api/panel/outside/${outside}/fs/replace?path=docs/a.bin&etag=${encodeURIComponent(((await outsideOpened.json()) as { etag: string }).etag)}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array([3]) });
    assert.equal(ro.status, 403);
    assert.equal(((await ro.json()) as { error: string }).error, 'read-only');
    const roUpload = await fetch(`${base}/api/panel/outside/${outside}/fs/upload?path=docs/x.bin`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' }, body: new Uint8Array([1]) });
    assert.equal(roUpload.status, 403, 'an outside session uploads nowhere');
    assert.equal(((await roUpload.json()) as { error: string }).error, 'read-only');
    assert.equal((await replace('docs/a.bin', now.etag, new Uint8Array(50 * 1024 * 1024 + 1))).status, 413, 'the same limit as «Subir»');
    const done = (await (await replace('docs/a.bin', now.etag, new Uint8Array([5, 5]))).json()) as { id: string; etag: string };
    assert.equal((await get<{ etag: string }>(`/api/panel/project/${pid}/fs/file?path=docs/a.bin`)).etag, done.etag);
    assert.ok((await get<{ id: string }[]>('/api/trash')).some((x) => x.id === done.id), 'the previous version, in Ajustes › Papelera');
    // Deshacer: the new one to the trash, the previous one back.
    assert.equal((await post(`/api/panel/project/${pid}/fs/remove`, { path: 'docs/a.bin' })).status, 200);
    assert.equal((await post(`/api/panel/project/${pid}/fs/restore`, { id: done.id })).status, 204);
    const back = await fetch(`${base}/api/panel/project/${pid}/fs/raw?path=docs/a.bin`, { headers: { 'x-battuta-session': session } });
    assert.deepEqual([...new Uint8Array(await back.arrayBuffer())], [1]);
    const raw = await fetch(`${base}/api/panel/project/${pid}/fs/raw?path=docs/a.bin`, { headers: { 'x-battuta-session': session } });
    assert.equal(raw.headers.get('content-disposition'), "attachment; filename*=UTF-8''a.bin");
    assert.deepEqual([...new Uint8Array(await raw.arrayBuffer())], [1]);
    assert.equal((await fetch(`${base}/api/panel/project/${pid}/fs/raw?path=../../etc/passwd`, { headers: { 'x-battuta-session': session } })).status, 403);
    assert.equal((await fetch(`${base}/api/projects/nope/find?q=x`, { headers: h })).status, 404);

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await get<{ totals: { turns: number } }>('/api/usage?range=today')).totals.turns === 1);
    const u = await get<{ outside: { tokens: number; sessions: number }; byProject: { key: string }[]; partial?: boolean }>('/api/usage?range=week');
    assert.deepEqual(u.outside, { tokens: 30, sessions: 1 });
    assert.equal(u.partial, undefined, 'the index answered, whole');
    // Filters: an assistant or a provider; the outside sessions are Claude Code's, on a provider
    // the index does not say, so they go with Claude Code alone and no provider chosen.
    type U = { totals: { turns: number }; outside: { tokens: number; sessions: number }; choices: { assistant: string; provider: string }[]; byAssistant: { key: string }[] };
    const claudeOnly = await get<U>('/api/usage?range=week&assistant=claude-code');
    assert.equal(claudeOnly.totals.turns, 1);
    assert.deepEqual(claudeOnly.outside, { tokens: 30, sessions: 1 });
    assert.deepEqual(claudeOnly.choices, [{ assistant: 'claude-code', provider: 'claude' }]);
    const oc = await get<U>('/api/usage?range=week&assistant=opencode');
    assert.equal(oc.totals.turns, 0);
    assert.deepEqual(oc.outside, { tokens: 0, sessions: 0 }, 'not OpenCode\'s');
    const byProvider = await get<U>('/api/usage?range=week&provider=claude');
    assert.equal(byProvider.totals.turns, 1);
    assert.deepEqual(byProvider.outside, { tokens: 0, sessions: 0 }, 'their provider is unknown');
    assert.equal((await get<U>('/api/usage?range=week&assistant=' + 'x'.repeat(500))).totals.turns, 1, 'a value that cannot be one is no filter');
    // The columns: the session's turns with their four counts, and the days with all sessions.
    const turns = await get<{ turns: { tokens: number; costUsd: number; turns: number; turn: number; usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number } | null; unknown: number }[] }>(`/api/sessions/${id}/usage?limit=30`);
    assert.equal(turns.turns.length, 1, 'the live turn');
    assert.equal(turns.turns[0]!.tokens, 15);
    assert.equal(turns.turns[0]!.costUsd, 0.002);
    assert.equal(turns.turns[0]!.turns, 1);
    assert.equal(turns.turns[0]!.turn, 1);
    assert.deepEqual(turns.turns[0]!.usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 });
    assert.equal(turns.turns[0]!.unknown, 0);
    assert.equal((await fetch(`${base}/api/sessions/00000000-0000-4000-8000-000000000000/usage`, { headers: h })).status, 404, 'not its session');
    const days = (await get<{ series: { at: number; tokens: number; costUsd: number; turns: number; usage: unknown; unknown: number }[] }>('/api/usage?range=week')).series;
    assert.equal(days.length, 7, 'every day of the week, turns or not');
    const today = days.find((d) => d.tokens > 0)!;
    assert.equal(today.tokens, 15, 'Battuta’s turn; the outside sessions stay in their own line');
    assert.equal(today.costUsd, 0.002, 'the day keeps its cost');
    assert.equal(today.turns, 1);
    assert.deepEqual(today.usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 });
    assert.equal(today.unknown, 0);

    const ctx = (await get<{ context: { percent: number } | null }>(`/api/sessions/${id}/context`)).context;
    assert.ok(ctx && ctx.percent > 0, 'context of a live session');
    assert.equal((await fetch(`${base}/api/sessions/00000000-0000-4000-8000-000000000000/context`, { headers: h })).status, 404);
    const r = (await (await post(`/api/sessions/${id}/remote`, { on: true })).json()) as { url: string };
    assert.match(r.url, /^https:\/\/claude\.ai\/code\/session_fake_/);
    assert.equal((await get<{ id: string; remoteUrl: string | null }[]>('/api/sessions')).find((s) => s.id === id)!.remoteUrl, r.url);
    assert.equal(((await (await post(`/api/sessions/${id}/remote`, { on: false })).json()) as { url: string | null }).url, null);
    assert.deepEqual(engine.sessions[0]!.calls.filter((c) => c.startsWith('remote')), ['remote:true', 'remote:false']);
    assert.equal((await post('/api/sessions/00000000-0000-4000-8000-000000000000/remote', { on: true })).status, 404);

    const cloud = await get<{ routines: unknown[]; at: number | null }>('/api/cloud-routines');
    assert.deepEqual(cloud.routines, []);
    assert.equal(cloud.at, null);
  } finally {
    await app.close();
    await cleanup();
  }
});
