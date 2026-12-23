import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { fakeDisk } from './fake-disk.ts';
import type { DeliverablesView } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Entregables by several projects (spec 6.2): `project` may repeat in GET /api/deliverables and the
 * rows of any of them come; one alone works as before; a project nobody knows matches nothing and is
 * no error; the choices of the filter still come from everything. Made-up data only.
 */

let dir: string;
let cleanup: () => Promise<void>;
let app: Awaited<ReturnType<typeof createApp>>;
let get: (q: string) => Promise<Response>;
const paths: Record<'acme' | 'beta' | 'gamma', string> = { acme: '', beta: '', gamma: '' };
const view = async (q: string) => (await (await get(q)).json()) as DeliverablesView;
const projectsOf = (v: DeliverablesView) => [...new Set(v.delivered.map((r) => r.projectPath))].sort();

before(async () => {
  ({ dir, cleanup } = await tempDir());
  for (const name of Object.keys(paths) as (keyof typeof paths)[]) {
    await mkdir(join(dir, name), { recursive: true });
    paths[name] = await realpath(join(dir, name));
  }
  const turn = (name: string) => [
    { files: { [`${name}.md`]: Buffer.from(`informe de ${name}`).toString('base64') } },
    { show: { path: `${name}.md`, caption: name } },
    { text: 'Listo.' },
  ];
  const engine = new FakeEngine({ turns: { 'haz acme': turn('acme'), 'haz beta': turn('beta'), 'haz gamma': turn('gamma') } }, fakeDisk);
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  get = (q: string) => fetch(`${base}/api/deliverables${q}`, { headers: h });
  for (const name of Object.keys(paths) as (keyof typeof paths)[]) {
    await post('/api/projects', { path: paths[name] });
    await post('/api/sessions', { cwd: paths[name], text: `haz ${name}`, permissionMode: 'default' });
  }
  await until(async () => (await view('?group=1')).delivered.length === 3, 'each project delivered its document');
});

after(async () => {
  await app.close();
  await cleanup();
});

const q = (...projects: string[]) => `?group=1${projects.map((p) => `&project=${encodeURIComponent(p)}`).join('')}`;

test('deliverables filtered by two projects return rows of both and only those', async () => {
  const v = await view(q(paths.acme, paths.beta));
  assert.deepEqual(projectsOf(v), [paths.acme, paths.beta].sort());
  assert.equal(v.deliveredTotal, 2);
  assert.deepEqual([...v.projects].sort(), Object.values(paths).sort(), 'the choices of the filter still come from everything');
});

test('one project still works as before', async () => {
  const v = await view(q(paths.gamma));
  assert.deepEqual(projectsOf(v), [paths.gamma]);
  assert.equal(v.deliveredTotal, 1);
});

test('an unknown project in the list is ignored, not an error', async () => {
  const res = await get(q(paths.acme, join(dir, 'gone')));
  assert.equal(res.status, 200);
  assert.deepEqual(projectsOf((await res.json()) as DeliverablesView), [paths.acme]);
  // Only unknown ones: nothing matches, as one unknown project did before.
  assert.equal((await view(q(join(dir, 'gone')))).deliveredTotal, 0);
});

test('too many projects, or an empty one, is a bad query', async () => {
  assert.equal((await get(q(...Array.from({ length: 50 }, (_, n) => `/w/p${n}`)))).status, 200, 'fifty is fine');
  assert.equal((await get(q(...Array.from({ length: 51 }, (_, n) => `/w/p${n}`)))).status, 400);
  assert.equal((await get('?project=')).status, 400);
});

test('`q` finds a document by its name through the route; an empty or endless one is a bad query', async () => {
  const v = await view('?group=1&q=ACME');
  assert.deepEqual(v.delivered.map((r) => r.name), ['acme.md']);
  assert.equal(v.deliveredTotal, 1);
  assert.equal((await get('?group=1&q=')).status, 400);
  assert.equal((await get(`?group=1&q=${'x'.repeat(201)}`)).status, 400);
});
