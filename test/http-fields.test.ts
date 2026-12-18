import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * An invalid body (src/server/http.ts, `body()`): 400 `invalid` with the fields that failed, as
 * `{ path, code }` from zod's issues — never the value, capped and without duplicates, and never
 * `unrecognized_keys` (its paths are the object and its message carries the keys the sender wrote).
 */
async function start(dir: string) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { a, post };
}

const draft = (over: Record<string, unknown> = {}) => ({ projectPath: '/w/x', name: 'informe', schedule: '0 9 * * *', prompt: 'hazlo', ...over });

test('an invalid body says which fields failed and never their values', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const r = await c.post('/api/routines', { draft: {} });
      assert.equal(r.status, 400);
      const body = (await r.json()) as { error: string; fields: { path: string; code: string }[] };
      assert.equal(body.error, 'invalid');
      const paths = body.fields.map((f) => f.path);
      assert.ok(paths.includes('draft.projectPath'));
      assert.ok(paths.includes('draft.name'));
      assert.ok(paths.includes('draft.schedule'));
      assert.equal(JSON.stringify(body).includes('hazlo'), false, 'no value from the body');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a value that failed never comes back', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const r = await c.post('/api/routines', { draft: { projectPath: '/w/x', name: 42, schedule: '0 9 * * *', prompt: 'hazlo' } });
      assert.equal(r.status, 400);
      const body = (await r.json()) as { error: string; fields: { path: string; code: string }[] };
      assert.ok(body.fields.some((f) => f.path === 'draft.name'));
      assert.equal(JSON.stringify(body).includes('42'), false, 'the value is not echoed');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('the server caps the count at 50', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const values = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['x'.repeat(120) + i, 'a']));
      const r = await c.post('/api/routines', { draft: draft({ prompt: undefined, recipe: { name: 'r1', values } }) });
      assert.equal(r.status, 400);
      const body = (await r.json()) as { fields: { path: string; code: string }[] };
      assert.equal(body.fields.length, 50);
      assert.ok(body.fields.every((f) => f.path.length <= 200));
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a long id from the body is cut, and unrecognized keys are left out', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      const long = 'x'.repeat(300);
      const r = await c.post('/api/routines', { draft: draft({ prompt: undefined, recipe: { name: 'r1', values: { [long]: 'a' } } }), extra: 'secret' });
      assert.equal(r.status, 400);
      const body = (await r.json()) as { error: string; fields: { path: string; code: string }[] };
      assert.equal(body.error, 'invalid');
      assert.ok(body.fields.length > 0, 'the long id is a field');
      for (const f of body.fields) {
        assert.ok(f.path.length <= 200, `capped: ${f.path.length}`);
        assert.notEqual(f.code, 'unrecognized_keys');
      }
      assert.equal(JSON.stringify(body).includes('secret'), false, 'the extra key is never echoed');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
