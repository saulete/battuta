import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRequest, issueSession, readSession, verifySession, whoamiProof, OpenCodes, SESSION_DAYS, type RouteAccess } from '../src/server/auth.ts';

const cfg = { token: 'tok-123', port: 8790, allowedOrigins: [] as string[] };
const host = '127.0.0.1:8790';
const session = issueSession(cfg.token);
const sh = { 'x-battuta-session': session.value };
const check = (method: string, headers: Record<string, string>, access: RouteAccess = 'session') =>
  checkRequest({ method, headers }, cfg, access);

test('a session header passes for GET and POST and reports its sid and when it was issued', async () => {
  const issued = Number(session.value.split('.')[1]);
  assert.deepEqual(await check('GET', { host, ...sh }), { ok: true, sid: session.sid, issued, via: 'session' });
  assert.deepEqual(await check('POST', { host, ...sh }), { ok: true, sid: session.sid, issued, via: 'session' });
});

test('closing every session refuses those issued before, keeps the master token, and lets new ones in', async () => {
  const now = Date.now();
  const before = issueSession(cfg.token, now - 1000);
  const closed = { ...cfg, sessionsSince: now };
  assert.equal(readSession(closed, before.value, now), null);
  const r = await checkRequest({ method: 'GET', headers: { host, 'x-battuta-session': before.value } }, closed, 'session');
  assert.ok(!r.ok && r.status === 401);
  assert.deepEqual(await checkRequest({ method: 'GET', headers: { host, 'x-battuta-token': cfg.token } }, closed, 'session-or-master'), { ok: true, via: 'master' });
  const after = issueSession(cfg.token, now);
  assert.equal(readSession(closed, after.value, now)?.sid, after.sid);
});

test('a cookie is not a session: a server on another port would receive it', async () => {
  const r = await check('GET', { host, cookie: `battuta_session=${session.value}` });
  assert.ok(!r.ok && r.status === 401);
});

test('sessions are signed with the token, expire, and die when the token rotates', async () => {
  assert.equal(verifySession(cfg.token, session.value), session.sid);
  assert.equal(verifySession('another-token', session.value), null);
  const [sid, issued, sig] = session.value.split('.');
  assert.equal(verifySession(cfg.token, `${sid}.${issued}.forged`), null);
  assert.equal(verifySession(cfg.token, `${sid}.${Number(issued) + 1}.${sig}`), null);
  const old = issueSession(cfg.token, Date.now() - (SESSION_DAYS + 1) * 864e5);
  assert.equal(verifySession(cfg.token, old.value), null);
  assert.equal(verifySession(cfg.token, 'garbage'), null);
});

test('the master token is not a page session, and a session is not the master token', async () => {
  const r = await check('GET', { host, 'x-battuta-session': cfg.token });
  assert.ok(!r.ok && r.status === 401);
  const m = await check('POST', { host, ...sh }, 'master');
  assert.ok(!m.ok && m.status === 401);
  assert.deepEqual(await check('POST', { host, 'x-battuta-token': 'tok-123' }, 'master'), { ok: true, via: 'master' });
  assert.deepEqual(await check('POST', { host, 'x-battuta-token': 'tok-123' }, 'session-or-master'), { ok: true, via: 'master' });
  assert.equal((await check('POST', { host, ...sh }, 'session-or-master')).ok, true);
  assert.equal((await check('POST', { host, 'x-battuta-token': 'nope' }, 'session-or-master')).ok, false);
});

test('no session or a wrong one is 401', async () => {
  assert.equal((await check('GET', { host })).ok, false);
  const r = await check('GET', { host, 'x-battuta-session': 'nope' });
  assert.ok(!r.ok && r.status === 401);
});

test('a foreign Host is 403 (DNS rebinding); localhost is not accepted either', async () => {
  for (const h of ['evil.example:8790', '127.0.0.1:9999', '0.0.0.0:8790', 'localhost:8790', '']) {
    const r = await check('GET', { host: h, ...sh });
    assert.ok(!r.ok && r.status === 403, h);
  }
});

test('a foreign Origin or cross-site fetch is 403, the own origin passes', async () => {
  const bad = await check('POST', { host, ...sh, origin: 'https://evil.example' });
  assert.ok(!bad.ok && bad.status === 403);
  assert.equal((await check('POST', { host, ...sh, origin: 'http://127.0.0.1:8790' })).ok, true);
  assert.equal((await check('GET', { host, ...sh, origin: 'null' })).ok, false);
  assert.equal((await check('GET', { host, ...sh, 'sec-fetch-site': 'cross-site' })).ok, false);
  assert.equal((await check('GET', { host, origin: 'https://evil.example' }, 'public')).ok, false);
});

// A link opened from another app (a QR code read by the camera, a webmail, a chat): the browser
// marks the top-level navigation cross-site. Only that may come in, and only to the page shell.
const nav = { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

test('a cross-site top-level navigation opens the page shell, and nothing more', async () => {
  assert.deepEqual(await check('GET', nav, 'page'), { ok: true, via: 'page' });
  assert.deepEqual(await check('GET', { ...nav, 'sec-fetch-user': '?1' }, 'page'), { ok: true, via: 'page' });
  // The shell behaves as a public route for everything else.
  assert.deepEqual(await check('GET', { host }, 'page'), { ok: true, via: 'page' });
  assert.deepEqual(await check('GET', { host, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'page'), { ok: true, via: 'page' });
  assert.equal((await check('GET', { ...nav, host: 'evil.example:8790' }, 'page')).ok, false, 'Host still checked');
});

test('a cross-site navigation to any other route is still 403 (API, assets, sign-in, sockets)', async () => {
  for (const access of ['public', 'session', 'master', 'session-or-master'] as RouteAccess[]) {
    const r = await check('GET', { ...nav, ...sh, 'x-battuta-token': cfg.token }, access);
    assert.ok(!r.ok && r.status === 403 && r.reason === 'cross-site', access);
  }
});

test('cross-site requests to the page that are not a top-level GET navigation are 403', async () => {
  const cases: Array<[string, string, Record<string, string>]> = [
    ['HEAD', 'head', nav],
    ['POST', 'form from another site', { ...nav, origin: 'https://evil.example' }],
    ['POST', 'form without Origin', nav],
    ['GET', 'foreign Origin', { ...nav, origin: 'https://evil.example' }],
    ['GET', 'opaque Origin', { ...nav, origin: 'null' }],
    ['GET', 'Origin on a cross-site navigation', { ...nav, origin: 'http://127.0.0.1:8790' }],
    ['GET', 'iframe', { ...nav, 'sec-fetch-dest': 'iframe' }],
    ['GET', 'frame', { ...nav, 'sec-fetch-dest': 'frame' }],
    ['GET', 'embed', { ...nav, 'sec-fetch-dest': 'embed' }],
    ['GET', 'object', { ...nav, 'sec-fetch-dest': 'object' }],
    ['GET', 'fetch', { ...nav, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }],
    ['GET', 'no-cors subresource', { ...nav, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' }],
    ['GET', 'websocket', { ...nav, 'sec-fetch-mode': 'websocket', 'sec-fetch-dest': 'websocket' }],
    ['GET', 'missing Mode', { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' }],
    ['GET', 'missing Dest', { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }],
    ['GET', 'no metadata but cross-site', { host, 'sec-fetch-site': 'cross-site' }],
  ];
  for (const [method, label, headers] of cases) {
    const r = await check(method, headers, 'page');
    assert.ok(!r.ok && r.status === 403, label);
  }
});

test('public routes skip the session but not Host', async () => {
  assert.deepEqual(await check('GET', { host }, 'public'), { ok: true, via: 'public' });
  assert.equal((await check('GET', { host: 'evil:8790' }, 'public')).ok, false);
});

test('allowed origins from settings are accepted for Host and Origin', async () => {
  const c = { ...cfg, allowedOrigins: ['https://box.tailnet.example'] };
  assert.equal((await checkRequest({ method: 'GET', headers: { host: 'box.tailnet.example', ...sh, origin: 'https://box.tailnet.example' } }, c, 'session')).ok, true);
});

test('one-time open codes work once and expire after 60 s', async () => {
  const codes = new OpenCodes();
  const now = 1_000_000;
  const a = codes.issue(now);
  assert.equal(codes.redeem(a, now + 1000), true);
  assert.equal(codes.redeem(a, now + 1000), false, 'single use');
  const b = codes.issue(now);
  assert.equal(codes.redeem(b, now + 61_000), false, 'expired');
  assert.equal(codes.redeem('made-up', now), false);
  assert.equal(codes.redeem(undefined, now), false);
});

test('the identity proof depends on the token and the nonce', async () => {
  assert.equal(whoamiProof('t', 'n1'), whoamiProof('t', 'n1'));
  assert.notEqual(whoamiProof('t', 'n1'), whoamiProof('t', 'n2'));
  assert.notEqual(whoamiProof('t', 'n1'), whoamiProof('u', 'n1'));
});
