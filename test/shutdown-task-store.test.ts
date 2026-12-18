import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * Stopping Battuta closes the data store at the end. Tareas follows the sessions' events, and a
 * stop publishes one (a launch given up): what it writes must land before the store goes, never
 * after, or the stop leaves «task session removed: DataStoreError: the store is closed» in the log.
 */
test('stopping Battuta waits for the task written from a session event before closing the store', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const project = join(dir, 'proyecto');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'README.md'), '# proyecto\n');
    execFileSync('git', ['init', '-q', project], { stdio: 'pipe' });
    execFileSync('git', ['-C', project, 'add', 'README.md'], { stdio: 'pipe' });
    execFileSync('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { stdio: 'pipe' });
    const home = join(dir, 'people', 'p1');
    await mkdir(home, { recursive: true });

    // The extension's store is the real one, with a hold the test can arm: the first task write
    // after it waits until the store's close is called (with a cap, so a stop that waits for the
    // write is not hung by it). A stop that does not wait closes the store under the write.
    const sqlite = pathToFileURL(join(import.meta.dirname, '..', 'src', 'system', 'data-store-sqlite.ts')).href;
    const extension = `
import { appendFileSync, existsSync } from 'node:fs';
import { SqliteDataStore } from ${JSON.stringify(sqlite)};
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  const inner = new SqliteDataStore({ file: ctx.env.EXT_STORE });
  let closed = false;
  let held = false;
  let signalClosed;
  const closedCalled = new Promise((resolve) => { signalClosed = resolve; });
  const open = () => { if (closed) throw new Error('the store is closed'); };
  const store = {
    kind: 'postgres', backups: 'admin',
    open: async (spec) => { open(); await inner.open(spec); },
    insert: async (c, s, records, opts) => { open(); return inner.insert(c, s, records, opts); },
    find: async (c, s, query) => { open(); return inner.find(c, s, query); },
    count: async (c, s, count) => { open(); return inner.count(c, s, count); },
    update: async (c, s, id, data) => { open(); return inner.update(c, s, id, data); },
    delete: async (c, s, ids) => { open(); return inner.delete(c, s, ids); },
    trim: async (c, s, trim) => { open(); return inner.trim(c, s, trim); },
    batch: async (c, ops) => {
      open();
      const tasks = ops.some((o) => o.space === 'tasks.items' || o.space === 'tasks.events');
      if (tasks && !held && existsSync(ctx.env.EXT_HOLD)) {
        held = true;
        // The condition, not a wait: the write goes when the store is closed, so a stop that closes
        // it under the write is seen even on a loaded machine. The cap is only a safety net.
        let cap;
        await Promise.race([closedCalled, new Promise((r) => { cap = setTimeout(r, 5000); })]);
        clearTimeout(cap);
        open();
        appendFileSync(ctx.env.EXT_LOG, 'task write\\n');
      }
      return inner.batch(c, ops);
    },
    close: async () => { closed = true; signalClosed(); await inner.close(); },
  };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    dataStore: async () => store,
  };
}
`;
    const file = join(dir, 'extension.mjs');
    await writeFile(file, extension);
    const hold = join(dir, 'hold');
    const writes = join(dir, 'writes.log');
    const errors: string[] = [];
    const realError = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); };
    const app = await createApp({
      env: {
        HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        PATH: process.env.PATH, BATTUTA_SECRETS: 'env',
        BATTUTA_EXTENSION: file, EXT_HOME: home, EXT_STORE: join(home, 'store.sqlite'), EXT_HOLD: hold, EXT_LOG: writes,
      },
      port: 0, webRoot: dir, engine: new FakeEngine(), passes: false,
    });
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
      // A task starts only in one of the person's projects: the folder is registered first.
      assert.equal((await post('/api/projects', { path: project })).status, 201);
      const task = (await (await post('/api/tasks', { text: 'Prepara el informe' })).json()) as { id: string };
      // The start returns while the session is still launching: the stop gives that launch up and
      // publishes the session's closing, which is the event Tareas follows.
      const started = await post(`/api/tasks/${task.id}/start`, { project });
      assert.equal(started.status, 200);
      const running = (await started.json()) as { stage: string; sessionId: string | null };
      assert.equal(running.stage, 'running');
      assert.ok(running.sessionId);

      await writeFile(hold, '');
      await app.close();
      assert.deepEqual(errors.filter((e) => /task session|store is closed/.test(e)), []);
      assert.match(await readFile(writes, 'utf8'), /task write/, 'the task write the stop held landed before the store closed');
    } finally {
      console.error = realError;
      await app.close().catch(() => {});
    }
  } finally {
    await cleanup();
  }
});
