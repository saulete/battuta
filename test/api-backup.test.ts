import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { MAGIC } from '../src/system/backup-crypto.ts';
import { tempDir } from './helpers.ts';

/**
 * Backups through the running Battuta, over a made-up personal folder (never the person's real one).
 * The cloud folders are only found: nothing is written in them, since they sync at once. Only the
 * folder the person chooses is tested, and the test leaves nothing behind.
 */
async function open(base: string, userHome: string) {
  const app = await createApp({
    env: { HOME: userHome, BATTUTA_HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), BATTUTA_CLONE_DIR: join(base, 'work'), BATTUTA_SECRETS: 'env', PATH: process.env.PATH },
    port: 0, webRoot: base, engine: new FakeEngine(),
  });
  const url = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${url}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    app,
    get: (path: string) => fetch(`${url}${path}`, { headers: h }),
    head: (path: string) => fetch(`${url}${path}`, { method: 'HEAD', headers: h }),
    post: (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
  };
}

test('the cloud folders are only found, never written to; the chosen folder is tested and left as it was', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  // A made-up personal folder with a Dropbox and an iCloud Drive in their usual places on each system.
  const dropbox = join(user, process.platform === 'darwin' ? 'Library/CloudStorage/Dropbox' : 'Dropbox');
  await mkdir(dropbox, { recursive: true });
  await writeFile(join(dropbox, 'notas.txt'), 'de la persona');
  if (process.platform === 'darwin') await mkdir(join(user, 'Library/Mobile Documents/com~apple~CloudDocs'), { recursive: true });
  const c = await open(base, user);
  try {
    const r = await c.get('/api/backup/cloud-folders');
    assert.equal(r.status, 200);
    const { folders } = (await r.json()) as { folders: { kind: string; path: string }[] };
    assert.ok(folders.some((f) => f.path === dropbox), 'the Dropbox folder is proposed');
    for (const f of folders) assert.ok(!('ok' in f), 'no test result: nothing was tried there');
    for (const f of folders) {
      const names = await readdir(f.path);
      assert.ok(!names.some((n) => n.startsWith('.battuta')), `nothing written in ${f.path}`);
    }
    assert.deepEqual(await readdir(dropbox), ['notas.txt']);
    // Chosen: tested then, and the test leaves nothing.
    const chosen = await c.post('/api/backup/folder', { folder: dropbox });
    assert.equal(chosen.status, 200);
    assert.deepEqual(await readdir(dropbox), ['notas.txt']);
  } finally { await c.app.close(); await cleanup(); }
});

test('«Descargar copia» serves a copy by its real name, also with HEAD, and refuses a name that is not one', { skip: process.platform === 'win32' }, async () => {
  const { dir, cleanup } = await tempDir();
  const base = await realpath(dir);
  const user = join(base, 'user');
  const folder = join(base, 'copies');
  await mkdir(user, { recursive: true });
  await mkdir(folder, { recursive: true });
  const c = await open(base, user);
  try {
    assert.equal((await c.post('/api/backup/folder', { folder })).status, 200);
    const name = 'battuta-20261119-1200.battuta-copia';
    const body = Buffer.concat([MAGIC, Buffer.from('a copy')]);
    await writeFile(join(folder, name), body);

    const got = await c.get(`/api/backup/copies/${name}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-length'), String(body.length));
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), body);

    const head = await c.head(`/api/backup/copies/${name}`);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(body.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0, 'HEAD has no body');

    // Not a copy's name, and never a way out of the folder: a path with nothing behind it.
    assert.equal((await c.get(`/api/backup/copies/${encodeURIComponent(`../${name}`)}`)).status, 404);
    assert.equal((await c.get(`/api/backup/copies/${name}/extra`)).status, 404);
    assert.equal((await c.get('/api/backup/copies/battuta-20261119-1200..battuta-copia')).status, 404);
  } finally { await c.app.close(); await cleanup(); }
});
