import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** «Borrar» of an open session through the page's route: closed and deleted in one request. */
async function world() {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home'); const work = join(dir, 'work');
  await mkdir(home, { recursive: true }); await mkdir(work); await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: work });
  git('init', '-q', '-b', 'main');
  await writeFile(join(work, 'README.md'), 'hola\n');
  git('add', '.'); git('commit', '-q', '-m', 'one');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine: new FakeEngine({ turns: { quieta: [{ text: 'hecho' }], trabaja: [{ hold: true }] } }) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await (await fetch(`${base}${p}`, { headers: h })).json()) as T;
  const post = (p: string, body: unknown = {}) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const list = () => get<SessionSummary[]>('/api/sessions');
  const make = async (text: string, state: string, extra: object = {}) => {
    const r = await post('/api/sessions', { cwd: work, text, permissionMode: 'default', ...extra });
    assert.equal(r.status, 201, await r.clone().text());
    const { id } = (await r.json()) as { id: string };
    await until(async () => (await list()).find((s) => s.id === id)?.state === state, `${text}: ${state}`);
    return id;
  };
  return { post, get, list, make, work, git, cleanup: async () => { await app.close(); await cleanup(); } };
}

test('an open session is refused as before, and deleted when the request asks to close it first', async () => {
  const w = await world();
  try {
    const id = await w.make('trabaja', 'running');
    const no = await w.post(`/api/sessions/${id}/remove`);
    assert.equal(no.status, 409);
    assert.equal(((await no.json()) as { error: string }).error, 'still-open');
    assert.equal((await w.post(`/api/sessions/${id}/remove`, { close: 'yes' })).status, 400, 'only `true` asks for it');
    assert.equal((await w.list()).find((s) => s.id === id)?.status, 'open');
    assert.equal((await w.post(`/api/sessions/${id}/remove`, { close: true })).status, 204);
    assert.deepEqual(await w.list(), []);
    const trash = await w.get<{ sessionId: string }[]>('/api/trash');
    assert.deepEqual(trash.map((x) => x.sessionId), [id], 'seven days in the trash');
    assert.equal((await w.post(`/api/sessions/${id}/remove`, { close: true })).status, 404, 'a third tab, later: it is gone');
  } finally { await w.cleanup(); }
});

test('its worktree with changes stays where it is, by the usual rule of a close', async () => {
  const w = await world();
  try {
    const cwd = join(w.work, '.battuta-worktrees', 'cambios');
    w.git('worktree', 'add', '-q', '-b', 'battuta/cambios', cwd);
    const id = await w.make('quieta', 'idle', { cwd });
    await writeFile(join(cwd, 'a-medias.txt'), 'sin guardar\n');
    assert.equal((await w.post(`/api/sessions/${id}/remove`, { close: true })).status, 204);
    await access(join(cwd, 'a-medias.txt'));
    assert.deepEqual(await w.list(), []);
  } finally { await w.cleanup(); }
});
