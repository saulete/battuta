import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { moduleOf, moduleOfRoute, moduleDef, switchable } from '../src/shared/modules.ts';
import type { HistoryVersionView as VersionView } from '../src/shared/api.ts';
import type { InstructionsView } from '../src/shared/instructions.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

async function open(dir: string) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const empty = join(dir, 'empty-gitconfig');
  await writeFile(empty, '');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, GIT_CONFIG_GLOBAL: empty }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  return { app, post, get, json };
}

/** What the folder holds, so nothing else appears: no .claude, no .opencode, no opencode.json. */
const names = async (dir: string) => (await readdir(dir)).sort();

test('Instrucciones: the state route, «Pasar a AGENTS.md» with Historial and a stale tag, creating, and nothing written elsewhere', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'proyecto');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, 'CLAUDE.md'), 'Usa tabuladores.\n');
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    const look = () => c.json<InstructionsView>(c.get(`${panel}/instructions`));
    let v = await look();
    assert.equal(v.writable, true);
    assert.deepEqual(v.files.map((f) => [f.name, f.kind, f.text]), [['AGENTS.md', 'none', null], ['CLAUDE.md', 'file', 'Usa tabuladores.\n']]);
    const claudeTag = v.files[1]!.etag;

    // A stale tag: a conflict, and nothing written.
    const stale = await c.json<{ written: string[]; conflict?: string }>(c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: 'Usa tabuladores.\n', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'viejo' }] }));
    assert.deepEqual(stale, { written: [], conflict: 'CLAUDE.md' });
    assert.deepEqual(await names(work), ['CLAUDE.md']);
    assert.equal(await readFile(join(work, 'CLAUDE.md'), 'utf8'), 'Usa tabuladores.\n');

    // «Pasar a AGENTS.md»: the text goes to the common file, CLAUDE.md imports it.
    const moved = await c.json<{ written: string[]; etags: Record<string, string> }>(c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: 'Usa tabuladores.\n', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: claudeTag }] }));
    assert.deepEqual(moved.written, ['AGENTS.md', 'CLAUDE.md']);
    assert.equal(await readFile(join(work, 'AGENTS.md'), 'utf8'), 'Usa tabuladores.\n');
    assert.equal(await readFile(join(work, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n');
    v = await look();
    assert.deepEqual(v.files.map((f) => f.kind), ['file', 'imports']);
    assert.deepEqual(moved.etags, { 'AGENTS.md': v.files[0]!.etag, 'CLAUDE.md': v.files[1]!.etag }, 'the new tags, as the page will read them');
    // Historial keeps what CLAUDE.md had.
    const list = async () => (await c.json<{ versions: VersionView[] }>(c.get(`${panel}/history?path=CLAUDE.md`))).versions;
    await until(async () => (await list()).some((x) => x.why === 'before-save'));
    const before = (await list()).find((x) => x.why === 'before-save')!;
    assert.equal((await c.json<{ text: string }>(c.get(`${panel}/history/${before.id}/file`))).text, 'Usa tabuladores.\n');

    // Saving one file goes through Ficheros' own route, with its tag.
    const agents = v.files[0]!;
    const saved = await c.json<{ etag: string }>(c.post(`${panel}/fs/file`, { path: 'AGENTS.md', text: 'Usa espacios.\n', etag: agents.etag }));
    assert.ok(saved.etag);
    assert.equal((await look()).files[0]!.text, 'Usa espacios.\n');

    // Bad bodies: the same file twice, a name that is not one of the two.
    assert.equal((await c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: 'a', etag: null }, { name: 'AGENTS.md', text: 'b', etag: null }] })).status, 400);
    assert.equal((await c.post(`${panel}/instructions`, { writes: [{ name: '.claude/settings.json', text: '{}', etag: null }] })).status, 400);
    assert.equal((await c.post(`${panel}/instructions`, { writes: [{ name: 'opencode.json', text: '{}', etag: null }] })).status, 400);

    // Nothing anywhere else.
    assert.deepEqual(await names(work), ['AGENTS.md', 'CLAUDE.md']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Instrucciones: creating with none there makes only AGENTS.md, and one that exists is a conflict', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'vacio');
  await mkdir(work, { recursive: true });
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    const made = await c.json<{ written: string[]; etags: Record<string, string> }>(c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: '# Instrucciones\n', etag: null }] }));
    assert.deepEqual(made.written, ['AGENTS.md']);
    assert.deepEqual(await names(work), ['AGENTS.md']);
    const again = await c.json<{ written: string[]; conflict?: string }>(c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: 'otro', etag: null }] }));
    assert.deepEqual(again, { written: [], conflict: 'AGENTS.md' });
    assert.equal(await readFile(join(work, 'AGENTS.md'), 'utf8'), '# Instrucciones\n');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Instrucciones: a link is shown, never written through, and «Sustituirlo por una copia» leaves the file outside as it was', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'enlazado');
  await mkdir(work, { recursive: true });
  const outside = join(dir, 'compartido.md');
  await writeFile(outside, 'Reglas de fuera.\n');
  await symlink(outside, join(work, 'AGENTS.md'));
  await writeFile(join(work, 'reglas.md'), 'Reglas de dentro.\n');
  await symlink('reglas.md', join(work, 'CLAUDE.md'));
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    const v = await c.json<InstructionsView>(c.get(`${panel}/instructions`));
    assert.deepEqual(v.files.map((f) => [f.kind, f.text, f.unread ?? null]), [['link', null, 'outside'], ['link', 'Reglas de dentro.\n', null]]);
    // Writing goes never through a link.
    const through = await c.json<{ conflict?: string }>(c.post(`${panel}/instructions`, { writes: [{ name: 'CLAUDE.md', text: 'x', etag: v.files[1]!.etag }] }));
    assert.equal(through.conflict, 'CLAUDE.md');
    assert.equal(await readFile(join(work, 'reglas.md'), 'utf8'), 'Reglas de dentro.\n');

    // A stale tag for the link inside: nothing replaced.
    assert.deepEqual(await c.json(c.post(`${panel}/instructions/copy`, { name: 'CLAUDE.md', etag: 'viejo' })), { conflict: true });
    assert.equal((await lstat(join(work, 'CLAUDE.md'))).isSymbolicLink(), true);
    // Inside: the copy keeps its text. Outside: its text is never read, the copy starts empty.
    assert.ok('etag' in await c.json<object>(c.post(`${panel}/instructions/copy`, { name: 'CLAUDE.md', etag: v.files[1]!.etag })));
    assert.ok('etag' in await c.json<object>(c.post(`${panel}/instructions/copy`, { name: 'AGENTS.md', etag: null })));
    for (const n of ['AGENTS.md', 'CLAUDE.md']) assert.equal((await lstat(join(work, n))).isSymbolicLink(), false, n);
    assert.equal(await readFile(join(work, 'CLAUDE.md'), 'utf8'), 'Reglas de dentro.\n');
    assert.equal(await readFile(join(work, 'AGENTS.md'), 'utf8'), '');
    assert.equal(await readFile(outside, 'utf8'), 'Reglas de fuera.\n', 'the file outside is untouched');
    assert.equal(await readFile(join(work, 'reglas.md'), 'utf8'), 'Reglas de dentro.\n');
    // No longer a link: refused.
    assert.deepEqual(await c.json(c.post(`${panel}/instructions/copy`, { name: 'AGENTS.md', etag: null })), { conflict: true });
    assert.deepEqual(await names(work), ['AGENTS.md', 'CLAUDE.md', 'reglas.md']);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Instrucciones: an unreadable CLAUDE.md is never passed; a link to a folder or to a binary file is never copied', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'binario');
  await mkdir(join(work, 'carpeta'), { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await writeFile(join(work, 'CLAUDE.md'), png);
  await writeFile(join(work, 'foto.png'), png);
  await symlink('carpeta', join(work, 'AGENTS.md'));
  const c = await open(dir);
  try {
    const p = await c.json<{ id: string }>(c.post('/api/projects', { path: work }));
    const panel = `/api/panel/project/${p.id}`;
    let v = await c.json<InstructionsView>(c.get(`${panel}/instructions`));
    assert.deepEqual([v.files[0]!.unread, v.files[1]!.text], ['folder', null]);
    assert.equal((await c.post(`${panel}/instructions/copy`, { name: 'AGENTS.md', etag: null })).status, 415);
    assert.equal((await lstat(join(work, 'AGENTS.md'))).isSymbolicLink(), true);
    await rm(join(work, 'AGENTS.md'));
    await symlink('foto.png', join(work, 'AGENTS.md'));
    v = await c.json<InstructionsView>(c.get(`${panel}/instructions`));
    assert.equal(v.files[0]!.unread, 'not-text');
    assert.equal((await c.post(`${panel}/instructions/copy`, { name: 'AGENTS.md', etag: v.files[0]!.etag })).status, 415);
    await rm(join(work, 'AGENTS.md'));
    v = await c.json<InstructionsView>(c.get(`${panel}/instructions`));
    const moved = await c.json(c.post(`${panel}/instructions`, { writes: [{ name: 'AGENTS.md', text: '', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: v.files[1]!.etag }] }));
    assert.deepEqual(moved, { written: [], unreadable: 'CLAUDE.md' });
    assert.deepEqual(await names(work), ['CLAUDE.md', 'carpeta', 'foto.png'], 'no empty AGENTS.md');
    assert.deepEqual(await readFile(join(work, 'CLAUDE.md')), png);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Instrucciones in a session: the files of its worktree, not of the main folder', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'repo');
  await mkdir(work, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'empty-gitconfig') }, stdio: 'pipe' });
  await writeFile(join(dir, 'empty-gitconfig'), '');
  git(work, 'init', '-q', '-b', 'main');
  await writeFile(join(work, 'AGENTS.md'), 'Principal.\n');
  git(work, 'add', '.');
  git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'uno');
  const tree = join(dir, 'arbol');
  git(work, 'worktree', 'add', '-q', '-b', 'rama', tree);
  await writeFile(join(tree, 'AGENTS.md'), 'Del worktree.\n');
  const c = await open(dir);
  try {
    await c.post('/api/projects', { path: work });
    const { id } = await c.json<{ id: string }>(c.post('/api/sessions', { cwd: await realpath(tree), text: 'hola', permissionMode: 'default' }));
    const v = await c.json<InstructionsView>(c.get(`/api/panel/session/${id}/instructions`));
    assert.equal(v.files[0]!.text, 'Del worktree.\n');
    assert.equal(await readFile(join(work, 'AGENTS.md'), 'utf8'), 'Principal.\n');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Instrucciones belongs to Ficheros, in Núcleo: always on, whatever the profile', () => {
  assert.equal(moduleOfRoute('/api/panel/:kind/:sid/instructions'), 'files');
  assert.equal(moduleOfRoute('/api/panel/:kind/:sid/instructions/copy'), 'files');
  assert.equal(moduleOf('tabs', 'instructions'), 'files');
  assert.equal(switchable(moduleDef('files')), false, 'Ficheros cannot be turned off');
});
