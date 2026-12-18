import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { writePendingRestore } from '../src/system/restore-apply.ts';
import { tempDir } from './helpers.ts';

/**
 * The order `createApp` builds things in, where it can be seen from outside: a confirmed restore is
 * applied before the session index is read, an extension's store is ready before any route answers,
 * and a second `close()` neither fails nor leaves a timer behind. `test/api-restore.test.ts` covers
 * the restore's own data (library, copies); this only pins the session index it had to read after.
 * The gateway is live on a session's first launch, which `test/api-gateway.test.ts` already covers.
 */

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';

const record = (id: string) => ({
  id, projectPath: '/work', cwd: '/work', name: `Sesión ${id.slice(0, 4)}`, nameSource: 'user',
  assistant: 'claude-code', permissionMode: 'default', status: 'closed', origin: 'battuta',
  totalCostUsd: 0, createdAt: 1, updatedAt: 1,
});

const envOf = (dir: string) => ({
  HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'),
  CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH,
});

test('a confirmed restore is applied before the session index is read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    await mkdir(join(home, 'restore-tmp', 'restore-1', 'data'), { recursive: true });
    await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [record(OLD)] }));
    await writeFile(join(home, 'restore-tmp', 'restore-1', 'data', 'sessions.json'), JSON.stringify({ version: 1, sessions: [record(NEW)] }));
    await writePendingRestore(home, 'restore-1');

    const app = await createApp({ env: envOf(dir), port: 0, webRoot: dir, engine: new FakeEngine() });
    try {
      assert.deepEqual(app.sessions.list().map((s) => s.id), [NEW], 'the restored index, not the one it replaced');
      const trash = (await readdir(join(home, 'trash'))).filter((n) => n.startsWith('restore-'));
      assert.equal(trash.length, 1, 'what was there went aside');
      const before = JSON.parse(await readFile(join(home, 'trash', trash[0]!, 'sessions.json'), 'utf8')) as { sessions: { id: string }[] };
      assert.deepEqual(before.sessions.map((s) => s.id), [OLD]);
    } finally { await app.close(); }
  } finally { await cleanup(); }
});

test('an extension store is ready before the app answers: the start waits for it', async () => {
  const { dir, cleanup } = await tempDir();
  const module = `
let ready = false;
const store = {
  kind: 'postgres', backups: 'admin',
  open: async () => {}, insert: async () => [], find: async () => [], count: async () => 0,
  update: async () => {}, delete: async () => 0, trim: async () => 0, batch: async () => [],
  close: async () => {},
};
export async function createExtension(ctx) {
  const me = { id: 'p1', name: 'Ana' };
  return {
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => ctx.env.EXT_HOME },
      launcher: { launch: async () => ({ code: 0 }) },
      audit: { record: async () => {} },
    },
    auth: { people: async () => me, onePersonSignIn: true },
    dataStore: async () => { await new Promise((r) => setTimeout(r, 120)); ready = true; return store; },
    routes: [{
      method: 'GET', path: '/api/extension/store-ready', access: 'public',
      handler: ({ res }) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ready })); },
    }],
  };
}
`;
  try {
    const file = join(dir, 'extension.mjs');
    await writeFile(file, module);
    await mkdir(join(dir, 'people', 'p1'), { recursive: true });
    const started = Date.now();
    const app = await createApp({
      env: { ...envOf(dir), BATTUTA_EXTENSION: file, EXT_HOME: join(dir, 'people', 'p1') },
      port: 0, webRoot: dir, engine: new FakeEngine(), dataStoreWaitMs: 5_000,
    });
    try {
      assert.ok(Date.now() - started >= 100, 'the start waited for the store');
      const answer = await fetch(`http://127.0.0.1:${app.port}/api/extension/store-ready`);
      assert.deepEqual(await answer.json(), { ready: true }, 'no route answers before the store is ready');
    } finally { await app.close(); }
  } finally { await cleanup(); }
});

test('closing twice does not fail, closes the port and leaves no interval behind', async () => {
  const { dir, cleanup } = await tempDir();
  // `getActiveResourcesInfo` does not show unref'd timers, and the app's intervals are unref'd:
  // their own `setInterval`/`clearInterval` are watched instead, so one left running is seen.
  const alive = new Set<ReturnType<typeof setInterval>>();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const t = realSet(fn, ms, ...args);
    alive.add(t);
    return t;
  }) as typeof setInterval;
  globalThis.clearInterval = ((t: ReturnType<typeof setInterval>) => {
    alive.delete(t);
    return realClear(t);
  }) as typeof clearInterval;
  let app: Awaited<ReturnType<typeof createApp>> | null = null;
  try {
    app = await createApp({ env: envOf(dir), port: 0, webRoot: dir, engine: new FakeEngine() });
    const port = app.port;
    await app.close();
    await app.close();
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/state`), 'the port is closed');
    assert.equal(app.terminals().length, 0, 'no terminal left');
    assert.equal(alive.size, 0, `${alive.size} intervals still running after close`);
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    await app?.close().catch(() => {});
    await cleanup();
  }
});
