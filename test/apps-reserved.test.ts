import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_SEGMENTS, APP_ID, PAGE_SCREENS, reservedIds } from '../src/core/apps/index.ts';
import { appFolderName, CORE_DATA_FOLDERS } from '../src/shared/backup-rules.ts';
import { MODULES } from '../src/shared/modules.ts';
import { tempDir } from './helpers.ts';
import { startCore } from './app-kit/index.ts';
import { until } from './until.ts';

const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));

/**
 * An app's id never takes a name of the core's (core/apps/reserved.ts): the lists the server keeps
 * stay equal to what they mirror, the first segment of every core route and the page's screens.
 */

test('every first segment of a core route under /api/ is reserved', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await startCore(dir, { apps: [EXAMPLE] });
  try {
    const segments = new Set(c.app.routes().flatMap((r) => { const m = /^\/api\/([^/:]+)/.exec(r.path); return m ? [m[1]!] : []; }));
    // An app's routes are under its own id (an installed one is served too).
    const apps = new Set(((await (await c.get('/api/state')).json()) as { apps?: { installed: { id: string }[] } }).apps?.installed.map((a) => a.id) ?? []);
    assert.ok(apps.has('example') && segments.has('example'));
    const missing = [...segments].filter((s) => !API_SEGMENTS.includes(s) && !apps.has(s));
    assert.deepEqual(missing, [], 'add them to API_SEGMENTS in src/core/apps/reserved.ts');
  } finally { await c.close(); await cleanup(); }
});

test('the page\'s screens, the modules and the core\'s data folders are reserved', async () => {
  const store = await readFile(new URL('../web/src/store.ts', import.meta.url), 'utf8');
  const routes = /export const ROUTES: readonly CoreRoute\[\] = \[([^\]]+)\]/.exec(store)![1]!.match(/'([^']+)'/g)!.map((x) => x.slice(1, -1));
  assert.deepEqual([...routes].sort(), [...PAGE_SCREENS].sort(), 'PAGE_SCREENS in src/core/apps/reserved.ts mirrors the page\'s ROUTES');
  const reserved = reservedIds();
  for (const m of MODULES.filter((x) => !x.app)) assert.ok(reserved.has(m.id.toLowerCase()), m.id);
  for (const f of CORE_DATA_FOLDERS) assert.ok(reserved.has(f), f);
  // Names the core already uses for its own outside ROUTES.
  for (const n of ['waiting', 'automation']) assert.ok(reserved.has(n), n);
  // The copies read an app's folder by the same rule as its id.
  assert.equal(String(APP_ID), String(/^[a-z][a-z0-9-]{2,31}$/));
  assert.equal(appFolderName('example'), true);
  assert.equal(appFolderName('history'), false);
});

test('every name a running core puts right inside its data folder is reserved', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await startCore(dir);
  try {
    // A session and its turn, and a task: the core writes what it keeps.
    const work = join(c.clones, 'tienda');
    await mkdir(work, { recursive: true });
    const s = (await (await c.post('/api/sessions', { cwd: work, text: 'Hola', permissionMode: 'default' })).json()) as { id: string };
    await until(() => c.engine.sessions.find((x) => x.opts.sessionId === s.id), 'the session started');
    await c.post('/api/tasks', { text: 'Una tarea' });
    const reserved = reservedIds();
    const names = (await readdir(c.home)).map((n) => n.toLowerCase()).filter((n) => APP_ID.test(n));
    assert.deepEqual(names.filter((n) => !reserved.has(n)), [], 'add them to CORE_DATA_FOLDERS in src/shared/backup-rules.ts');
    assert.ok(names.length > 3, `it looked at what the core wrote: ${names.join(', ')}`);
  } finally { await c.close(); await cleanup(); }
});
