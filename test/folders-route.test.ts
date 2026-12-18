import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { folderRoutes, type FolderRouteDeps } from '../src/server/routes/folders.ts';
import { ConnectedFolders } from '../src/core/connected-folders.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import { BringError, type RemoteEntry } from '../src/system/rclone.ts';
import { tempDir } from './helpers.ts';

interface Answer { status: number; body: unknown }

/** Runs a route's handler and reads what sendJson wrote; enough for these four. */
async function call(route: Route, o: { url?: string; params?: Record<string, string>; body?: unknown } = {}): Promise<Answer> {
  let status = 0;
  let text = '';
  const res = {
    writeHead: (s: number) => { status = s; },
    end: (b: string) => { text = b; },
  } as unknown as ServerResponse;
  const ctx = {
    req: {} as IncomingMessage,
    res,
    url: new URL(o.url ?? 'http://x/'),
    params: o.params ?? {},
    body: async () => o.body,
    raw: async () => Buffer.alloc(0),
  } as unknown as Ctx;
  await route.handler(ctx);
  return { status, body: text ? JSON.parse(text) : null };
}

function routes(deps: FolderRouteDeps): { get: Route; add: Route; remove: Route; list: Route; fetch: Route; fetchFolder: Route; upload: Route } {
  const all = folderRoutes(deps);
  return {
    get: all.find((r) => r.method === 'GET' && r.path === '/api/folders')!,
    add: all.find((r) => r.method === 'POST' && r.path === '/api/folders')!,
    remove: all.find((r) => r.method === 'POST' && r.path === '/api/folders/:id/remove')!,
    list: all.find((r) => r.method === 'GET' && r.path === '/api/folders/:id/list')!,
    fetch: all.find((r) => r.method === 'POST' && r.path === '/api/folders/:id/fetch')!,
    fetchFolder: all.find((r) => r.method === 'POST' && r.path === '/api/folders/:id/fetch-folder')!,
    upload: all.find((r) => r.method === 'POST' && r.path === '/api/folders/:id/upload')!,
  };
}

test('connections: add, list and remove, with rclone status', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const r = routes({
      store,
      forbidden: [],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async () => ({ code: 0, entries: [] }),
      project: async () => null,
      bring: async () => '',
      upload: async () => ({ code: 0 }),
      bringFolder: async () => '',
    });
    const empty = await call(r.get);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { rclone: { ok: true, version: '1.65.2' }, connections: [] });

    const added = await call(r.add, { body: { name: 'Clientes', remote: 'gdrive:Clientes' } });
    assert.equal(added.status, 201);
    const connection = (added.body as { id: string; name: string; remote: string }).id;
    assert.ok(connection);

    const listed = await call(r.get);
    assert.equal((listed.body as { connections: unknown[] }).connections.length, 1);

    const removed = await call(r.remove, { params: { id: connection } });
    assert.equal(removed.status, 200);
    assert.equal(((await call(r.get)).body as { connections: unknown[] }).connections.length, 0);
    await assert.rejects(call(r.remove, { params: { id: connection } }), (e: unknown) => e instanceof HttpError && e.status === 404);
  } finally {
    await t.cleanup();
  }
});

test('list joins the remote path, refuses .., and says when rclone is missing', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const connection = await store.add({ name: 'Clientes', remote: 'gdrive:Clientes' });
    const seen: string[] = [];
    const entries: RemoteEntry[] = [{ path: 'a.txt', name: 'a.txt', size: 3, isDir: false, modTime: null }];
    const r = routes({
      store,
      forbidden: [],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async ({ path }) => { seen.push(path); return { code: 0, entries }; },
      project: async () => null,
      bring: async () => '',
      upload: async () => ({ code: 0 }),
      bringFolder: async () => '',
    });
    const got = await call(r.list, { params: { id: connection.id }, url: 'http://x/api/folders/x/list?path=sub' });
    assert.equal(got.status, 200);
    assert.deepEqual(got.body, { entries });
    assert.deepEqual(seen, ['gdrive:Clientes/sub']);

    await assert.rejects(call(r.list, { params: { id: connection.id }, url: 'http://x/api/folders/x/list?path=../x' }), (e: unknown) => e instanceof HttpError && e.status === 400);

    const missing = routes({
      store,
      forbidden: [],
      rclone: async () => ({ path: null, version: null, ok: false }),
      list: async () => ({ code: 0, entries: [] }),
      project: async () => null,
      bring: async () => '',
      upload: async () => ({ code: 0 }),
      bringFolder: async () => '',
    });
    await assert.rejects(call(missing.list, { params: { id: connection.id } }), (e: unknown) => e instanceof HttpError && e.status === 409);
  } finally {
    await t.cleanup();
  }
});

test('fetch brings one file into the chosen project folder, and maps refusals', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const connection = await store.add({ name: 'Clientes', remote: 'gdrive:Clientes' });
    const projectDir = join(t.dir, 'repo');
    const base = {
      store,
      forbidden: [],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async () => ({ code: 0, entries: [] }),
      project: async (path: string) => (path === projectDir ? { path: projectDir } : null),
      upload: async () => ({ code: 0 }),
      bringFolder: async () => '',
    };
    const seen: { rclone: string; from: string; project: string; dest: string; name: string }[] = [];
    const r = routes({ ...base, bring: async (o) => { seen.push(o); return join(projectDir, o.dest, o.name); } });
    const got = await call(r.fetch, { params: { id: connection.id }, body: { path: 'sub/a.txt', project: projectDir, dest: 'docs' } });
    assert.equal(got.status, 201);
    assert.deepEqual(seen, [{ rclone: '/fake/rclone', from: 'gdrive:Clientes/sub/a.txt', project: projectDir, dest: 'docs', name: 'a.txt' }]);
    assert.deepEqual(got.body, { path: join(projectDir, 'docs', 'a.txt') });

    await assert.rejects(call(r.fetch, { params: { id: connection.id }, body: { path: 'a.txt', project: '/nope', dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 404);
    await assert.rejects(call(r.fetch, { params: { id: connection.id }, body: { path: '../a.txt', project: projectDir, dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 400);

    const exists = routes({ ...base, bring: async () => { throw new BringError('exists'); } });
    await assert.rejects(call(exists.fetch, { params: { id: connection.id }, body: { path: 'a.txt', project: projectDir, dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 409);
    const bad = routes({ ...base, bring: async () => { throw new BringError('bad-path'); } });
    await assert.rejects(call(bad.fetch, { params: { id: connection.id }, body: { path: 'a.txt', project: projectDir, dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 400);
  } finally {
    await t.cleanup();
  }
});

test('fetch-folder brings a whole folder and maps refusals', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const connection = await store.add({ name: 'Clientes', remote: 'gdrive:Clientes' });
    const projectDir = join(t.dir, 'repo');
    const seen: { rclone: string; from: string; project: string; dest: string; name: string }[] = [];
    const base = {
      store,
      forbidden: [],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async () => ({ code: 0, entries: [] }),
      project: async (path: string) => (path === projectDir ? { path: projectDir } : null),
      bring: async () => '',
      upload: async () => ({ code: 0 }),
    };
    const r = routes({ ...base, bringFolder: async (o) => { seen.push(o); return join(projectDir, o.dest, o.name); } });
    const got = await call(r.fetchFolder, { params: { id: connection.id }, body: { path: 'Clientes', project: projectDir, dest: 'docs' } });
    assert.equal(got.status, 201);
    assert.deepEqual(seen, [{ rclone: '/fake/rclone', from: 'gdrive:Clientes/Clientes', project: projectDir, dest: 'docs', name: 'Clientes' }]);
    assert.deepEqual(got.body, { path: join(projectDir, 'docs', 'Clientes') });

    const exists = routes({ ...base, bringFolder: async () => { throw new BringError('exists'); } });
    await assert.rejects(call(exists.fetchFolder, { params: { id: connection.id }, body: { path: 'Clientes', project: projectDir, dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 409);
  } finally {
    await t.cleanup();
  }
});

test('upload sends a project file to the remote and refuses escaping paths', async () => {
  const t = await tempDir();
  try {
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const connection = await store.add({ name: 'Clientes', remote: 'gdrive:Clientes' });
    const projectDir = join(t.dir, 'repo');
    const seen: { rclone: string; from: string; to: string }[] = [];
    const base = {
      store,
      forbidden: [],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async () => ({ code: 0, entries: [] }),
      project: async (path: string) => (path === projectDir ? { path: projectDir } : null),
      bring: async () => '',
      bringFolder: async () => '',
    };
    const r = routes({ ...base, upload: async (o) => { seen.push(o); return { code: 0 }; } });
    // A real file of the project: it is sent by its real path (SEC-28).
    await mkdir(join(projectDir, 'docs'), { recursive: true });
    await writeFile(join(projectDir, 'docs', 'a.txt'), 'a');
    const got = await call(r.upload, { params: { id: connection.id }, body: { file: 'docs/a.txt', project: projectDir, dest: 'Entregas' } });
    assert.equal(got.status, 200);
    assert.deepEqual(seen, [{ rclone: '/fake/rclone', from: await realpath(join(projectDir, 'docs', 'a.txt')), to: 'gdrive:Clientes/Entregas/a.txt' }]);
    assert.deepEqual(got.body, { path: 'gdrive:Clientes/Entregas/a.txt' });

    await assert.rejects(call(r.upload, { params: { id: connection.id }, body: { file: '../a.txt', project: projectDir, dest: '' } }), (e: unknown) => e instanceof HttpError && e.status === 400);

    await writeFile(join(projectDir, 'a.txt'), 'a');
    const failed = routes({ ...base, upload: async () => ({ code: 1 }) });
    await assert.rejects(call(failed.upload, { params: { id: connection.id }, body: { file: 'a.txt', project: projectDir, dest: '' } }), (e: unknown) => e instanceof HttpError && e.status === 502);
  } finally {
    await t.cleanup();
  }
});

test('a connection never reaches a forbidden place, also through a link', async () => {
  const t = await tempDir();
  try {
    const secret = join(t.dir, 'secret');
    const local = join(t.dir, 'docs');
    await mkdir(secret);
    await mkdir(local);
    await symlink(secret, join(local, 'link'));
    const store = new ConnectedFolders(t.dir);
    await store.load();
    const projectDir = join(t.dir, 'repo');
    const seen: string[] = [];
    const r = routes({
      store,
      forbidden: [secret],
      rclone: async () => ({ path: '/fake/rclone', version: '1.65.2', ok: true }),
      list: async ({ path }) => { seen.push(path); return { code: 0, entries: [] }; },
      project: async (path: string) => (path === projectDir ? { path: projectDir } : null),
      bring: async () => '',
      upload: async () => ({ code: 0 }),
      bringFolder: async () => '',
    });

    // Adding the forbidden folder itself is refused, and nothing is kept.
    await assert.rejects(call(r.add, { body: { name: 'Claves', remote: secret } }), (e: unknown) => e instanceof HttpError && e.status === 400);
    assert.deepEqual(store.all(), []);
    // A local folder outside them is fine.
    const added = await call(r.add, { body: { name: 'Docs', remote: local } });
    assert.equal(added.status, 201);
    const connection = added.body as { id: string };

    // The base is fine, but a link inside it leads to a forbidden place: no listing, no copy.
    await assert.rejects(call(r.list, { params: { id: connection.id }, url: 'http://x/api/folders/x/list?path=link' }), (e: unknown) => e instanceof HttpError && e.status === 400);
    assert.deepEqual(seen, [], 'rclone was never asked');
    await assert.rejects(call(r.fetch, { params: { id: connection.id }, body: { path: 'link/a.txt', project: projectDir, dest: 'docs' } }), (e: unknown) => e instanceof HttpError && e.status === 400);
    await assert.rejects(call(r.upload, { params: { id: connection.id }, body: { file: 'a.txt', project: projectDir, dest: 'link' } }), (e: unknown) => e instanceof HttpError && e.status === 400);

    // An rclone remote is not a local path: it is left to rclone.
    assert.equal((await call(r.add, { body: { name: 'Drive', remote: 'gdrive:Clientes' } })).status, 201);
  } finally {
    await t.cleanup();
  }
});
