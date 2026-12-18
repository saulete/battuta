import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createHttpServer, sendJson, type HttpDeps, type Route } from '../src/server/http.ts';
import { issueSession, OpenCodes, type AuthConfig } from '../src/server/auth.ts';
import { EventHub } from '../src/server/events.ts';

/**
 * The door itself: the core's signed-in routes answer only its person; the dispatcher
 * tells the core's routes from the extension's by where they were given, never by a mark on the route.
 */

const ok: Route['handler'] = ({ res }) => sendJson(res, 200, { ran: true });

async function serve(o: { routes: Route[]; extensionRoutes?: Route[]; owner: () => boolean }) {
  const auth: AuthConfig = { token: 't'.repeat(43), port: 0, allowedOrigins: [] };
  let ran = 0;
  const count = (r: Route): Route => ({ ...r, handler: (c) => { ran++; return r.handler(c); } });
  const deps: HttpDeps = {
    auth, hub: new EventHub(), assets: async () => null, codes: new OpenCodes(), i18n: () => ({ lang: 'es', theme: 'auto' }),
    routes: o.routes.map(count), extensionRoutes: (o.extensionRoutes ?? []).map(count),
    owns: async () => o.owner(),
  };
  const server = createHttpServer(deps);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  auth.port = (server.address() as AddressInfo).port;
  const session = issueSession(auth.token).value;
  const call = (method: string, path: string, headers: Record<string, string> = { 'x-battuta-session': session }) =>
    fetch(`http://127.0.0.1:${auth.port}${path}`, { method, headers: { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
  return { call, token: auth.token, ran: () => ran, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('a core route with an invented `extension: true` is still behind the door; the extension’s own are not', async () => {
  const sneaky = { method: 'GET', path: '/api/sneaky', access: 'session', handler: ok, extension: true } as unknown as Route;
  const s = await serve({ routes: [sneaky], extensionRoutes: [{ method: 'GET', path: '/api/ext', access: 'session', handler: ok }], owner: () => false });
  try {
    assert.equal((await s.call('GET', '/api/sneaky')).status, 404, 'no mark lets a core route past the door');
    assert.equal((await s.call('GET', '/api/ext')).status, 200, 'the extension decides on its own routes');
    assert.equal(s.ran(), 1, 'only the extension’s handler ran');
  } finally { await s.close(); }
});

test('an extension route on a core path does not open it: the core’s route wins and keeps its door', async () => {
  const s = await serve({
    routes: [{ method: 'GET', path: '/api/sessions', access: 'session', handler: ok }],
    extensionRoutes: [{ method: 'GET', path: '/api/sessions', access: 'session', handler: ok }, { method: 'GET', path: '/api/', prefix: true, access: 'session', handler: ok }],
    owner: () => false,
  });
  try {
    assert.equal((await s.call('GET', '/api/sessions')).status, 404);
    assert.equal(s.ran(), 0);
  } finally { await s.close(); }
});

test('the door answers exactly what a missing path answers, also for a wrong method, and runs before the handler', async () => {
  let owner = false;
  const s = await serve({ routes: [{ method: 'POST', path: '/api/act', access: 'session', handler: ok }, { method: 'GET', path: '/api/read/:id', access: 'session', handler: ok }], owner: () => owner });
  try {
    const shape = async (r: Response) => ({ status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), body: await r.text() });
    const missing = await shape(await s.call('GET', '/api/nothing-here'));
    assert.equal(missing.status, 404);
    for (const [m, p] of [['POST', '/api/act'], ['GET', '/api/read/abc'], ['GET', '/api/act']] as const) assert.deepEqual(await shape(await s.call(m, p)), missing, `${m} ${p}`);
    assert.equal(s.ran(), 0, 'no handler ran for another person');
    owner = true;
    assert.equal((await s.call('GET', '/api/act')).status, 405, 'its owner still hears the wrong method');
    assert.equal((await s.call('POST', '/api/act')).status, 200);
  } finally { await s.close(); }
});

test('the master token is the server, not a person: a session-or-master route takes it; with a page session, the door', async () => {
  const s = await serve({ routes: [{ method: 'POST', path: '/api/stop', access: 'session-or-master', handler: ok }], owner: () => false });
  try {
    assert.equal((await s.call('POST', '/api/stop', { 'x-battuta-token': s.token })).status, 200);
    assert.equal((await s.call('POST', '/api/stop')).status, 404);
  } finally { await s.close(); }
});

test('a door that cannot tell is closed', async () => {
  const s = await serve({ routes: [{ method: 'GET', path: '/api/x', access: 'session', handler: ok }], owner: () => { throw new Error('down'); } });
  try { assert.equal((await s.call('GET', '/api/x')).status, 404); } finally { await s.close(); }
});

test('a wrong method on a path only the extension has is the extension’s business: 405, not the door', async () => {
  const s = await serve({ routes: [], extensionRoutes: [{ method: 'POST', path: '/api/ext/act', access: 'session', handler: ok }], owner: () => false });
  try { assert.equal((await s.call('GET', '/api/ext/act')).status, 405); } finally { await s.close(); }
});

// The type says it too: a route has no field the dispatcher could read to skip the door.
const typed: Route = {
  method: 'GET', path: '/api/x', access: 'session', handler: ok,
  // @ts-expect-error a route carries no mark of whose it is
  extension: true,
};
void typed;
