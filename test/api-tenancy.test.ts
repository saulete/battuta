import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Tenancy } from '../src/core/tenancy.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const appIn = (dir: string, tenancy: Tenancy, extra: Partial<AppOptions> = {}) => createApp({
  env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
  port: 0, webRoot: dir, engine: new FakeEngine(), tenancy, ...extra,
});

/** The page's way in: the master token gets a one-time code, the code gets a page session. */
async function signIn(base: string, token: string): Promise<Record<string, string>> {
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  return { 'x-battuta-session': session, 'content-type': 'application/json' };
}

/** Captures only the audit's own lines, so a real error from elsewhere still shows. */
function spyAudit(): { said: string[]; restore: () => void } {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => { const s = String(a[0] ?? ''); if (s.startsWith('audit:')) said.push(s); else real(...a); };
  return { said, restore: () => { console.error = real; } };
}

/**
 * The extension contract: the app is built from the tenancy it is
 * given, and nothing in it answers the four questions by itself.
 */
test('the app mounts on another tenancy: its person, its data root, its audit; and it answers', async () => {
  const { dir, cleanup } = await tempDir();
  const tenancy = fakeTenancy(join(dir, 'people-root'));
  // Not the first person, so the mount cannot pass by having the single user's answers built in.
  tenancy.setCurrent(tenancy.people[2]!);
  const app = await appIn(dir, tenancy);
  const base = `http://127.0.0.1:${app.port}`;
  try {
    // Identity: the person acting is the tenancy's current one (Marta); it is the one at start.
    assert.equal(app.principal.id, 'p3');
    // Data: her root; the server's own files (token, settings) stay in BATTUTA_HOME.
    assert.equal(app.paths.battutaHome, join(dir, 'people-root', 'people', 'p3'));
    await stat(join(dir, 'home', 'token'));
    await stat(join(dir, 'home', 'settings.json'));
    await assert.rejects(stat(join(dir, 'people-root', 'people', 'p3', 'token')), { code: 'ENOENT' });

    const h = await signIn(base, app.token);
    const res = await fetch(`${base}/api/settings/general`, { headers: h });
    assert.equal(res.status, 200);
    const general = (await res.json()) as { dataDir: string };
    assert.equal(general.dataDir, app.paths.battutaHome);

    // A public route needs nobody: it is never written as the person.
    assert.equal((await fetch(`${base}/api/whoami?nonce=${'n'.repeat(16)}`)).status, 200);
    // A refused request leaves its line too, signed by nobody: 401 without a session, 403 for a host
    // that is not Battuta's.
    assert.equal((await fetch(`${base}/api/settings/general`)).status, 401);
    const forbidden = await new Promise<number>((resolve, reject) => {
      const q = request({ host: '127.0.0.1', port: app.port, path: '/api/sessions', headers: { host: `evil.test:${app.port}` }, setHost: false }, (r) => { r.resume(); resolve(r.statusCode ?? 0); });
      q.on('error', reject);
      q.end();
    });
    assert.equal(forbidden, 403);
    // Nothing behind the path: no line (the answer is the auth's, there is no route to audit).
    await fetch(`${base}/api/does-not-exist`);
    // The page and its assets are not actions: no line either.
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/assets/none.js`)).status, 404);
    // Opening a terminal is: its upgrade leaves its own line.
    await new Promise<void>((done) => {
      const s = connect(app.port, '127.0.0.1');
      s.on('connect', () => s.write(`GET /api/terminal/home/me/1 HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nOrigin: http://127.0.0.1:${app.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
      s.on('data', () => { s.destroy(); done(); });
      s.on('error', () => { s.destroy(); done(); });
      setTimeout(() => { s.destroy(); done(); }, 1000).unref();
    });
    await until(() => tenancy.events.some((e) => e.action === 'GET /api/terminal/:kind/:id/:n'));

    const lines = tenancy.events;
    const has = (principal: string, action: string) => lines.some((e) => e.principal === principal && e.action === action);
    assert.ok(has('server', 'POST /api/open-code'), JSON.stringify(lines));
    assert.ok(has('p3', 'GET /api/settings/general'));
    assert.ok(has('anonymous', 'POST /api/login'));
    assert.ok(has('anonymous', 'GET /api/whoami'));
    assert.ok(has('anonymous', 'GET /api/settings/general'));
    assert.ok(has('anonymous', 'GET /api/sessions'));
    assert.ok(has('anonymous', 'GET /api/terminal/:kind/:id/:n'));
    assert.ok(!lines.some((e) => e.action.includes('does-not-exist')));
    assert.ok(!lines.some((e) => e.action === 'GET /' || e.action.startsWith('GET /assets/')), JSON.stringify(lines));
    // What happened, never its content.
    assert.ok(lines.every((e) => !('detail' in e) && !('input' in e)));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('with no tenancy the app is the machine’s one person, in BATTUTA_HOME, as before', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0,
    webRoot: dir,
    engine: new FakeEngine(),
  });
  try {
    assert.equal(app.principal.id, 'local');
    assert.equal(app.paths.battutaHome, join(dir, 'home'));
    assert.ok(app.principal.name.length > 0);
  } finally {
    await app.close();
    await cleanup();
  }
});

/** One wait of 2 s at most, then nothing for a minute: a hung sink cannot make the page unusable. */
test('a hung audit holds one request its 2 s and no more; the next ones answer at once', async () => {
  const { dir, cleanup } = await tempDir();
  const tenancy = fakeTenancy(join(dir, 'people-root'));
  tenancy.audit.record = () => new Promise<void>(() => {});
  const app = await appIn(dir, tenancy);
  const base = `http://127.0.0.1:${app.port}`;
  const spy = spyAudit();
  try {
    // The master token's request is a signed action: it is the one that waits.
    const t0 = Date.now();
    const h = await signIn(base, app.token);
    const first = Date.now() - t0;
    const t1 = Date.now();
    const res = await fetch(`${base}/api/settings/general`, { headers: h });
    const second = Date.now() - t1;
    assert.equal(res.status, 200);
    assert.ok(first >= 1900 && first < 8000, `first waited ${first} ms`);
    assert.ok(second < 900, `second waited ${second} ms`);
    assert.equal(spy.said.length, 1);
  } finally {
    spy.restore();
    await app.close();
    await cleanup();
  }
});

/** A sink that throws is logged (one line a minute, count included) and the request goes on. */
test('a broken audit is logged and the request goes on; a tenancy that requires it refuses with 503', async () => {
  const { dir, cleanup } = await tempDir();
  const tenancy = fakeTenancy(join(dir, 'people-root'));
  tenancy.audit.record = () => { throw new Error('audit down'); };
  const app = await appIn(dir, tenancy);
  const base = `http://127.0.0.1:${app.port}`;
  const spy = spyAudit();
  try {
    // Public requests are told without waiting: they answer at once, failures or not.
    assert.equal((await fetch(`${base}/api/whoami?nonce=${'n'.repeat(16)}`)).status, 200);
    assert.equal((await fetch(`${base}/api/whoami?nonce=${'n'.repeat(16)}`)).status, 200);
    // One line for both failures: it is limited.
    assert.equal(spy.said.length, 1);
    assert.match(spy.said[0]!, /^audit: .*failed or late/);

    // The same sink, asking for fail-closed: no line, no action, and for every request at once —
    // a parallel one is not let through while another waits.
    const strict = fakeTenancy(join(dir, 'strict-root'));
    strict.audit.record = () => new Promise<void>((_, reject) => { setTimeout(() => reject(new Error('audit down')), 300); });
    strict.audit.required = true;
    const strictApp = await appIn(dir, strict);
    try {
      const open = () => fetch(`http://127.0.0.1:${strictApp.port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': strictApp.token, 'content-type': 'application/json' }, body: '{}' });
      const answers = await Promise.all([open(), open(), open(), open()]);
      assert.deepEqual(answers.map((r) => r.status), [503, 503, 503, 503]);
    } finally {
      await strictApp.close();
    }
  } finally {
    spy.restore();
    await app.close();
    await cleanup();
  }
});

/** The root an extension hands over is read with links and case: no spelling hides the homes. */
test('a data root that is relative, unnormalized, a link, inside the homes, their parent, `..data` or another case stops the start', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  const withRoot = (root: string): Tenancy => { const t = fakeTenancy(join(dir, 'people-root')); t.data.forPrincipal = () => root; return t; };
  const start = (root: string, HOME = home) => createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), HOME, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), tenancy: withRoot(root),
  });
  try {
    await assert.rejects(start('relative/data'), /absolute, normalized/);
    await assert.rejects(start(`${join(dir, 'people-root')}//people/p1`), /absolute, normalized/);
    await assert.rejects(start(join(dir, 'claude')), /inside or contains/);
    await assert.rejects(start(join(dir, 'claude', 'data')), /inside or contains/);
    // Inside the user's home, when the extension hands that root over.
    await assert.rejects(start(join(home, 'data')), /inside or contains/);
    // The parent of the user's home contains it: the whole home would go with the token.
    await assert.rejects(start(dir), /inside or contains/);
    // A name that starts with two dots is inside, not next to.
    await assert.rejects(start(join(home, '..data')), /inside or contains/);
    // A link to Claude's folder is that folder.
    await mkdir(join(dir, 'claude'), { recursive: true });
    await symlink(join(dir, 'claude'), join(dir, 'link'));
    await assert.rejects(start(join(dir, 'link', 'data')), /inside or contains/);
    // Another case is the same folder on a disk that ignores it; folded here either way.
    await assert.rejects(start(join(dir, 'CLAUDE', 'data')), /inside or contains/);
    // The people's folder is the person's parent (layout <people>/<id>): if it contained the user's
    // home, forbidding it would forbid the home.
    await assert.rejects(start(join(dir, 'p1')), /folder of the people/);
    // A root blocked by a file cannot be resolved: it stops the start instead of being trusted.
    await writeFile(join(dir, 'blocker'), 'x\n');
    await assert.rejects(start(join(dir, 'blocker', 'data')), { code: 'ENOTDIR' });
  } finally {
    await cleanup();
  }
});

/** The single user keeps BATTUTA_HOME where it always was (inside their home: ~/.battuta). */
test('the machine’s one person is not held to the extension’s root rule', async () => {
  const { dir, cleanup } = await tempDir();
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home', '.battuta'), HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(),
  });
  try {
    assert.equal(app.paths.battutaHome, join(dir, 'home', '.battuta'));
  } finally {
    await app.close();
    await cleanup();
  }
});

/** A turn that ends with no tab open is told by the system, started by the tenancy as that person. */
test('a failed turn with no tab open notifies through the launcher, as the current person', async () => {
  const { dir, cleanup } = await tempDir();
  const root = join(dir, 'people-root');
  const tenancy = fakeTenancy(root);
  tenancy.setCurrent(tenancy.people[1]!);
  // The server's settings (notifications on) live with the server: BATTUTA_HOME.
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'settings.json'), JSON.stringify({ version: 1, notifications: 'on' }));
  await mkdir(join(dir, 'work'), { recursive: true });
  const app = await appIn(dir, tenancy, { nativeNotifications: true });
  try {
    // A failed turn waits in «Te esperan»: it notifies (one that ended well does not).
    const id = await app.sessions.create({ cwd: join(dir, 'work'), permissionMode: 'default', text: 'fail now' });
    await until(() => { const v = app.sessions.view(id)?.summary; return v?.state === 'idle' && v.lastTurnOk !== null; });
    const notice = /^(osascript|notify-send|powershell\.exe)$/;
    await until(() => tenancy.launches.some((l) => notice.test(l.spec.program)));
    const n = tenancy.launches.find((l) => notice.test(l.spec.program))!;
    assert.equal(n.principal, 'p2');
    assert.ok(n.spec.args.length > 0);
  } finally {
    await app.close();
    await cleanup();
  }
});
