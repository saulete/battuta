import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Drafts } from '../src/core/drafts.ts';
import { Trash } from '../src/core/trash.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

test('drafts: a long one is kept whole and does not take the others with it on reload', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const d = new Drafts(dir);
    await d.load();
    const long = 'x'.repeat(200_001);
    await d.set('a', long);
    await d.set('b', 'corto');
    const again = new Drafts(dir);
    await again.load();
    assert.equal(again.all()['a'], long, 'not cut');
    assert.equal(again.all()['b'], 'corto');
    assert.deepEqual((await readdir(dir)).filter((f) => f.includes('broken')), []);
    // Joined whole, with a blank line between.
    await again.append('b', 'más');
    assert.equal(again.all()['b'], 'corto\n\nmás');
    await again.append('c', 'nuevo');
    assert.equal(again.all()['c'], 'nuevo');
  } finally { await cleanup(); }
});

test('drafts: an entry broken by hand is skipped, the file stays where it is', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'drafts.json'), JSON.stringify({ version: 1, drafts: { a: 'bien', b: 42, c: { text: 'x' }, d: 'también' } }));
    const d = new Drafts(dir);
    await d.load();
    assert.deepEqual(d.all(), { a: 'bien', d: 'también' });
    assert.deepEqual((await readdir(dir)).filter((f) => f.includes('broken')), [], 'not moved aside');
    // A file that is not drafts at all still goes aside, like any other.
    await writeFile(join(dir, 'drafts.json'), '{ not json');
    await d.load();
    assert.deepEqual(d.all(), {});
    assert.equal((await readdir(dir)).filter((f) => f.includes('broken')).length, 1);
  } finally { await cleanup(); }
});

test('drafts over HTTP: only for Battuta’s sessions, up to the sanity limit; closing with three long queued messages leaves a file that loads', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const drafts = async () => (await (await fetch(`${base}/api/drafts`, { headers: h })).json()) as Record<string, string>;

    assert.equal((await post('/api/drafts/00000000-0000-4000-8000-000000000000', { text: 'huérfano' })).status, 404, 'no such session: nothing written');
    assert.deepEqual(await drafts(), {});

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    // More than a message, less than the limit: kept. Past the limit: refused, nothing changed.
    const big = 'é'.repeat(300_000);
    assert.equal((await post(`/api/drafts/${id}`, { text: big })).status, 204);
    assert.equal((await drafts())[id], big);
    // About 3 MB of body, over the default 1 MB: it reaches the server and is kept.
    const huge = 'é'.repeat(1_500_000);
    assert.ok(Buffer.byteLength(JSON.stringify({ text: huge })) > 2.5 * 1024 * 1024);
    assert.equal((await post(`/api/drafts/${id}`, { text: huge })).status, 204);
    assert.equal((await drafts())[id], huge);
    await post(`/api/drafts/${id}`, { text: big });
    assert.equal((await post(`/api/drafts/${id}`, { text: 'x'.repeat(2 * 1024 * 1024 + 1) })).status, 400);
    assert.equal((await drafts())[id], big);
    await post(`/api/drafts/${id}`, { text: 'primero' });

    for (const c of ['a', 'b', 'c']) assert.equal((await post(`/api/sessions/${id}/messages`, { text: c.repeat(100_000), mode: 'after' })).status, 202);
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    await until(async () => ((await drafts())[id]?.length ?? 0) > 300_000);
    const joined = (await drafts())[id]!;
    assert.ok(joined.startsWith('primero\n\n'), 'what was in the box comes first');
    for (const c of ['a', 'b', 'c']) assert.ok(joined.includes(c.repeat(100_000)), `queued ${c} is in the box`);

    // The file is written in a chain: wait for the last write, then it loads whole, as the box has it.
    // (A close while the session is still starting also gives its first message back to the box.)
    const reloaded = new Drafts(home);
    await until(async () => { await reloaded.load(); return reloaded.all()[id] === (await drafts())[id]; });
    assert.ok(reloaded.all()[id]!.startsWith(joined.slice(0, 9)) && ['a', 'b', 'c'].every((c) => reloaded.all()[id]!.includes(c.repeat(100_000))), 'the file loads, whole');
    assert.deepEqual((await readdir(home)).filter((f) => f.includes('broken')), []);
    assert.equal(JSON.parse(await readFile(join(home, 'drafts.json'), 'utf8')).version, 1);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a deleted session keeps its draft in the trash: restoring puts it back in the box, its scheduled messages do not come back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const home = join(dir, 'home');
  // Claude Code's registry folder is there (with nobody): without it, «Borrar» cannot tell.
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const drafts = () => get<Record<string, string>>('/api/drafts');

    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle');
    assert.equal((await post(`/api/drafts/${id}`, { text: 'lo que estaba escribiendo' })).status, 204);
    assert.equal((await post('/api/scheduled', { sessionId: id, text: 'mañana', at: Date.now() + 3_600_000 })).status, 201);
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    assert.equal((await post(`/api/sessions/${id}/remove`)).status, 204);

    await until(async () => !(id in (await drafts())));
    assert.equal((await get<{ scheduled: unknown[] }>('/api/routines')).scheduled.length, 0, 'cancelled with the deletion');
    const listed = await get<{ id: string; sessionId: string; draft?: string }[]>('/api/trash');
    const entry = listed.find((e) => e.sessionId === id)!;
    assert.ok(entry);
    assert.equal(entry.draft, undefined, 'the list does not carry the text');
    const saved = JSON.parse(await readFile(join(home, 'trash.json'), 'utf8')) as { entries: { sessionId: string; draft?: string }[] };
    assert.equal(saved.entries.find((e) => e.sessionId === id)!.draft, 'lo que estaba escribiendo');
    // A late save from the page does not bring it back while it is in the trash.
    assert.equal((await post(`/api/drafts/${id}`, { text: 'lo que estaba escribiendo' })).status, 404);

    assert.equal((await post(`/api/trash/${entry.id}/restore`)).status, 200);
    assert.equal((await drafts())[id], 'lo que estaba escribiendo', 'back in its box');
    assert.equal((await get<{ scheduled: unknown[] }>('/api/routines')).scheduled.length, 0, 'scheduled messages do not come back');
    const reloaded = new Drafts(home);
    await reloaded.load();
    assert.equal(reloaded.all()[id], 'lo que estaba escribiendo');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the 7-day purge takes the draft with the entry', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const trash = new Trash({ home: dir, claudeHome: join(dir, 'claude'), reader: localConversationReader(join(dir, 'claude')) });
    await trash.load();
    const now = Date.now();
    const e = await trash.moveSession('00000000-0000-4000-8000-000000000001', { name: 'x' }, now, 'borrador');
    assert.equal(e.draft, 'borrador');
    assert.equal((await trash.moveSession('00000000-0000-4000-8000-000000000002', { name: 'y' }, now, '   ')).draft, undefined, 'an empty box keeps nothing');
    assert.equal(await trash.purge(now + 8 * 864e5), 2);
    await trash.flush();
    const saved = await readFile(join(dir, 'trash.json'), 'utf8');
    assert.ok(!saved.includes('borrador'), 'nothing left of it');
    assert.deepEqual(JSON.parse(saved).entries, []);
  } finally { await cleanup(); }
});
