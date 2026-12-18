import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';

/**
 * The routine routes that stay (spec 6), as a closed list: the old `assist` and `try` are gone, and so
 * are the old builder's `/api/routines/builder/:key` routes (piece 3: they were the page's own, no
 * extension used them); `:id/change` is there for «Editar» (a POST that opens or reuses the routine's
 * session; there is no GET). A new one has to be added here with its method.
 */
const KEPT = [
  'GET /api/routines',
  // A flow routine (plan of Flujos, P8a): «Qué hace», the card, «Probar» on it and the box again.
  // A script routine whose code changed: its code as it is now, for the card.
  'GET /api/routines/:id/code',
  'GET /api/routines/:id/flow',
  // The failure the latest runs of a routine with steps show repeated.
  'GET /api/routines/:id/flow/hint',
  // The state the flow keeps between runs («Dejó», the cases and what was written).
  'GET /api/routines/:id/flow/memory',
  // A routine that sends through the mail, with the person's consent (Correo · 14).
  'GET /api/routines/:id/mail-send',
  'GET /api/routines/calendar',
  'GET /api/routines/calendar/ics',
  'GET /api/routines/calendar/subscription',
  'GET /api/routines/preview',
  'GET /api/routines/proposals/:pid/flow',
  'GET /api/routines/python',
  // Trust in a project's repository for routines in a worktree.
  'GET /api/routines/repo-trust',
  'GET /api/routines/repo-trust/state',
  // Only read: the drawing of a flow beside the chat of the session that writes it.
  'GET /api/routines/session-flow/:sid',
  'POST /api/routines',
  'POST /api/routines/:id',
  'POST /api/routines/:id/change',
  // A script routine whose code changed: its code as it is now, and «Permitir».
  'POST /api/routines/:id/code',
  // «Cambiar» what a flow routine reads and where it leaves files.
  'POST /api/routines/:id/flow/chosen',
  'POST /api/routines/:id/flow/confirm',
  // «Dejó» and the memory of a flow across runs, and the model of one step.
  'POST /api/routines/:id/flow/memory/back',
  'POST /api/routines/:id/flow/memory/reset',
  'POST /api/routines/:id/flow/steps/:sid/model',
  // «Volver a esta versión» of a file a routine with steps writes as «siempre el mismo».
  'POST /api/routines/:id/flow/versions/:vid/restore',
  // A routine that sends through the mail, with the person's consent (Correo · 14).
  'POST /api/routines/:id/mail-send',
  'POST /api/routines/:id/remove',
  'POST /api/routines/:id/restore',
  'POST /api/routines/:id/run',
  // A session about the routine and its steps: «Pasarla a pasos», «Arreglarla», «Editar con IA», «Buscar mejoras».
  'POST /api/routines/:id/session',
  'POST /api/routines/calendar/subscription',
  'POST /api/routines/calendar/subscription/revoke',
  'POST /api/routines/from-session',
  'POST /api/routines/proposals/:pid/accept',
  'POST /api/routines/proposals/:pid/discard',
  'POST /api/routines/proposals/:pid/flow/try',
  'POST /api/routines/proposals/:pid/try',
  'POST /api/routines/python/download',
  'POST /api/routines/repo-trust',
  'POST /api/routines/templates/:id/use',
];

test('the routine routes are the kept list: the old assist, try and builder routes are gone', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    await mkdir(home, { recursive: true });
    await mkdir(join(t.dir, 'claude'), { recursive: true });
    const app = await createApp({
      env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: t.dir, engine: new FakeEngine(),
    });
    try {
      const got = app.routes()
        .filter((r) => r.path === '/api/routines' || r.path.startsWith('/api/routines/'))
        .map((r) => `${r.method} ${r.path}`)
        .sort();
      assert.deepEqual(got, KEPT);
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});

test('an old builder route answers 404, as any address that does not exist', async () => {
  const t = await tempDir();
  try {
    const home = join(t.dir, 'home');
    await mkdir(home, { recursive: true });
    await mkdir(join(t.dir, 'claude'), { recursive: true });
    const app = await createApp({
      env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: t.dir, engine: new FakeEngine(),
    });
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const key = 'd-00000000-0000-4000-8000-000000000001';
      assert.equal((await fetch(`${base}/api/routines/builder/${key}`, { headers: h })).status, 404);
      for (const tail of ['message', 'save', 'try', 'close']) {
        assert.equal((await fetch(`${base}/api/routines/builder/${key}/${tail}`, { method: 'POST', headers: h, body: '{}' })).status, 404, tail);
      }
    } finally { await app.close(); }
  } finally { await t.cleanup(); }
});
