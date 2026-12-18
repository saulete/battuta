import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { request, type IncomingMessage } from 'node:http';
import { signInSource } from '../src/server/routes/sign-in.ts';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { setPassword } from '../src/core/password.ts';
import { issueSession, OpenCodes, SessionWatch, type AuthConfig } from '../src/server/auth.ts';
import { createHttpServer } from '../src/server/http.ts';
import { EventHub } from '../src/server/events.ts';
import { RECENT_SIGN_IN_MS } from '../src/server/routes/passkeys.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Signing in against guessing and lock-outs (spec 4): password attempts limited per address and in
 * all, also when sent at once; «Cerrar sesión en todos los dispositivos»; a recent sign-in to add or
 * remove a passkey; the security headers.
 */

const GOOD = 'correct horse battery staple';
const PUBLIC = 'https://battuta.example.com';
const json = { 'content-type': 'application/json' };

async function start(o: { env?: Record<string, string>; password?: boolean; dir?: string } = {}) {
  const t = o.dir ? { dir: o.dir, cleanup: async () => {} } : await tempDir();
  const home = join(t.dir, 'home');
  if (o.password) await setPassword(home, GOOD);
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, ...o.env },
    port: 0, webRoot: t.dir, engine: new FakeEngine(),
  });
  const base = `http://127.0.0.1:${app.port}`;
  const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) });
  const signIn = async (): Promise<string> => {
    const { code } = (await (await post('/api/open-code', {}, { 'x-battuta-token': app.token })).json()) as { code: string };
    return ((await (await post('/api/login', { code })).json()) as { session: string }).session;
  };
  return {
    dir: t.dir, app, base, post, signIn,
    get: (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers }),
    stop: () => app.close(),
    close: async () => { await app.close(); await t.cleanup(); },
  };
}

test('password guesses sent at once over HTTP are held to five, and the right one waits too', async () => {
  const s = await start({ password: true });
  try {
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => s.post('/api/login/password', { password: `guess-${i}` }).then((r) => r.status)));
    assert.equal(answers.filter((c) => c === 401).length, 5);
    assert.equal(answers.filter((c) => c === 429).length, 15);
    assert.equal((await s.post('/api/login/password', { password: GOOD })).status, 429);
  } finally { await s.close(); }
});

test('behind the proxy of a public address each browser address has its own limit', async () => {
  const s = await start({ password: true, env: { BATTUTA_PUBLIC_URL: PUBLIC } });
  try {
    const from = (ip: string) => ({ 'x-forwarded-for': `198.51.100.1, ${ip}` });
    for (let i = 0; i < 5; i++) assert.equal((await s.post('/api/login/password', { password: `w-${i}` }, from('203.0.113.5'))).status, 401);
    assert.equal((await s.post('/api/login/password', { password: GOOD }, from('203.0.113.5'))).status, 429);
    // The address the proxy added is the last one; what the browser wrote before it does not count.
    assert.equal((await s.post('/api/login/password', { password: GOOD }, { 'x-forwarded-for': '203.0.113.5, 203.0.113.77' })).status, 200);
    assert.equal((await s.post('/api/login/password', { password: GOOD }, from('203.0.113.6'))).status, 200);
  } finally { await s.close(); }
});

test('the source of an attempt: the connection, the proxy’s last forwarded address, an IPv6 by its /64', () => {
  const req = (peer: string, xff?: string | string[]) => ({ socket: { remoteAddress: peer }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } }) as unknown as IncomingMessage;
  assert.equal(signInSource(req('203.0.113.4', '198.51.100.9'), false), '203.0.113.4', 'no public address: the header is not read');
  assert.equal(signInSource(req('::ffff:10.0.0.2', '198.51.100.1, 198.51.100.9'), true), '10.0.0.2|198.51.100.9');
  assert.equal(signInSource(req('10.0.0.2', ['198.51.100.1', '198.51.100.9']), true), '10.0.0.2|198.51.100.9');
  assert.equal(signInSource(req('10.0.0.2', 'not-an-address'), true), '10.0.0.2');
  assert.equal(signInSource(req('10.0.0.2'), true), '10.0.0.2');
  const a = signInSource(req('10.0.0.2', '2001:db8:1:2:aaaa::1'), true);
  assert.equal(a, '10.0.0.2|2001:db8:1:2::/64');
  assert.equal(signInSource(req('10.0.0.2', '2001:0db8:0001:0002:ffff:1:2:3'), true), a, 'the same /64, written in full');
  assert.equal(signInSource(req('2001:db8::5'), false), '2001:db8:0:0::/64');
});

test('a proxy that passes the browser’s own X-Forwarded-For through lets it choose its source: the guide asks the proxy to set it', async () => {
  const s = await start({ password: true, env: { BATTUTA_PUBLIC_URL: PUBLIC } });
  try {
    // The proxy forwards whatever the browser wrote, without adding the address it saw: an attacker
    // names the owner's address and spends its five attempts, or names a new one each time.
    const owner = { 'x-forwarded-for': '203.0.113.50' };
    for (let i = 0; i < 5; i++) assert.equal((await s.post('/api/login/password', { password: `w-${i}` }, owner)).status, 401);
    assert.equal((await s.post('/api/login/password', { password: GOOD }, owner)).status, 429, 'the owner’s address is spent by someone else');
    assert.equal((await s.post('/api/login/password', { password: `w-x` }, { 'x-forwarded-for': '203.0.113.51' })).status, 401, 'and a fresh one is free');
    // A proxy that appends the address it saw (or overwrites the header) puts the real one last.
    assert.equal((await s.post('/api/login/password', { password: GOOD }, { 'x-forwarded-for': '203.0.113.50, 198.51.100.200' })).status, 200);
  } finally { await s.close(); }
});

test('without a public address a forwarded header is not believed: every request is the same source', async () => {
  const s = await start({ password: true });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await s.post('/api/login/password', { password: `w-${i}` }, { 'x-forwarded-for': `203.0.113.${i}` })).status, 401);
    assert.equal((await s.post('/api/login/password', { password: GOOD }, { 'x-forwarded-for': '203.0.113.99' })).status, 429);
  } finally { await s.close(); }
});

test('«Cerrar sesión en todos los dispositivos» ends every page session, also after a restart; the token and new sign-ins still work', async () => {
  const t = await tempDir();
  let s = await start({ dir: t.dir });
  try {
    const mine = await s.signIn();
    const other = await s.signIn();
    assert.equal((await s.get('/api/passkeys/available')).ok, true);
    assert.equal(((await (await s.get('/api/passkeys/available')).json()) as { signOutAll: boolean }).signOutAll, true);
    assert.equal((await s.post('/api/sign-out-everywhere', {}, {})).status, 401, 'only a signed-in page');
    assert.equal((await s.post('/api/sign-out-everywhere', {}, { 'x-battuta-session': mine })).status, 204);
    for (const session of [mine, other]) assert.equal((await s.get('/api/state', { 'x-battuta-session': session })).status, 401);
    assert.equal((await s.post('/api/open-code', {}, { 'x-battuta-token': s.app.token })).status, 200, 'the master token stays');
    const fresh = await s.signIn();
    assert.equal((await s.get('/api/state', { 'x-battuta-session': fresh })).status, 200);
    await s.stop();
    s = await start({ dir: t.dir });
    assert.equal((await s.get('/api/state', { 'x-battuta-session': other })).status, 401, 'a restart does not bring them back');
    assert.equal((await s.get('/api/state', { 'x-battuta-session': fresh })).status, 200);
  } finally { await s.stop(); await t.cleanup(); }
});

test('with an extension that signs people in, «Cerrar sesión en todos los dispositivos» is not offered and its route is 404', async () => {
  const t = await tempDir();
  const ext = join(t.dir, 'extension.mjs');
  await writeFile(ext, `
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
  };
}
`);
  await mkdir(join(t.dir, 'user'), { recursive: true });
  const s = await start({ dir: t.dir, env: { BATTUTA_CONTAINER: '1', BATTUTA_EXTENSION: ext, EXT_HOME: join(t.dir, 'people', 'p1'), HOME: join(t.dir, 'user') } });
  try {
    const available = (await (await s.get('/api/passkeys/available')).json()) as { enabled: boolean; signOutAll: boolean };
    assert.deepEqual({ enabled: available.enabled, signOutAll: available.signOutAll }, { enabled: false, signOutAll: false });
    const session = await s.signIn();
    assert.equal((await s.post('/api/sign-out-everywhere', {}, { 'x-battuta-session': session })).status, 404);
    assert.equal((await s.get('/api/state', { 'x-battuta-session': session })).status, 200, 'nothing was closed');
  } finally { await s.stop(); await t.cleanup(); }
});

test('adding or removing a passkey asks for a recent sign-in, never with a 401 that signs the page out', async () => {
  const s = await start({ env: { BATTUTA_PUBLIC_URL: PUBLIC } });
  try {
    const old = issueSession(s.app.token, Date.now() - RECENT_SIGN_IN_MS - 1000).value;
    assert.equal((await s.get('/api/state', { 'x-battuta-session': old })).status, 200, 'still a valid session');
    for (const [path, body] of [['/api/passkeys/register/options', {}], ['/api/passkeys/remove', { id: 'abc' }], ['/api/passkeys/register/verify', { name: 'x', response: { id: 'a', rawId: 'a', type: 'public-key', response: {} } }]] as const) {
      const r = await s.post(path, body, { 'x-battuta-session': old });
      assert.equal(r.status, 403, path);
      assert.deepEqual(await r.json(), { error: 'sign-in-again' });
    }
    const fresh = await s.signIn();
    assert.equal((await s.post('/api/passkeys/register/options', {}, { 'x-battuta-session': fresh })).status, 200);
    assert.equal((await s.post('/api/passkeys/remove', { id: 'abc' }, { 'x-battuta-session': fresh })).status, 404);
  } finally { await s.close(); }
});

test('the headers: a Permissions-Policy everywhere, Strict-Transport-Security only with a public https address', async () => {
  const local = await start();
  try {
    for (const path of ['/', '/api/passkeys/available', '/nope']) {
      const r = await local.get(path);
      assert.match(r.headers.get('permissions-policy') ?? '', /camera=\(\), microphone=\(\)/, path);
      assert.equal(r.headers.get('strict-transport-security'), null, path);
    }
  } finally { await local.close(); }
  const server = await start({ env: { BATTUTA_PUBLIC_URL: PUBLIC } });
  try {
    for (const path of ['/', '/api/passkeys/available', '/api/state']) {
      assert.equal((await server.get(path)).headers.get('strict-transport-security'), 'max-age=31536000', path);
    }
  } finally { await server.close(); }
});

test('closing every session ends an open event stream at once, without waiting for its beat', async () => {
  const auth: AuthConfig = { token: 't'.repeat(43), port: 0, allowedOrigins: [], watch: new SessionWatch() };
  const server = createHttpServer({
    auth, hub: new EventHub(), assets: async () => null, codes: new OpenCodes(), i18n: () => ({ lang: 'es', theme: 'auto' }), routes: [], beatMs: 3_600_000,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  auth.port = (server.address() as AddressInfo).port;
  try {
    let ended = false;
    let data = '';
    await new Promise<void>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: auth.port, path: '/api/events', headers: { host: `127.0.0.1:${auth.port}`, 'x-battuta-session': issueSession(auth.token).value } }, (res) => {
        res.on('data', (c: Buffer) => { data += c.toString(); });
        res.on('end', () => { ended = true; });
        resolve();
      });
      req.on('error', reject);
      req.end();
    });
    await until(() => data.includes('event: hello'), 'the stream to open');
    auth.watch!.recheck();
    assert.equal(ended, false, 'a live session keeps its stream');
    auth.sessionsSince = Date.now() + 1;
    auth.watch!.recheck();
    await until(() => ended, 'the stream to end at once');
  } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
});

test('an open event stream ends at its next beat once its session is closed', async () => {
  const auth: AuthConfig = { token: 't'.repeat(43), port: 0, allowedOrigins: [] };
  const server = createHttpServer({
    auth, hub: new EventHub(), assets: async () => null, codes: new OpenCodes(), i18n: () => ({ lang: 'es', theme: 'auto' }), routes: [], beatMs: 30,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  auth.port = (server.address() as AddressInfo).port;
  try {
    let ended = false;
    let data = '';
    await new Promise<void>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: auth.port, path: '/api/events', headers: { host: `127.0.0.1:${auth.port}`, 'x-battuta-session': issueSession(auth.token).value } }, (res) => {
        assert.equal(res.statusCode, 200);
        res.on('data', (c: Buffer) => { data += c.toString(); });
        res.on('end', () => { ended = true; });
        resolve();
      });
      req.on('error', reject);
      req.end();
    });
    await until(() => data.split(': keep-alive').length > 2, 'two beats on a live session');
    assert.equal(ended, false, 'a live session keeps its stream');
    auth.sessionsSince = Date.now() + 1;
    await until(() => ended, 'the stream to end');
  } finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
});
