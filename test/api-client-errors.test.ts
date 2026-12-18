import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { clientErrorRoutes, CLIENT_ERRORS_PER_WINDOW } from '../src/server/routes/client-errors.ts';
import { scrubClientText, CLIENT_ERROR_MESSAGE_MAX, CLIENT_ERROR_STACK_MAX } from '../src/shared/client-error.ts';
import { tempDir } from './helpers.ts';

/**
 * A page error into the server's log (spec 4): signed-in pages only, one line, scrubbed and cut again
 * here, limited per page; never kept anywhere else.
 */

const report = (over: Record<string, unknown> = {}) => ({ message: 'TypeError: x is undefined', stack: 'at Screen (/app-ABC.js:1:2)', screen: 'routines', page: 'abc123', source: 'boundary', at: 1, ...over });

test('only a signed-in page may report, and only these fields; one scrubbed line in the log', async () => {
  const t = await tempDir();
  const a = await createApp({ env: { BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: t.dir, engine: new FakeEngine() });
  const lines: string[] = [];
  const was = console.error;
  console.error = (...args: unknown[]) => { const s = args.map(String).join(' '); if (s.startsWith('page error:')) lines.push(s); else was(...args); };
  try {
    const base = `http://127.0.0.1:${a.port}`;
    const anon = await fetch(`${base}/api/client-errors`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report()) });
    assert.equal(anon.status, 401, 'not without a session');
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const post = (body: unknown) => fetch(`${base}/api/client-errors`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ ...report(), chat: 'lo que escribí' })).status, 400, 'an unknown field is refused');
    const ok = await post(report({ message: 'Error: falló con "hola, esto es lo que escribí en el chat" en /Users/ana/notas.md', screen: 'session/abc-123?x=1' }));
    assert.equal(ok.status, 204);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0]!, /esto es lo que escribí|\/Users\/ana/);
    assert.match(lines[0]!, /"screen":"other"/, 'a screen that is not a plain route name is «other»');
  } finally { console.error = was; await a.close(); await t.cleanup(); }
});

test('reports are limited per signed-in page in a window; past it, 429 and nothing written', async () => {
  const lines: string[] = [];
  let clock = 0;
  const [route] = clientErrorRoutes({ log: (l) => lines.push(l), now: () => clock });
  const call = async (session: string) => {
    let status = 0;
    const res = { writeHead: (s: number) => { status = s; }, end: () => {}, setHeader: () => {} };
    try {
      await route!.handler({ req: { headers: { 'x-battuta-session': session } }, res, body: async () => report() } as never);
    } catch (e) { status = (e as { status?: number }).status ?? 500; }
    return status;
  };
  for (let i = 0; i < CLIENT_ERRORS_PER_WINDOW; i++) assert.equal(await call('a'), 204);
  assert.equal(await call('a'), 429);
  assert.equal(await call('b'), 204, 'another page has its own limit');
  assert.equal(lines.length, CLIENT_ERRORS_PER_WINDOW + 1);
  clock += 11 * 60_000;
  assert.equal(await call('a'), 204, 'again after the window');
});

test('scrubbing: addresses keep only their path, paths and keys go, long quotes go, and everything is cut', () => {
  assert.equal(scrubClientText('at http://127.0.0.1:8790/app-ABC.js:1:2 y https://x.test/a?token=abc#f', 200), 'at /app-ABC.js:1:2 y /a');
  assert.equal(scrubClientText('en C:\\Users\\ana\\x.md y /home/ana/y', 200), 'en [ruta] y [ruta]');
  assert.doesNotMatch(scrubClientText('token ghp_abcdefghijklmnopqrstu y 3f2a9c1e7b6d4f0a8e2c5b1d9f7a3e6c4b2d0f8a', 200), /ghp_abcdefgh|3f2a9c1e7b6d/);
  assert.equal(scrubClientText('x'.repeat(10_000), CLIENT_ERROR_MESSAGE_MAX).length <= CLIENT_ERROR_MESSAGE_MAX, true);
  assert.equal(scrubClientText('at a (b)\n'.repeat(2000), CLIENT_ERROR_STACK_MAX).length <= CLIENT_ERROR_STACK_MAX, true);
});
