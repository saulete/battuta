import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveListen } from '../src/server/listen.ts';
import { checkRequest, issueSession } from '../src/server/auth.ts';
import { cspFor } from '../src/server/html.ts';

test('by default Battuta listens only on 127.0.0.1, on the port from the settings', async () => {
  assert.deepEqual(resolveListen({}, 8790), { host: '127.0.0.1', port: 8790, publicUrl: 'http://127.0.0.1:8790' });
  assert.equal(resolveListen({ BATTUTA_PORT: '9000' }, 8790).port, 9000);
});

test('the platform\'s PORT is never read: only BATTUTA_PORT moves Battuta', async () => {
  // Platforms set PORT on their own; reading it would move an install that works on 8790.
  assert.equal(resolveListen({ PORT: '8080' }, 8790).port, 8790);
  assert.equal(resolveListen({ PORT: '8080', BATTUTA_CONTAINER: '1', BATTUTA_PORT: '8790' }, 8790).port, 8790);
});

test('listening beyond loopback needs the public https address', async () => {
  assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: '0.0.0.0' }, 8790), /BATTUTA_PUBLIC_URL/);
  assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: '0.0.0.0', BATTUTA_PUBLIC_URL: 'http://battuta.example.com' }, 8790), /https/);
  assert.throws(() => resolveListen({ BATTUTA_PUBLIC_URL: 'https://battuta.example.com/app' }, 8790), /origin/);
  assert.throws(() => resolveListen({ BATTUTA_PUBLIC_URL: 'not a url' }, 8790), /URL/);
  assert.throws(() => resolveListen({ BATTUTA_PORT: 'abc' }, 8790), /port/);
  const l = resolveListen({ BATTUTA_LISTEN_HOST: '0.0.0.0', BATTUTA_PUBLIC_URL: 'https://battuta.example.com/', BATTUTA_PORT: '8080' }, 8790);
  assert.deepEqual(l, { host: '0.0.0.0', port: 8080, publicUrl: 'https://battuta.example.com', publicOrigin: 'https://battuta.example.com' });
});

test('the listen host is only an IP address: names and other loopback addresses are refused, with or without a public address', async () => {
  const pub = 'https://battuta.example.com';
  for (const host of ['localhost', 'LocalHost', 'localhost.', 'ip6-localhost', 'localhost6', 'app.localhost', 'battuta.example.com', 'not a host', '127.0.0.1%lo0']) {
    assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: host }, 8790), /is not an IP address: use 127\.0\.0\.1/, host);
    assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: host, BATTUTA_PUBLIC_URL: pub }, 8790), /is not an IP address/, host);
  }
  for (const host of ['::1', '[::1]', '::0.0.0.1', '::0001', '0:0:0:0:0:0:0:1', '::1%lo0', '127.0.0.2', '127.255.255.254', '::ffff:127.0.0.2']) {
    assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: host }, 8790), /another loopback address: use 127\.0\.0\.1/, host);
    // The terminal reaches Battuta at 127.0.0.1 even behind a public address.
    assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: host, BATTUTA_PUBLIC_URL: pub }, 8790), /another loopback address/, host);
  }
  // Other spellings of 127.0.0.1 are the default, not server mode: no public address needed.
  for (const host of ['127.0.0.1', '127.1', '0x7f000001', '2130706433', '0177.0.0.1', '::ffff:127.0.0.1', '[::ffff:7f00:1]', ' 127.0.0.1 ']) {
    assert.deepEqual(resolveListen({ BATTUTA_LISTEN_HOST: host }, 8790), { host: '127.0.0.1', port: 8790, publicUrl: 'http://127.0.0.1:8790' }, host);
  }
  // Server mode, in canonical form; a zone is kept for listening.
  assert.equal(resolveListen({ BATTUTA_LISTEN_HOST: '0.0.0.0', BATTUTA_PUBLIC_URL: pub }, 8790).host, '0.0.0.0');
  assert.equal(resolveListen({ BATTUTA_LISTEN_HOST: '[0::]', BATTUTA_PUBLIC_URL: pub }, 8790).host, '::');
  assert.equal(resolveListen({ BATTUTA_LISTEN_HOST: 'FE80::0001%en0', BATTUTA_PUBLIC_URL: pub }, 8790).host, 'fe80::1%en0');
  assert.equal(resolveListen({ BATTUTA_LISTEN_HOST: '10.0.0.5', BATTUTA_PUBLIC_URL: pub }, 8790).host, '10.0.0.5');
  assert.throws(() => resolveListen({ BATTUTA_LISTEN_HOST: '::' }, 8790), /BATTUTA_PUBLIC_URL/);
  // Why: the Host rule stays 127.0.0.1:<port> only, so a page reached as localhost would get 403 on everything.
  const cfg = { token: 'tok', port: 8790, allowedOrigins: [] };
  for (const host of ['localhost:8790', '[::1]:8790']) {
    const r = await checkRequest({ method: 'GET', headers: { host } }, cfg, 'public');
    assert.ok(!r.ok && r.reason === 'bad-host', host);
  }
  assert.equal(((await checkRequest({ method: 'GET', headers: { host: '127.0.0.1:8790' } }, cfg, 'public'))).ok, true);
});

test('behind the public address, Host and Origin are still checked inside Battuta', async () => {
  const cfg = { token: 'tok', port: 8080, allowedOrigins: ['https://battuta.example.com'], publicOrigin: 'https://battuta.example.com' };
  const s = { 'x-battuta-session': issueSession(cfg.token).value };
  const ok = await checkRequest({ method: 'GET', headers: { host: 'battuta.example.com', origin: 'https://battuta.example.com', ...s } }, cfg, 'session');
  assert.equal(ok.ok, true);
  const otherHost = await checkRequest({ method: 'GET', headers: { host: 'evil.example.com', ...s } }, cfg, 'session');
  assert.ok(!otherHost.ok && otherHost.reason === 'bad-host');
  const otherOrigin = await checkRequest({ method: 'POST', headers: { host: 'battuta.example.com', origin: 'https://evil.example.com', ...s } }, cfg, 'session');
  assert.ok(!otherOrigin.ok && otherOrigin.reason === 'bad-origin');
  const noSession = await checkRequest({ method: 'GET', headers: { host: 'battuta.example.com' } }, cfg, 'session');
  assert.ok(!noSession.ok && noSession.status === 401);
});

test('the page may open its WebSocket on the public address', async () => {
  assert.match(cspFor(8080, 'https://battuta.example.com'), /connect-src 'self' ws:\/\/127\.0\.0\.1:8080 wss:\/\/battuta\.example\.com;/);
  assert.doesNotMatch(cspFor(8080), /wss:/);
});
