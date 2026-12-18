import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { moduleOfRoute } from '../src/shared/modules.ts';
import { tempDir } from './helpers.ts';
import type { CalendarSubscriptionView } from '../src/shared/api.ts';

const ICS = '/api/routines/calendar/ics/';

/** Battuta with the fake engine and its own home; signed in with a page session. */
async function open(dir: string, opts: { overrides?: Record<string, boolean>; env?: Record<string, string>; port?: number } = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  if (opts.overrides) await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, modules: { profile: 'development', overrides: opts.overrides } }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...opts.env }, port: opts.port ?? 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session };
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const sub = async () => (await (await get('/api/routines/calendar/subscription')).json()) as CalendarSubscriptionView;
  return { app, home, base, session, get, post, sub };
}

/** A request with headers the browser's fetch will not set (Host), as a calendar client would send them. */
function raw(base: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: Number(u.port), path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('no link yet; creating one gives an absolute address and a read-only feed that only shows names and times', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    await c.app.routines.add({ name: 'resumen-ventas', projectPath: dir, kind: 'ai', prompt: 'PROMPT-SECRETO', schedule: '0 7 * * *', missed: 'once', notify: 'problems' });
    await c.app.routines.add({ name: 'copia', projectPath: dir, kind: 'script', command: ['echo', 'ORDEN-SECRETA'], schedule: '30 6 * * *', missed: 'once', notify: 'problems' });
    // OpenCode is off here: it cannot start, and the feed does not include it.
    await c.app.routines.add({ name: 'sin-opencode', projectPath: dir, kind: 'ai', prompt: 'TAMPOCO-SALE', schedule: '0 8 * * *', missed: 'once', notify: 'problems', assistant: 'opencode' });
    assert.deepEqual(await c.sub(), { url: null, createdAt: null });

    const made = await c.post('/api/routines/calendar/subscription');
    assert.equal(made.status, 200);
    const { url, createdAt } = (await made.json()) as { url: string; createdAt: number };
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/api\/routines\/calendar\/ics\/[A-Za-z0-9_-]{43}\.ics$/);
    assert.ok(!url.includes(c.session), 'the page session is never in the address');
    assert.ok(url.includes(`127.0.0.1:${c.app.port}`), 'absolute, from the checked Host');

    // A calendar client sends no session and no Origin: it gets the feed.
    const feed = await fetch(url);
    assert.equal(feed.status, 200);
    assert.equal(feed.headers.get('content-type'), 'text/calendar; charset=utf-8');
    assert.equal(feed.headers.get('cache-control'), 'no-store');
    const body = await feed.text();
    assert.match(body, /^BEGIN:VCALENDAR\r$/m);
    assert.match(body, /^SUMMARY:resumen-ventas$/m);
    assert.match(body, /^SUMMARY:copia$/m);
    assert.ok(!body.includes('sin-opencode'), 'a routine that cannot start is not in the feed');
    assert.match(body, /^DTSTART:\d{8}T\d{6}Z$/m);
    assert.ok(!body.includes('PROMPT-SECRETO'), 'never the prompt');
    assert.ok(!body.includes('ORDEN-SECRETA'), 'never the command');
    assert.ok(!body.includes(dir), 'never a path');

    // The dialog can say the address again while this run knows the token.
    assert.deepEqual(await c.sub(), { url, createdAt });
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('issuing again replaces the link: the old address stops working', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const first = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string };
    const second = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string; createdAt: number };
    assert.notEqual(first.url, second.url);
    const old = await fetch(first.url);
    assert.equal(old.status, 404);
    assert.deepEqual(await old.json(), { error: 'not-found' });
    assert.equal((await fetch(second.url)).status, 200);
    assert.equal((await c.sub()).url, second.url);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('revoking makes the address a 404 and leaves no link', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { url } = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string };
    assert.equal((await fetch(url)).status, 200);
    const revoke = await c.post('/api/routines/calendar/subscription/revoke');
    assert.equal(revoke.status, 204);
    assert.equal((await fetch(url)).status, 404);
    assert.deepEqual(await c.sub(), { url: null, createdAt: null });
    // Revoking again is fine (the file is already gone).
    assert.equal((await c.post('/api/routines/calendar/subscription/revoke')).status, 204);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('a wrong or missing token is a 404 not-found, never a 401, and never says whether a link exists', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    for (const path of [ICS, `${ICS}nope`, `${ICS}${'a'.repeat(43)}`, `${ICS}${'a'.repeat(43)}.ics`, `${ICS}a/b`, '/api/routines/calendar/ics']) {
      const res = await fetch(`${c.base}${path}`);
      assert.equal(res.status, 404, path);
      assert.deepEqual(await res.json(), { error: 'not-found' }, path);
    }
    // Also with a link in place: a wrong token is the same answer.
    await c.post('/api/routines/calendar/subscription');
    assert.equal((await fetch(`${c.base}${ICS}${'b'.repeat(43)}.ics`)).status, 404);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('Host, Origin and fetch metadata are still checked on the public feed', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { url } = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string };
    const path = new URL(url).pathname;
    assert.equal((await raw(c.base, path, { host: 'evil.example' })).status, 403);
    assert.deepEqual(JSON.parse((await raw(c.base, path, { host: 'evil.example' })).body), { error: 'bad-host' });
    const badOrigin = await fetch(url, { headers: { origin: 'https://evil.example' } });
    assert.equal(badOrigin.status, 403);
    assert.deepEqual(await badOrigin.json(), { error: 'bad-origin' });
    const crossSite = await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.status, 403);
    assert.deepEqual(await crossSite.json(), { error: 'cross-site' });
    // A calendar client sends neither Origin nor fetch metadata: fine.
    assert.equal((await fetch(url)).status, 200);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the token file is 0600 outside Windows and keeps only its hash, never the token', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir);
  try {
    const { url } = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string };
    const token = new URL(url).pathname.slice(ICS.length).replace(/\.ics$/, '');
    const file = join(c.home, 'calendar-token.json');
    const st = await stat(file);
    // Windows has no POSIX bits: the file is private by the ACL of Battuta's data folder.
    if (process.platform !== 'win32') assert.equal(st.mode & 0o777, 0o600);
    const text = await readFile(file, 'utf8');
    const data = JSON.parse(text) as { version: number; createdAt: number; hash: string };
    assert.deepEqual(Object.keys(data).sort(), ['createdAt', 'hash', 'version']);
    assert.equal(data.version, 1);
    assert.match(data.hash, /^[0-9a-f]{64}$/);
    assert.ok(!text.includes(token), 'the token itself is not written down');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('with a public origin the address is https at that origin, with no double slash', async () => {
  const { dir, cleanup } = await tempDir();
  const c = await open(dir, { env: { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' } });
  try {
    const { url } = (await (await c.post('/api/routines/calendar/subscription')).json()) as { url: string };
    assert.match(url, /^https:\/\/battuta\.example\.com\/api\/routines\/calendar\/ics\/[A-Za-z0-9_-]{43}\.ics$/);
    assert.ok(!url.includes('//api'), 'no double slash after the origin');
    // The public origin is an allowed Host: the feed answers there too.
    const res = await raw(c.base, new URL(url).pathname, { host: 'battuta.example.com' });
    assert.equal(res.status, 200);
    assert.match(res.body, /^BEGIN:VCALENDAR\r$/m);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('after a restart the GET cannot show the address, the dialog can make another, and the old one still works', async () => {
  const { dir, cleanup } = await tempDir();
  const first = await open(dir);
  let url = '';
  let createdAt = 0;
  let port = 0;
  try {
    const made = (await (await first.post('/api/routines/calendar/subscription')).json()) as { url: string; createdAt: number };
    ({ url, createdAt } = made);
    port = first.app.port;
    assert.deepEqual(await first.sub(), { url, createdAt });
  } finally {
    await first.app.close();
  }
  try {
    // Same home and port: Battuta started again; only the hash is on disk, so the address is unknown.
    const second = await open(dir, { port });
    try {
      assert.deepEqual(await second.sub(), { url: null, createdAt }, 'still a link, but its address cannot be rebuilt');
      assert.equal((await fetch(url)).status, 200, 'the old address still feeds a calendar');
      // The dialog offers to make one, which replaces the old.
      const again = (await (await second.post('/api/routines/calendar/subscription')).json()) as { url: string };
      assert.notEqual(again.url, url);
      assert.equal((await fetch(url)).status, 404);
      assert.equal((await fetch(again.url)).status, 200);
    } finally {
      await second.app.close();
    }
  } finally {
    await cleanup();
  }
});

test('the feed and the dialog routes belong to Calendario; with it off, module_disabled', async () => {
  for (const path of ['/api/routines/calendar', `${ICS}x.ics`, '/api/routines/calendar/subscription', '/api/routines/calendar/subscription/revoke']) {
    assert.equal(moduleOfRoute(path), 'calendar', path);
  }
  const { dir, cleanup } = await tempDir();
  const c = await open(dir, { overrides: { calendar: false } });
  try {
    const sub = await c.get('/api/routines/calendar/subscription');
    assert.equal(sub.status, 404);
    assert.deepEqual(await sub.json(), { error: 'module_disabled', module: 'calendar' });
    assert.equal((await c.post('/api/routines/calendar/subscription')).status, 404);
    // The feed is public, but its module still gates it after the request checks.
    const feed = await fetch(`${c.base}${ICS}anything.ics`);
    assert.equal(feed.status, 404);
    assert.deepEqual(await feed.json(), { error: 'module_disabled', module: 'calendar' });
  } finally {
    await c.app.close();
    await cleanup();
  }
});
