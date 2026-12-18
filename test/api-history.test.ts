import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import { History } from '../src/system/history.ts';
import type { HistoryVersionView as VersionView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const b64 = (s: string) => Buffer.from(s).toString('base64');

async function open(dir: string, script: FakeScript | null = null, settings?: unknown, extraEnv: Record<string, string> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const empty = join(dir, 'empty-gitconfig');
  await writeFile(empty, '');
  if (settings) await writeFile(join(home, 'settings.json'), JSON.stringify(settings));
  const engine = new FakeEngine(script);
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, GIT_CONFIG_GLOBAL: empty, ...extraEnv }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  return { app, home, engine, post, get, json, base, h };
}

/** A folder without git with some documents, as a project. */
async function project(dir: string, files: Record<string, string>) {
  const work = join(dir, 'informes');
  await mkdir(work, { recursive: true });
  // Written long ago, as real documents are: a turn's look finds only what it changed.
  const old = new Date(Date.now() - 30 * 24 * 60 * 60_000);
  for (const [p, t] of Object.entries(files)) { await mkdir(join(work, p, '..'), { recursive: true }); await writeFile(join(work, p), t); await utimes(join(work, p), old, old); }
  return realpath(work);
}

test('after a turn only the files it changed are kept, with the version before its tool and who changed it; the others are not touched', async () => {
  const { dir, cleanup } = await tempDir();
  const others = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`otros/doc-${i}.md`, `doc ${i}\n`]));
  const work = await project(dir, { 'informe.md': 'versión de ayer\n', 'notas.md': 'notas\n', ...others });
  // Linux keeps a file's birth time at its creation (macOS's utimes moves it too), and a turn's
  // walk counts the later of modification and birth time, with 2 s of slack before the turn: let
  // the documents, months old in their modification time, age out of that slack (as real ones are).
  await new Promise((r) => setTimeout(r, 2100));
  const msg = 'arregla el informe';
  const c = await open(dir, { turns: { [msg]: [
    // A command that names the file it changes: the version there was is kept before it runs.
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 arregla.py informe.md' } }] } },
    { delayMs: 20 },
    { files: { 'informe.md': b64('versión estropeada\n'), 'out/nuevo.txt': b64('nuevo\n') } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    // An edit of its own: kept before (by the hook) and after (the turn).
    { event: { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'w1', name: 'Edit', input: { file_path: join(work, 'notas.md'), old_string: 'notas', new_string: 'notas nuevas' } }] } },
    { files: { 'notas.md': b64('notas nuevas\n') } },
    { event: { type: 'tool-result', toolUseId: 'w1', text: 'ok', isError: false } },
    { text: 'Listo.' },
  ] } });
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const { id } = await c.json<{ id: string }>(c.post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' }));
    await c.post(`/api/sessions/${id}/rename`, { name: 'arreglar-informe' });
    const list = async (path?: string) => (await c.json<{ versions: VersionView[] }>(c.get(`/api/panel/project/${p.id}/history${path ? `?path=${encodeURIComponent(path)}` : ''}`))).versions;
    await until(async () => (await list()).length >= 5 && c.app.sessions.view(id)?.summary.state === 'idle');
    await c.app.history.store.idle();
    const all = await list();
    assert.deepEqual([...new Set(all.map((v) => v.path))].sort(), ['informe.md', 'notas.md', 'out/nuevo.txt'], 'only what the turn changed');
    const inf = await list('informe.md');
    assert.deepEqual(inf.map((v) => v.why), ['turn', 'before-tool']);
    assert.ok(inf.every((v) => v.by.kind === 'session' && v.by.id === id && v.by.name === 'arreglar-informe'));
    // «Ver» the one from before: the text as it was, read only.
    const before = await c.json<{ text: string; version: VersionView }>(c.get(`/api/panel/project/${p.id}/history/${inf[1]!.id}/file`));
    assert.equal(before.text, 'versión de ayer\n');
    assert.deepEqual((await list('notas.md')).map((v) => v.why), ['turn', 'before-tool']);
    // One object per version kept, nothing of the thirty others.
    const gitDir = join(c.home, 'history', History.keyOf(work), 'git');
    const objects = execFileSync('git', ['--git-dir', gitDir, 'cat-file', '--batch-all-objects', '--batch-check'], { stdio: 'pipe' }).toString().split('\n').filter(Boolean);
    assert.equal(objects.length, 5);
    // The same from the session's own panel.
    assert.equal((await c.json<{ versions: VersionView[] }>(c.get(`/api/panel/session/${id}/history`))).versions.length, 5);
  } finally { await c.app.close(); await cleanup(); }
});

test('«Volver a esta» keeps the version there is first, goes through the version tag, and is refused when the file changed meanwhile', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await project(dir, { 'acta.md': 'primera\n' });
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    const read = () => c.json<{ etag: string; text: string }>(c.get(`${panel}/fs/file?path=acta.md`));
    const list = async () => (await c.json<{ versions: VersionView[] }>(c.get(`${panel}/history?path=acta.md`))).versions;
    // Guardar in Ficheros: the version there was, and the new one, both by «tú».
    const r1 = await c.json<{ etag: string }>(c.post(`${panel}/fs/file`, { path: 'acta.md', text: 'segunda\n', etag: (await read()).etag }));
    assert.ok(r1.etag);
    await until(async () => (await list()).length === 2);
    const [second, first] = await list();
    assert.deepEqual([second!.why, first!.why], ['save', 'before-save']);
    assert.equal(second!.by.kind, 'user');

    // Changed on disk after the page read it: refused, nothing overwritten, nothing kept.
    const stale = (await read()).etag;
    await writeFile(join(work, 'acta.md'), 'tercera, de la sesión\n');
    const clash = await c.json<{ conflict?: true; etag: string }>(c.post(`${panel}/history/${first!.id}/restore`, { etag: stale }));
    assert.equal(clash.conflict, true);
    assert.equal(await readFile(join(work, 'acta.md'), 'utf8'), 'tercera, de la sesión\n');
    assert.equal((await list()).length, 2);

    // With the tag of what is there now: the version there is goes in first, then the old one comes back.
    const now = (await read()).etag;
    const done = await c.json<{ path: string; etag: string; trashId: string }>(c.post(`${panel}/history/${first!.id}/restore`, { etag: now }));
    assert.equal(done.path, 'acta.md');
    assert.ok(done.trashId, 'the previous version is also in Battuta\'s trash, as «Reemplazar» does');
    assert.equal(await readFile(join(work, 'acta.md'), 'utf8'), 'primera\n');
    const after = await list();
    assert.deepEqual(after.slice(0, 2).map((v) => v.why), ['restore', 'before-restore']);
    assert.equal(after[0]!.from, first!.id);
    const kept = await c.json<{ text: string }>(c.get(`${panel}/history/${after[1]!.id}/file`));
    assert.equal(kept.text, 'tercera, de la sesión\n', 'the version there was is kept');
    assert.equal(done.etag, (await read()).etag);
    // The list of the file says which version is the file now (nothing to go back to there).
    assert.equal((await c.json<{ current: string | null }>(c.get(`${panel}/history?path=acta.md`))).current, after[0]!.id);

    // A file that is gone comes back where it was (etag null), never over one that appeared.
    await c.post(`${panel}/fs/remove`, { path: 'acta.md' });
    const back = await c.json<{ path: string }>(c.post(`${panel}/history/${second!.id}/restore`, { etag: null }));
    assert.equal(back.path, 'acta.md');
    assert.equal(await readFile(join(work, 'acta.md'), 'utf8'), 'segunda\n');
    assert.equal((await c.post(`${panel}/history/${second!.id}/restore`, { etag: null })).status, 409);
    // Download and the read-only routes; an unknown version.
    const raw = await c.get(`${panel}/history/${second!.id}/raw`);
    assert.equal(await raw.text(), 'segunda\n');
    assert.match(raw.headers.get('content-disposition') ?? '', /attachment/);
    assert.equal((await c.get(`${panel}/history/${second!.id}/view`)).status, 415, 'text is never served as media');
    assert.equal((await c.get(`${panel}/history/AAAAAAAAAAAA/file`)).status, 404);
  } finally { await c.app.close(); await cleanup(); }
});

test('the setting, the sizes for Estado, and a sweep that drops what is older', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await project(dir, { 'a.md': 'a\n' });
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string; name: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    const etag = (await c.json<{ etag: string }>(c.get(`${panel}/fs/file?path=a.md`))).etag;
    await c.post(`${panel}/fs/file`, { path: 'a.md', text: 'b\n', etag });
    await until(async () => (await c.json<{ versions: unknown[] }>(c.get(`${panel}/history`))).versions.length === 2);
    const u = await c.json<{ days: number; bytes: number; folders: { path: string; name: string | null; bytes: number; versions: number }[] }>(c.get('/api/history'));
    assert.equal(u.days, 90);
    assert.equal(u.folders.length, 1);
    assert.deepEqual([u.folders[0]!.path, u.folders[0]!.name, u.folders[0]!.versions], [work, p.name, 2]);
    assert.ok(u.bytes > 0);
    assert.equal((await c.post('/api/history/settings', { days: 0 })).status, 400);
    assert.equal((await c.json<{ days: number }>(c.post('/api/history/settings', { days: 30 }))).days, 30);
    assert.equal(JSON.parse(await readFile(join(c.home, 'settings.json'), 'utf8')).historyDays, 30);
    // Nothing is that old yet.
    assert.equal((await c.app.history.sweep()).dropped, 0);
    assert.equal((await c.json<{ versions: unknown[] }>(c.get(`${panel}/history`))).versions.length, 2);
  } finally { await c.app.close(); await cleanup(); }
});

test('Historial off: no version is kept (turns or saves) and its routes answer module_disabled', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await project(dir, { 'informe.md': 'uno\n' });
  const msg = 'cambia el informe';
  const c = await open(dir, { turns: { [msg]: [
    { event: { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'python3 x.py informe.md' } }] } },
    { delayMs: 20 },
    { files: { 'informe.md': b64('dos\n') } },
    { event: { type: 'tool-result', toolUseId: 'b1', text: 'hecho', isError: false } },
    { text: 'Listo.' },
  ] } }, { version: 1, modules: { profile: 'office', overrides: { history: false } } });
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const { id } = await c.json<{ id: string }>(c.post('/api/sessions', { cwd: work, text: msg, permissionMode: 'default' }));
    await until(() => c.app.sessions.view(id)?.summary.state === 'idle');
    const etag = (await c.json<{ etag: string }>(c.get(`/api/panel/project/${p.id}/fs/file?path=informe.md`))).etag;
    await c.post(`/api/panel/project/${p.id}/fs/file`, { path: 'informe.md', text: 'tres\n', etag });
    await new Promise((r) => setTimeout(r, 300));
    await c.app.history.store.idle();
    assert.equal(existsSync(join(c.home, 'history')), false, 'nothing kept');
    for (const r of [c.get(`/api/panel/project/${p.id}/history`), c.get('/api/history'), c.post('/api/history/settings', { days: 10 })]) {
      const res = await r;
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: 'module_disabled', module: 'history' });
    }
    // On again: it works from now on.
    await c.post('/api/modules', { id: 'history', on: true });
    assert.equal((await c.get(`/api/panel/project/${p.id}/history`)).status, 200);
  } finally { await c.app.close(); await cleanup(); }
});

test('a version whose path was edited by hand in versions.jsonl is not served nor restored (404)', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await project(dir, { 'acta.md': 'uno\n' });
  let c = await open(dir);
  let pid = '';
  try {
    pid = (await c.json<{ id: string }>(c.post('/api/projects', { path: work }))).id;
    const etag = (await c.json<{ etag: string }>(c.get(`/api/panel/project/${pid}/fs/file?path=acta.md`))).etag;
    await c.post(`/api/panel/project/${pid}/fs/file`, { path: 'acta.md', text: 'dos\n', etag });
    await until(async () => (await c.json<{ versions: unknown[] }>(c.get(`/api/panel/project/${pid}/history`))).versions.length === 2);
  } finally { await c.app.close(); }
  const file = join(c.home, 'history', History.keyOf(work), 'versions.jsonl');
  const [first] = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  await writeFile(file, `${await readFile(file, 'utf8')}${JSON.stringify({ ...first, id: 'FORGEDxxxxxx', path: '../outside.txt' })}\n${JSON.stringify({ ...first, id: 'FORGEDyyyyyy', path: '.ssh/id_rsa' })}\n`);
  c = await open(dir);
  try {
    for (const vid of ['FORGEDxxxxxx', 'FORGEDyyyyyy']) {
      assert.equal((await c.get(`/api/panel/project/${pid}/history/${vid}/file`)).status, 404);
      assert.equal((await c.post(`/api/panel/project/${pid}/history/${vid}/restore`, { etag: null })).status, 404);
    }
    assert.equal((await c.json<{ versions: unknown[] }>(c.get(`/api/panel/project/${pid}/history`))).versions.length, 2);
  } finally { await c.app.close(); await cleanup(); }
});

test('without git the history keeps nothing, and says so instead of failing in silence', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await project(dir, { 'acta.md': 'uno\n' });
  // A PATH with no git on it (on a Mac without the command line tools git counts as missing too).
  const bare = join(dir, 'bin');
  await mkdir(bare);
  const c = await open(dir, null, undefined, { PATH: bare });
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const r = await c.json<{ versions: unknown[]; noGit: string | null }>(c.get(`/api/panel/project/${p.id}/history`));
    assert.deepEqual(r.versions, []);
    assert.equal(r.noGit, 'missing');
  } finally { await c.app.close(); }
  const d = await open(dir);
  try {
    const p = await d.json<{ id: string }>(d.post('/api/projects', { path: work }));
    assert.equal((await d.json<{ noGit: string | null }>(d.get(`/api/panel/project/${p.id}/history`))).noGit, null);
  } finally { await d.app.close(); await cleanup(); }
});
