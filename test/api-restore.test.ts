import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * Restoring a backup through the running Battuta, over a made-up personal folder: a copy made, the data
 * changed, the copy checked (a wrong password changes nothing), confirmed, and applied at the next
 * start, with what was there in the trash and the result said once.
 */
const PW = 'una frase bastante larga';

async function open(base: string) {
  const app = await createApp({
    env: { HOME: join(base, 'user'), BATTUTA_HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), BATTUTA_SECRETS: 'env', BATTUTA_SECRET_BACKUP_PASSWORD: PW.replace(/ /g, '-'), PATH: process.env.PATH },
    port: 0, webRoot: base, engine: new FakeEngine(),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
  return {
    app,
    get: <T>(path: string) => json<T>(fetch(`${url}${path}`, { headers: h })),
    post: (path: string, body: unknown = {}) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

const until = async (f: () => Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await f())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((ok) => setTimeout(ok, 100)); }
};

test('a copy restored: checked, confirmed, applied at the next start; a wrong password changes nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const home = join(base, 'home');
  const copies = join(base, 'copias');
  await mkdir(join(base, 'user'), { recursive: true });
  await mkdir(copies, { recursive: true });
  let c = await open(base);
  try {
    await mkdir(join(home, 'library'), { recursive: true });
    await writeFile(join(home, 'library', 'nota.md'), 'antes');
    assert.equal((await c.post('/api/backup/folder', { folder: copies })).status, 200);
    assert.equal((await c.post('/api/backup/run')).status, 202);
    await until(async () => (await c.get<{ copies: unknown[]; running: boolean }>('/api/backup')).copies.length === 1);
    const [copy] = (await c.get<{ copies: { name: string }[] }>('/api/backup')).copies;
    await writeFile(join(home, 'library', 'nota.md'), 'después');

    // A wrong password: refused, nothing changes.
    assert.equal((await c.post('/api/backup/restore/check', { name: copy!.name, password: 'otra-cosa-larga' })).status, 202);
    await until(async () => (await c.get<{ phase: string }>('/api/backup/restore')).phase === 'failed');
    assert.equal((await c.get<{ code: string }>('/api/backup/restore')).code, 'wrong-password');
    assert.equal((await c.post('/api/backup/restore/confirm')).status, 409, 'nothing to confirm');
    // A name that is not a copy's, or a copy that is not there.
    assert.equal((await c.post('/api/backup/restore/check', { name: '../token', password: 'x' })).status, 400);
    assert.equal((await c.post('/api/backup/restore/check', { name: 'battuta-20000101-0000.battuta-copia', password: 'x' })).status, 404);

    assert.equal((await c.post('/api/backup/restore/check', { name: copy!.name, password: PW.replace(/ /g, '-') })).status, 202);
    await until(async () => (await c.get<{ phase: string }>('/api/backup/restore')).phase === 'ready');
    const ready = await c.get<{ summary: { brings: { libraryFiles: number } } }>('/api/backup/restore');
    assert.ok(ready.summary.brings.libraryFiles >= 1, 'the library comes in the copy');
    assert.equal(await readFile(join(home, 'library', 'nota.md'), 'utf8'), 'después', 'nothing changed before the restart');
    const confirmed = await c.post('/api/backup/restore/confirm');
    assert.equal(confirmed.status, 200);
    assert.equal(((await confirmed.json()) as { phase: string }).phase, 'pending');

    await c.app.close();
    c = await open(base);
    assert.equal(await readFile(join(home, 'library', 'nota.md'), 'utf8'), 'antes', 'applied at start');
    const trash = (await readdir(join(home, 'trash'))).filter((n) => n.startsWith('restore-'));
    assert.equal(trash.length, 1);
    assert.equal(await readFile(join(home, 'trash', trash[0]!, 'library', 'nota.md'), 'utf8'), 'después', 'what was there is in the trash');
    const after = await c.get<{ phase: string; done: { copyAt: number } | null }>('/api/backup/restore');
    assert.equal(after.phase, 'idle');
    assert.ok(after.done && after.done.copyAt > 0, 'the result said once');
    assert.equal(((await (await c.post('/api/backup/restore/seen')).json()) as { done: unknown }).done, null);
    assert.ok(!(await readdir(home)).some((n) => n.startsWith('restore-')), 'no staging, note or journal left');
  } finally { await c.app.close(); await cleanup(); }
});
