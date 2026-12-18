import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { UiFileSchema, UiPrefsPatchSchema } from '../src/core/prefs.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Pinned sessions and the hours of «recientes», each person's, in their ui.json. A pin
 * is changed one at a time on the server (never a whole list from a stale page); a session that is
 * no longer open leaves the list, whatever closed it, and comes back unpinned.
 */
test('an older ui.json opens with no pins and 20 hours; a broken block never takes the file', () => {
  const ui = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 } });
  assert.deepEqual(ui.pins, []);
  assert.deepEqual(ui.recents, { hours: 20 });
  const messy = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, pins: ['a', 'a', 3, 'b', ...Array.from({ length: 60 }, (_, i) => `x${i}`)], recents: { hours: 999 } });
  assert.deepEqual(messy.pins.slice(0, 2), ['a', 'b'], 'no repeats, only texts');
  assert.equal(messy.pins.length, 50, 'cut at 50');
  assert.deepEqual(messy.recents, { hours: 20 }, 'out of range: the default');
  assert.deepEqual(messy.sidebar, { collapsed: true, width: 320 }, 'the rail stays');
  // The hours save as a block; the pins never through the plain patch.
  assert.equal(UiPrefsPatchSchema.safeParse({ recents: { hours: 8 } }).success, true);
  assert.equal(UiPrefsPatchSchema.safeParse({ recents: { hours: 0 } }).success, false);
  assert.equal(UiPrefsPatchSchema.safeParse({ pins: ['x'] }).success, false);
});

test('pin and unpin one at a time, checked on the server; closing or archiving unpins', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(dir);
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), '');
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot, engine });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const pin = (op: 'pin' | 'unpin', id: string) => fetch(`${base}/api/ui/pins`, { method: 'POST', headers: h, body: JSON.stringify({ op, id }) });
    const onDisk = async () => (JSON.parse(await readFile(join(dir, 'home', 'ui.json'), 'utf8')) as { pins: string[] }).pins;
    const state = async () => ((await (await fetch(`${base}/api/state`, { headers: h })).json()) as { ui: { pins: string[]; recents: { hours: number } } }).ui;

    const a = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'a' });
    const b = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'b' });
    const c = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'c' });
    assert.equal((await pin('pin', a)).status, 204);
    assert.equal((await pin('pin', b)).status, 204);
    assert.equal((await pin('pin', a)).status, 204, 'twice is once');
    assert.deepEqual(await onDisk(), [a, b], 'in the order they were pinned');
    assert.deepEqual((await state()).pins, [a, b], 'the page gets them');
    assert.equal((await pin('unpin', c)).status, 204, 'unpinning one that is not: nothing to do');
    assert.equal((await pin('pin', 'no-such-session')).status, 404);
    assert.equal((await pin('unpin', a)).status, 204);
    assert.deepEqual(await onDisk(), [b]);

    // The hours save apart and keep the pins.
    assert.equal((await fetch(`${base}/api/ui`, { method: 'POST', headers: h, body: JSON.stringify({ recents: { hours: 6 } }) })).status, 204);
    assert.deepEqual(await state(), { ...(await state()), pins: [b], recents: { hours: 6 } });

    // Whatever takes a session out of «open» takes its pin: close, archive, delete.
    await pin('pin', a);
    await pin('pin', c);
    await app.sessions.close(b);
    await until(async () => !(await onDisk()).includes(b));
    await app.sessions.archive(a);
    await until(async () => !(await onDisk()).includes(a));
    await app.sessions.unarchive(a);
    await pin('pin', c);
    await app.sessions.close(c);
    await until(async () => (await onDisk()).length === 0);
    // A closed one cannot be pinned, and coming back it is not pinned.
    assert.equal((await pin('pin', b)).status, 409);
    assert.deepEqual(await onDisk(), [], 'back from the archive, not pinned');
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a start looks again: an open session stays pinned, gone ones leave, and a set-aside index touches nothing', async () => {
  const { dir, cleanup } = await tempDir();
  const work = await realpath(dir);
  const home = join(dir, 'home');
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), '');
  const env = { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH };
  const pinsOnDisk = async () => (JSON.parse(await readFile(join(home, 'ui.json'), 'utf8')) as { pins: string[] }).pins;
  try {
    let app = await createApp({ env, port: 0, webRoot, engine: new FakeEngine() });
    const kept = await app.sessions.create({ cwd: work, permissionMode: 'default', text: 'kept' });
    await app.close();
    await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: false, width: 250 }, pins: [kept, 'gone-1'] }));
    app = await createApp({ env, port: 0, webRoot, engine: new FakeEngine() });
    await until(async () => (await pinsOnDisk()).length === 1);
    assert.deepEqual(await pinsOnDisk(), [kept], 'the open one stays, the gone one leaves');
    await app.close();
    // The index set aside as broken: nothing can be told about the pins, so they stay as they are.
    await writeFile(join(home, 'sessions.json'), '{"version":1,"sessions":[{"id":');
    await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: false, width: 250 }, pins: [kept, 'gone-2'] }));
    app = await createApp({ env, port: 0, webRoot, engine: new FakeEngine() });
    // The look at start is decided when the app is made: with the index set aside it never runs.
    assert.deepEqual(await pinsOnDisk(), [kept, 'gone-2']);
    await app.close();
  } finally {
    await cleanup();
  }
});

test('a start looks again: pins of sessions no longer open are dropped', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: false, width: 250 }, pins: ['gone-1', 'gone-2'] }));
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), '');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot, engine: new FakeEngine() });
  try {
    await until(async () => ((JSON.parse(await readFile(join(home, 'ui.json'), 'utf8')) as { pins: string[] }).pins).length === 0);
  } finally {
    await app.close();
    await cleanup();
  }
});
