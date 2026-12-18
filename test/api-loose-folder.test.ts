import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { projectId } from '../src/core/projects.ts';
import type { LooseFolderView, ProjectView, SessionSummary } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A session and a routine whose folder is the person's home: no project, but none of what
 * they do needs one. The session is listed under «Fuera de proyecto»; the «/» menu of the box that
 * starts sessions there answers; a routine can be made, edited and run with the home as its base;
 * its repository's trust is asked of the folder (never «unknown»); a deliverable keeps its base.
 */
async function start() {
  const t = await tempDir();
  const home = await realpath(t.dir).then((d) => join(d, 'ana'));
  await mkdir(join(home, 'Downloads'), { recursive: true });
  await writeFile(join(home, 'notas.md'), '# Notas\n');
  const data = join(t.dir, 'battuta');
  const claude = join(t.dir, 'claude');
  await mkdir(join(claude, 'sessions'), { recursive: true });
  const engine = new FakeEngine();
  const a = await createApp({ env: { HOME: home, BATTUTA_HOME: data, CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: t.dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const json = async <T>(path: string) => (await (await get(path)).json()) as T;
  return { t, home, engine, post, get, json, close: async () => { await a.close(); await t.cleanup(); } };
}

test('a session in the home: no project, listed apart, and its launch box\'s «/» menu answers', async () => {
  const s = await start();
  try {
    const made = await s.post('/api/sessions', { cwd: s.home, permissionMode: 'default', text: 'hola' });
    assert.ok(made.ok, await made.clone().text());
    const { id } = (await made.json()) as { id: string };
    await until(async () => (await s.json<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)?.state === 'idle', 'idle');
    assert.equal((await s.json<ProjectView[]>('/api/projects')).some((p) => p.path === s.home), false, 'no project');
    const loose = await s.json<LooseFolderView[]>('/api/projects/loose');
    assert.ok(loose.some((f) => f.path === s.home && f.sessions === 1), JSON.stringify(loose));
    const menu = await s.get(`/api/projects/${projectId(s.home)}/commands`);
    assert.equal(menu.status, 200, 'the folder of a session works as the base of the «/» menu');
  } finally { await s.close(); }
});

test('a deliverable of a session in the home keeps its base once the session closed: it opens, never «gone»', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.post('/api/sessions', { cwd: s.home, permissionMode: 'default', text: 'show notas.md' })).json()) as { id: string };
    await until(async () => (await s.json<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)?.state === 'idle', 'idle');
    await s.post(`/api/sessions/${id}/close`);
    type Row = { id: string; path: string; open: { kind: string; path: string } | null };
    const rowOf = async () => (await s.json<{ delivered: Row[] }>('/api/deliverables')).delivered.find((r) => r.path.endsWith('notas.md'));
    await until(async () => !!(await rowOf()), 'the row');
    const row = (await rowOf())!;
    assert.ok(row.open, 'it opens');
    assert.equal(row.open!.path.endsWith('notas.md'), true);
    // «Actualizar» its copy: the session's folder is still its base, never «gone».
    const refreshed = await s.post('/api/deliverables/refresh', { id: row.id });
    assert.equal(refreshed.status, 200, await refreshed.clone().text());
  } finally { await s.close(); }
});

test('a routine with the home as its folder: made, edited in a session and its trust asked, never «not-a-project» nor «unknown»', async () => {
  const s = await start();
  try {
    // A session there first: the home is a folder of this person's in use.
    const { id } = (await (await s.post('/api/sessions', { cwd: s.home, permissionMode: 'default', text: 'hola' })).json()) as { id: string };
    await until(async () => (await s.json<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)?.state === 'idle', 'idle');
    const made = await s.post('/api/routines', { draft: { projectPath: s.home, name: 'ordenar', schedule: '0 9 * * *', prompt: 'ordena las descargas' }, choice: {} });
    assert.equal(made.status, 200, await made.clone().text());
    const { id: rid } = (await made.json()) as { id: string };
    const edit = await s.post(`/api/routines/${rid}/change`, {});
    assert.equal(edit.status, 200, await edit.clone().text());
    // Trust: the folder is asked (no repository there: «changed», a 409), never refused as unknown (404).
    const trust = await s.post('/api/routines/repo-trust', { projectPath: s.home, fingerprint: 'a'.repeat(64) });
    assert.notEqual(trust.status, 404);
    // A folder nobody works in is still refused: the person's, never any path.
    const other = await s.post('/api/routines', { draft: { projectPath: join(s.home, 'Downloads'), name: 'otra', schedule: '0 9 * * *', prompt: 'x' }, choice: {} });
    assert.equal(other.status, 400);
  } finally { await s.close(); }
});
